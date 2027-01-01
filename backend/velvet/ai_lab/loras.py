"""Local, per-generation LoRA adapters. Only headers and selected paths leave the catalog."""
import json
import re
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, StrictBool, field_validator

from ..engine_catalog import local_files, relative_name
from ..engines import EngineError
from .config import StrictModel, relative_path

DIRECTORY = "LoRA"
LIMIT = 4


def filename(name):
    if not name or relative_name(name) != name or relative_path(name) != name or not name.lower().endswith(".safetensors"):
        raise ValueError("Expected relative Safetensors filename")
    return name


Name = Annotated[str, AfterValidator(filename)]


class Adapter(StrictModel):
    name: Name
    strength: float = Field(strict=True, gt=0, le=2, allow_inf_nan=False)
    confirmed: StrictBool = False


def unique(items):
    if len({item.name.casefold() for item in items}) != len(items):
        raise ValueError("Duplicate LoRA")
    return items


Stack = Annotated[list[Adapter], Field(max_length=LIMIT), AfterValidator(unique)]


class Selection(StrictModel):
    profile: Literal["illustrious", "moss", "anima", "krea2", "krea2_turbo"]
    model: Name
    names: list[Name] = Field(min_length=1, max_length=LIMIT)

    @field_validator("names")
    @classmethod
    def distinct(cls, names):
        if len(set(names)) != len(names):
            raise ValueError("Duplicate LoRA")
        return names


def catalog(storage):
    root = storage.folder("models") / DIRECTORY
    try:
        if not root.exists() and not root.is_symlink() and root.resolve() == root:
            root.mkdir(exist_ok=True)
    except (OSError, RuntimeError):
        pass  # The image library remains usable on read-only storage.
    files, incomplete = local_files(root)
    return {"directory": DIRECTORY, "incomplete": incomplete, "files": [
        {"name": name, "bytes": files[name]} for name in sorted(files, key=str.casefold)
        if name.lower().endswith(".safetensors")
    ]}


@contextmanager
def paths(storage):
    # Prioritize the inspected folder even when the portable installation has its own loras.
    folder = storage.folder("models") / DIRECTORY
    try:
        safe = folder.resolve() == folder and not folder.is_symlink() and not folder.is_junction()
    except (OSError, RuntimeError):
        safe = False
    if not safe:
        yield []
        return
    with TemporaryDirectory(prefix="velvet-lora-") as tmp:
        path = Path(tmp) / "paths.yaml"
        path.write_text(json.dumps({"velvet_lora": {"loras": str(folder), "is_default": True}}), encoding="utf-8")
        yield ["--extra-model-paths-config", str(path)]


def read(folder, name, size):
    from .model_inspector import read_header

    metadata = {}
    try:
        shapes, _ = read_header(folder, name, size, metadata=metadata)
        return shapes, metadata
    except (OSError, ValueError, RuntimeError, TypeError, OverflowError) as error:
        raise EngineError("Файл Safetensors повреждён или недоступен. Проверьте загрузку.") from error


def family_hints(metadata):
    hints = set()
    for field in ("ss_base_model_version", "modelspec.architecture", "base_model", "base_model_version"):
        value = re.sub(r"[^a-z0-9]", "", str(metadata.get(field, "")).lower())
        if any(tag in value for tag in ("sdxl", "stablediffusionxl", "illustrious", "noobai", "ponyxl")):
            hints.add("illustrious")
        elif "mossimage" in value or value == "moss":
            hints.add("moss")
        elif "anima" in value:
            hints.add("anima")
        elif "krea2" in value:
            hints.add("krea2")
        elif value.startswith(("flux", "sd1", "sd2", "sd3", "stablediffusion", "qwenimage", "wan2")):
            hints.add("other")
    return hints


def layer(key):
    key = key.removeprefix("base_model.model.").removeprefix("model.").removeprefix("diffusion_model.")
    return key.removeprefix("net.").removeprefix("lora_unet_").replace(".", "_")


PAIR = re.compile(r"(.+)\.(lora_down|lora_up|lora_A|lora_B)\.weight$")


