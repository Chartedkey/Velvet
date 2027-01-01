"""Read only local Safetensors headers. No model imports, network or engine startup."""
import json
import math
import os
from pathlib import Path
from typing import Literal

from pydantic import Field

from ..engine_catalog import local_files
from ..engines import MODEL_FOLDERS, EngineError
from .comfy import budget
from .config import StrictModel, relative_path
from .image_graphs import library, template
from .telemetry import RAM_RESERVE

MAX_HEADER = 16 * 1024**2
BITS = {"BOOL": 8, "I8": 8, "U8": 8, "I16": 16, "U16": 16, "I32": 32, "U32": 32,
        "I64": 64, "U64": 64, "F16": 16, "BF16": 16, "F32": 32, "F64": 64, "F8_E4M3": 8,
        "F8_E5M2": 8, "F8_E8M0": 8, "F4": 4, "F6_E2M3": 6, "F6_E3M2": 6, "C64": 64}
SOURCES = {
    "anima": "circlestone-labs/Anima/resolve/1bb9a04f43992ebb2ad28bcdb79bf14fc6ddf101/split_files",
    "moss": "Comfy-Org/MOSS-Image/resolve/2929efe3cdd506c0a430bcfca70a9a8d805cc095",
    "krea2": "Comfy-Org/Krea-2/resolve/588feaf955b08b9ac4723eeb751752ab045dba71",
}
# Examples from ComfyUI templates. Local alternatives are checked independently.
PARTS = {
    "anima": (("qwen_3_06b_base", 1192135096), ("qwen_image_vae", 253806246)),
    "moss": (("qwen3.5_9b_w4a8_gptq", 7343591088), ("flux2-vae_small", 249521340)),
    "krea2": (("qwen3vl_4b_fp8_scaled", 5242467968), ("qwen_image_vae", 253806246)),
}


class Selection(StrictModel):
    directory: Literal["Checkpoints", "Diffusion_Models"]
    name: str = Field(min_length=1, max_length=1024)
    profile: str = Field(default="", max_length=64)
    text_encoder: str = Field(default="", max_length=1024)
    vae: str = Field(default="", max_length=1024)


def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def read_header(folder, name, size, *, metadata=None):
    if relative_path(name) != name or not name.lower().endswith(".safetensors"):
        raise ValueError
    path = folder / name
    if path.resolve() != path or path.is_symlink() or not path.is_file():
        raise ValueError
    with path.open("rb") as stream:
        length = int.from_bytes(stream.read(8), "little")
        if not 2 <= length <= MAX_HEADER or length + 8 >= size or os.fstat(stream.fileno()).st_size != size:
            raise ValueError
        data = stream.read(length)
    if len(data) != length or not data.startswith(b"{"):
        raise ValueError
    header = json.loads(data.decode("utf-8"), object_pairs_hook=unique)
    if not isinstance(header, dict):
        raise ValueError
    info = header.pop("__metadata__", {})
    if metadata is not None and isinstance(info, dict):
        metadata.update(info)
    if not header or len(header) > 100000:
        raise ValueError
    spans, types = [], set()
    for entry in header.values():
        if not isinstance(entry, dict):
            raise ValueError
        shape, offsets, dtype = entry.get("shape"), entry.get("data_offsets"), entry.get("dtype")
        if (not isinstance(shape, list) or len(shape) > 32 or not isinstance(offsets, list) or len(offsets) != 2
                or any(type(n) is not int or not 0 <= n < 2**63 for n in shape + offsets)
                or not isinstance(dtype, str) or dtype not in BITS):
            raise ValueError
        start, end = offsets
        if (end - start) * 8 != math.prod(shape) * BITS[dtype]:
            raise ValueError
        spans.append((start, end))
        types.add(dtype)
    cursor = 0
    for start, end in sorted(spans):
        if start != cursor:
            raise ValueError
        cursor = end
    if cursor != size - 8 - length:
        raise ValueError
    return {key: value["shape"] for key, value in header.items()}, sorted(types)


def identify(shapes):
    """Match architecture markers from ComfyUI 0.47.0, never infer from a filename."""
    for prefix in ("", "net.", "model.diffusion_model.", "diffusion_model."):
        def has(key):
            return prefix + key in shapes

        if has("blocks.0.mlp.layer1.weight") and has("llm_adapter.blocks.0.cross_attn.q_proj.weight"):
            return "anima"
        if has("shared_block_modulation.weight") and has("layers.0.proj.ffn_up_gate.weight"):
            return "moss"
        if has("txtfusion.projector.weight") and has("first.weight") and has("blocks.0.attn.wq.weight"):
            return "krea2"
        if (shapes.get(prefix + "input_blocks.0.0.weight") == [320, 4, 3, 3]
                and shapes.get(prefix + "label_emb.0.0.weight") == [1280, 2816]):
            return "illustrious"
    if any("lora_down.weight" in key or "lora_A.weight" in key for key in shapes):
        return "lora"
    if "input_blocks.0.0.weight" in shapes or "model.diffusion_model.input_blocks.0.0.weight" in shapes:
        return "other_unet"
    if shapes.get("model.embed_tokens.weight") == [151936, 1024]:
        return "anima_encoder"
    if shapes.get("model.embed_tokens.weight") == [151936, 2560]:
        return "krea2_encoder"
    if shapes.get("model.language_model.embed_tokens.weight") == [248320, 4096]:
        return "moss_encoder"
    if shapes.get("conv2.weight") == [16, 16, 1, 1, 1] and "decoder.middle.0.residual.0.gamma" in shapes:
        return "wan_vae"
    if shapes.get("bn.running_var") == [128] and shapes.get("decoder.conv_in.weight", [])[1:2] == [32]:
        return "flux2_vae"
    return "unknown"


