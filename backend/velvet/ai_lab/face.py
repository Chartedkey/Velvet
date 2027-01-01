"""Opt-in SDXL adapter. Only local weights and the five pinned module sources are used."""
import hashlib
import json
import zlib
from contextlib import contextmanager
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from ..engines import EngineError
from .telemetry import MIB

REVISION = "a0f451a5113cf9becb0847b92884cb10cbdec0ef"
PACKAGE = "ComfyUI_IPAdapter_plus-" + REVISION
ARCHIVE = PACKAGE + ".zip"
ADAPTER = "ip-adapter-plus_sdxl_vit-h.safetensors"
PLUS_FACE = "ip-adapter-plus-face_sdxl_vit-h.safetensors"
VISION = "model.safetensors"
HF = "https://huggingface.co/h94/IP-Adapter/resolve/018e402774aeeddd60609b4ecdb7e298259dc729/"
WEIGHTS = {
    ADAPTER: (847517512, "3f5062b8400c94b7159665b21ba5c62acdcd7682262743d7f2aefedef00e6581"),
    PLUS_FACE: (847517512, "677ad8860204f7d0bfba12d29e6c31ded9beefdf3e4bbd102518357d31a292c1"),
    VISION: (2528373448, "6ca9667da1ca9e0b0f75e46bb030f7e011f44f86cbfb8d5a36590fcd7507b030"),
}
SOURCES = {
    "__init__.py": "9d96e97512e15d079b48a67aef4b42b25fde78df697bb8672d3f70ddd9ad8e85",
    "IPAdapterPlus.py": "c10f4a8dd8e96b1c1733f513a22d2468c7687c2dd45a0d7ddf5a5b1f7e811c23",
    "CrossAttentionPatch.py": "34c2cc84d26f2b5250a30e69106fd346fd3c2778c885f179220096dade7bbdd6",
    "image_proj_models.py": "35f7bb34fb420b9659b02ba9288229430788397b271504e6536a08676073cb8b",
    "utils.py": "1174018754abea857d76f5e2bc139e6d2b4673c85489a5410a6001153f894a3d",
}


def folder(storage):
    return storage.folder("models") / "Face"


def local_file(storage, name):
    path = folder(storage) / name
    if path.resolve() != path or path.is_symlink() or not path.is_file():
        raise EngineError(f"Проверьте файл Models/Face/{name}.")
    return path


def sources(storage):
    try:
        path = local_file(storage, ARCHIVE)
        if path.stat().st_size > 2 * MIB:
            raise ValueError
        with ZipFile(path) as archive:
            files = {}
            for name, digest in SOURCES.items():
                entry = archive.getinfo(PACKAGE + "/" + name)
                if entry.flag_bits & 1 or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
                    raise ValueError
                with archive.open(entry) as stream:
                    data = stream.read(128 * 1024 + 1)
                if len(data) > 128 * 1024 or hashlib.sha256(data).hexdigest() != digest:
                    raise ValueError
                files[name] = data
            return files
    except (OSError, EOFError, zlib.error, KeyError, BadZipFile, ValueError, RuntimeError) as error:
        raise EngineError("Проверьте ZIP расширения IP-Adapter Plus для Velvet в Models/Face.") from error


@lru_cache(maxsize=4)
def _digest(path, identity):
    # Reuse a digest only while the same local weights are unchanged.
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify_weights(storage, adapter=ADAPTER):
    weights = {name: WEIGHTS[name] for name in (adapter, VISION)}
    for name, (size, expected) in weights.items():
        try:
            path = local_file(storage, name)
            stat = path.stat()
            key = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)
            if stat.st_size != size or _digest(path, key) != expected:
                raise EngineError(f"Не совпадает размер или SHA-256 файла Models/Face/{name}.")
        except OSError as error:
            raise EngineError(f"Не удалось прочитать Models/Face/{name}. Проверьте доступ к файлу.") from error
    return {name: size for name, (size, _) in weights.items()}


def components(storage):
    links = {
        ARCHIVE: "https://github.com/cubiq/ComfyUI_IPAdapter_plus/archive/" + REVISION + ".zip",
        ADAPTER: HF + "sdxl_models/" + ADAPTER,
        VISION: HF + "models/image_encoder/" + VISION,
        PLUS_FACE: HF + "sdxl_models/" + PLUS_FACE,
    }
    rows = []
    for name, url in links.items():
        try:
            if name == ARCHIVE:
                sources(storage)
                ok = True
            else:
                ok = local_file(storage, name).stat().st_size == WEIGHTS[name][0]
        except (EngineError, OSError, RuntimeError):
            ok = False
        rows.append({"name": name, "url": url, "ok": ok, "optional": name == PLUS_FACE})
    return rows


@contextmanager
def extension(storage):
    """Expose a unique, verified module for startup only, outside ComfyUI's installation."""
    code = sources(storage)
    with TemporaryDirectory(prefix="velvet-face-") as tmp:
        base = Path(tmp).resolve()
        nodes = base / "nodes"
        module = nodes / ("velvet_face_" + uuid4().hex)
        module.mkdir(parents=True)
        for name, data in code.items():
            (module / name).write_bytes(data)
        config = base / "paths.yaml"
        config.write_text(json.dumps({"velvet_face": {
            "custom_nodes": str(nodes), "is_default": True,
            "ipadapter": str(folder(storage)), "clip_vision": str(folder(storage)),
        }}), encoding="utf-8")
        yield ["--extra-model-paths-config", str(config), "--whitelist-custom-nodes", module.name]


def apply(graph, strength):
    graph["11"] = {"class_type": "IPAdapterModelLoader", "inputs": {"ipadapter_file": ADAPTER}}
    graph["12"] = {"class_type": "CLIPVisionLoader", "inputs": {"clip_name": VISION}}
    graph["13"] = {"class_type": "IPAdapterAdvanced", "inputs": {
        "model": graph["7"]["inputs"]["model"], "ipadapter": ["11", 0], "clip_vision": ["12", 0], "image": ["10", 0],
        "weight": strength / 100, "weight_type": "linear", "combine_embeds": "concat",
        "start_at": 0.0, "end_at": 1.0, "embeds_scaling": "V only",
    }}
    graph["7"]["inputs"]["model"] = ["13", 0]