def compare(shapes, metadata, family, targets):
    pairs = {}
    for key, shape in shapes.items():
        match = PAIR.fullmatch(key)
        if match:
            pairs.setdefault(match[1], {})[match[2]] = shape
    if not pairs:
        raise EngineError("Нет стандартных пар весов LoRA. Выберите дополнение в формате Safetensors.")
    hints = family_hints(metadata)
    matched = 0
    for key, weights in pairs.items():
        if set(weights) not in ({"lora_down", "lora_up"}, {"lora_A", "lora_B"}):
            raise EngineError("Пара весов LoRA неполна. Проверьте формат дополнения.")
        down = weights.get("lora_down", weights.get("lora_A"))
        up = weights.get("lora_up", weights.get("lora_B"))
        if (len(down) not in (2, 4) or len(up) not in (2, 4)
                or not all(down + up) or down[0] != up[1]):
            raise EngineError("Пары весов LoRA неполны или имеют разные ранги.")
        name = layer(key)
        if name.startswith("lora_te2_"):
            hints.add("illustrious")
        if name.startswith(("down_blocks_", "mid_block_", "up_blocks_", "input_blocks_", "middle_block_",
                            "output_blocks_")) and name.endswith(("attn2_to_k", "attn2_to_v")):
            hints.add("illustrious" if down[1] == 2048 else "other")
        if "llm_adapter_blocks_" in name:
            hints.add("anima")
        if re.search(r"layers_\d+_proj_ffn_up_gate$", name):
            hints.add("moss")
        if name in targets:
            target = targets[name]
            if target[:2] != [up[0], down[1]]:
                raise EngineError("Размеры слоёв LoRA и основной модели различаются.")
            matched += 1
    if hints - {family}:
        raise EngineError("LoRA предназначена для другой архитектуры. Проверьте базовую модель.")
    if hints or matched == len(pairs):
        return {"status": "match", "message": "Семейство совпадает." if hints else "Размеры слоёв совпадают."}
    return {"status": "unknown", "message": "Недостаточно данных. Сверьте базовую модель в карточке автора."}


def inspect(storage, selection):
    from .model_inspector import identify

    family = selection.profile.removesuffix("_turbo")
    root = storage.folder("models")
    source = root / ("Checkpoints" if family == "illustrious" else "Diffusion_Models")
    models, _ = local_files(source)
    if selection.model not in models:
        raise EngineError("Основная модель недоступна. Обновите список файлов.")
    base, _ = read(source, selection.model, models[selection.model])
    detected = identify(base)
    if detected not in (family, "unknown"):
        raise EngineError("Выбранный профиль не соответствует основной модели.")
    targets = {layer(k.removesuffix(".weight")): shape for k, shape in base.items() if k.endswith(".weight")}
    folder = root / DIRECTORY
    files, _ = local_files(folder)
    results = []
    for name in selection.names:
        try:
            if name not in files:
                raise EngineError("Файл LoRA не найден. Обновите список.")
            shapes, metadata = read(folder, name, files[name])
            result = compare(shapes, metadata, family, targets)
            if detected == "unknown":
                result = {"status": "unknown", "message": "Не удалось определить семейство основной модели."}
            results.append({**result, "bytes": files[name]})
        except EngineError as error:
            results.append({"status": "error", "message": str(error)})
    return results


def verify(storage, binding, adapters):
    if not adapters:
        return 0
    results = inspect(storage, Selection(profile=binding.profile,
                      model=binding.components.checkpoint or binding.components.diffusion_model,
                      names=[item.name for item in adapters]))
    for index, (item, result) in enumerate(zip(adapters, results), 1):
        if result["status"] == "error" or result["status"] == "unknown" and not item.confirmed:
            raise EngineError(f"LoRA №{index}. " + result["message"])
    return sum(result["bytes"] for result in results)


def apply(graph, adapters):
    model = graph["7"]["inputs"]["model"]
    clip = graph["4"]["inputs"]["clip"]
    for index, item in enumerate(adapters, 20):
        graph[str(index)] = {"class_type": "LoraLoader", "inputs": {
            "model": model, "clip": clip, "lora_name": item.name,
            "strength_model": item.strength, "strength_clip": item.strength,
        }}
        model, clip = [str(index), 0], [str(index), 1]
    graph["7"]["inputs"]["model"] = model
    for node in graph.values():
        if node["class_type"] == "CLIPTextEncode":
            node["inputs"]["clip"] = clip