def inspect_part(root, family, slot, spec, selected):
    subfolder = "text_encoders" if slot == "text_encoder" else "vae"
    folder = MODEL_FOLDERS[subfolder]
    files, incomplete = local_files(root / folder)
    filename = spec[0] + ".safetensors"
    matches = [f for f in files if Path(f).name.casefold() == filename.casefold()]
    name = selected or (matches[0] if len(matches) == 1 else "")
    part = {"slot": slot, "directory": folder, "expected": filename, "bytes": spec[1], "incomplete": incomplete,
            "url": f"https://huggingface.co/{SOURCES[family]}/{subfolder}/{filename}",
            "selected": name, "status": "missing"}
    if not name or name not in files:
        return part
    try:
        shapes, _ = read_header(root / folder, name, files[name])
    except (ValueError, OSError, RuntimeError):
        part["status"] = "invalid"
        return part
    detected = identify(shapes)
    expected = family + "_encoder" if slot == "text_encoder" else ("flux2_vae" if family == "moss" else "wan_vae")
    part["status"] = "match" if detected == expected else "unknown" if detected == "unknown" else "mismatch"
    part["actual_bytes"] = files[name]
    return part


def capacity(sizes, profile, sample, reserve):
    inputs = template(profile)["6"]["inputs"]
    width, height = inputs["width"], inputs["height"]
    gpu, ram = budget(sizes, width, height, False)
    offload, _ = budget(sizes, width, height, True)
    free = sample["gpu"].get("free") if sample["gpu"]["source"] == "nvml" else None
    enough_ram = sample["ram_free"] >= ram + RAM_RESERVE
    if free is None:
        advice = "Нет замера NVML. Перед тестом проверьте драйвер и доступность GPU."
    elif not enough_ram:
        advice = "Мало свободной RAM с учётом резерва. Перед тестом закройте лишние приложения."
    elif free >= gpu + reserve:
        advice = "Можно начать с режима «Только GPU». Для референса потребуется дополнительная память."
    elif free >= offload + reserve:
        advice = "Для первого теста рекомендуем «Экономия VRAM» с разрешением RAM."
    else:
        advice = "Даже с переносом в RAM запас мал. Освободите VRAM или выберите меньшую модель."
    return {"free": free, "gpu": gpu + reserve, "offload": offload + reserve, "advice": advice,
            "ram": ram + RAM_RESERVE, "ram_free": sample["ram_free"]}


def inspect(storage, selection, sample, reserve):
    root = storage.folder("models")
    folder = root / selection.directory
    files, _ = local_files(folder)
    if selection.name not in files:
        raise EngineError("Файл не найден в выбранной папке Models. Обновите список.")
    size = files[selection.name]
    shapes, types = read_header(folder, selection.name, size)
    family = identify(shapes)
    checkpoint = selection.directory == MODEL_FOLDERS["checkpoints"]
    choices = ["illustrious"] if checkpoint else ["anima", "moss", "krea2", "krea2_turbo"]
    if family == "lora":
        raise EngineError("Это дополнение LoRA. Выберите основную модель.")
    if family in ("illustrious", *PARTS) and family not in choices:
        target = "Checkpoints" if family == "illustrious" else "Diffusion_Models"
        raise EngineError(f"Для этой архитектуры выберите файл из Models/{target}.")
    if family != "unknown" and family not in choices:
        raise EngineError("Выбранный файл не подходит как основная модель поддерживаемых профилей.")
    if family == "krea2":
        choices = ["krea2", "krea2_turbo"]
    elif family != "unknown":
        choices = [family]
    if selection.profile and selection.profile not in choices:
        raise EngineError("Выбранный профиль не соответствует структуре файла.")
    key = selection.profile or (family if family not in ("unknown", "krea2") else "")
    result = {"family": family, "types": types, "bytes": size, "choices": choices, "profile": key,
              "parts": [], "embedded": [], "ready": False, "confirm": family == "unknown"}
    if not key:
        return result
    sizes = {"model": size}
    if checkpoint:
        clip_l = any(k.startswith("conditioner.embedders.0.") and k.endswith("token_embedding.weight") for k in shapes)
        clip_g = any(k.startswith("conditioner.embedders.1.") and k.endswith("token_embedding.weight") for k in shapes)
        vae = all("first_stage_model." + k + ".conv_in.weight" in shapes for k in ("encoder", "decoder"))
        result["embedded"] = [{"name": name, "found": ok} for name, ok in
                              (("CLIP-L", clip_l), ("CLIP-G", clip_g), ("VAE", vae))]
        if not (clip_l and clip_g and vae):
            return result
    else:
        family = "krea2" if key == "krea2_turbo" else key
        for slot, spec in zip(("text_encoder", "vae"), PARTS[family], strict=True):
            part = inspect_part(root, family, slot, spec, getattr(selection, slot))
            result["parts"].append(part)
            if part["status"] in ("match", "unknown"):
                sizes[slot] = part["actual_bytes"]
                result["confirm"] |= part["status"] == "unknown"
        if len(sizes) != 3:
            return result
    result.update(ready=True, capacity=capacity(sizes, library().profiles[key], sample, reserve))
    return result
