"""Private, per-frame records. Only Velvet image identifiers cross the API."""
import io
import json
import re
from threading import RLock
from typing import Annotated, Literal
from uuid import uuid4

from PIL import Image
from pydantic import Field, StrictBool

from ..engine_archive import check_space
from ..engines import EngineError, managed_dir
from .loras import Stack
from .config import StrictModel, read_json, write_json
from .image_graphs import Binding, address, build, library
from .telemetry import MIB

IMAGE_LIMIT = 16 * MIB
LOCK = RLock()
Key = Annotated[str, Field(pattern=r"^[0-9a-f]{32}$")]
Names = Annotated[list[Annotated[str, Field(min_length=1, max_length=80)]], Field(max_length=4)]


class Options(StrictModel):
    characters: Names = Field(default_factory=list)
    scene: str = Field(default="", max_length=4096)
    idea: str = Field(default="", max_length=4096)


class Edit(StrictModel):
    favorite: StrictBool | None = None
    characters: Names | None = None


class Recipe(StrictModel):
    loras: Stack = Field(default_factory=list)
    scene: str = Field(default="", max_length=4096)
    idea: str = Field(default="", max_length=4096)
    binding: Binding
    params: dict[str, int | float | str]
    memory: Literal["gpu", "balanced", "conserve"]
    tiled_vae: bool
    cpu_encoder: bool
    bf16: bool
    reference: Literal["frame", "face"] | None = None
    strength: int | None = None
    detail: dict[str, int | str] | None = None
    manual: bool = False


class Record(StrictModel):
    favorite: bool = False
    characters: Names = Field(default_factory=list)
    imported: Key | None = None
    stage: Literal["scene", "final", "single"] = "single"
    original: Key | None = None
    recipe: Recipe | None = None
    technical: Recipe | None = None
    elapsed_ms: int | None = None
    peak_vram: int | None = None
    width: int | None = None
    height: int | None = None
    legacy_model: str = ""
    legacy_seed: int | None = None
    legacy_steps: int | None = None


class Batch(StrictModel):
    action: Literal["trash", "restore", "purge"]
    ids: list[Key] = Field(min_length=1, max_length=500)


def picture_path(storage, key, *, studio=False, trash=False):
    if not re.fullmatch("[0-9a-f]{32}", key):
        raise EngineError("Неизвестный результат.")
    folder = "Media/Trash" if trash else "Media/Studio" if studio else "Tests/Images"
    path = storage.root / folder / (key + ".png")
    if path.resolve() != path or path.is_symlink():
        raise EngineError("Папка изображений или файл перенаправлены.")
    return path


def prepare_disk(storage, key, *, studio=False):
    path = picture_path(storage, key, studio=studio)
    managed_dir(path.parent.parent, storage.root)
    managed_dir(path.parent, storage.root)
    check_space(path.parent, IMAGE_LIMIT)


def metadata(storage, key, *, tests=False):
    picture_path(storage, key, studio=not tests)
    path = storage.folder("data") / ("TestFrames" if tests else "Gallery") / (key + ".json")
    if path.is_symlink() or path.resolve() != path:
        raise EngineError("Каталог параметров Галереи перенаправлен.")
    return path


def read_record(storage, key, *, tests=False):
    path = metadata(storage, key, tests=tests)
    if not path.exists():
        return Record()
    if not path.is_file() or path.stat().st_size > 256 * 1024:
        raise EngineError("Недоступны параметры кадра.")
    return Record.model_validate(read_json(path))


def snapshot(body, original):
    first = bool(body.detail and not body.detail.scene and not original)
    item = Record(stage="scene" if first else "final" if body.detail else "single", original=original)
    save_text = body.gallery is not None
    # Resolve omitted defaults now. Do not retain source photos, crops or discussion.
    graph = build(body.binding, body.params)
    params = {}
    config = library()
    for key, slot in config.profiles[body.binding.profile].allowed_params.items():
        if not save_text and config.param_constraints[key].type == "text":
            continue
        node, field = address(graph, slot)
        params[key] = node["inputs"][field]
    memory = "gpu" if not body.allow_ram else "conserve" if body.binding.memory_mode == "conserve" else "balanced"
    detail = None
    if body.detail and not first:
        exclude = {"scene"} if save_text else {"scene", "prompt", "negative"}
        detail = body.detail.model_dump(exclude=exclude, exclude_none=True)
    recipe = Recipe(
        binding=body.binding.model_copy(update={"defaults": {}}), loras=body.loras, params=params, memory=memory,
        tiled_vae=body.tiled_vae, cpu_encoder=body.cpu_encoder, bf16=body.bf16,
        reference=body.reference.mode if body.reference else None,
        strength=body.reference.strength if body.reference else None,
        detail=detail,
        manual=bool(body.detail and body.detail.scene),
    )
    if save_text:
        item.characters = body.gallery.characters
        recipe.scene = body.gallery.scene
        recipe.idea = body.gallery.idea
        item.recipe = recipe
    else:
        item.technical = recipe
    return item


def store_png(storage, key, data, size, *, studio=False, body=None, original=None, elapsed_ms=None, peak_vram=None):
    with Image.open(io.BytesIO(data), formats=["PNG"]) as source:
        if source.size != size or source.n_frames != 1:
            raise EngineError("ComfyUI вернул изображение неожиданного размера.")
        clean = source.convert("RGB")
        clean.info.clear()
        buf = io.BytesIO()
        clean.save(buf, format="PNG")
    with LOCK:
        with picture_path(storage, key, studio=studio).open("xb") as file:
            file.write(buf.getvalue())
        if body is not None:
            try:
                item = snapshot(body, original)
                item.width, item.height = size
                item.elapsed_ms, item.peak_vram = elapsed_ms, peak_vram
                write_json(metadata(storage, key, tests=not studio), item.model_dump(exclude_none=True))
            except (OSError, ValueError, EngineError):
                return False
    return True


def image_bytes(path, *, thumbnail=False):
    if not path.is_file() or not 0 < path.stat().st_size <= IMAGE_LIMIT:
        raise EngineError("Файл изображения недоступен.")
    with Image.open(path, formats=["PNG"]) as image:
        if image.width * image.height > 4_000_000 or image.n_frames != 1:
            raise EngineError("Недопустимый размер изображения.")
        if thumbnail:
            image.thumbnail((460, 460))
        clean = image.convert("RGB")
        clean.info.clear()
        buf = io.BytesIO()
        clean.save(buf, format="JPEG" if thumbnail else "PNG", quality=86)
        return buf.getvalue()


def portrait_source(storage, key):
    with LOCK:
        return image_bytes(picture_path(storage, key, studio=True))


def identifiers(storage, studio, *, trash=False):
    folder = picture_path(storage, "0" * 32, studio=studio, trash=trash).parent
    if folder.is_dir():
        for path in folder.glob("*.png"):
            if re.fullmatch("[0-9a-f]{32}", path.stem) and not path.is_symlink() and path.is_file():
                yield path.stem


def recover(entry, path):
    """Read only unambiguous numeric parameters and model names from old PNG headers."""
    if entry.recipe or entry.technical or entry.width or path.stat().st_size > IMAGE_LIMIT:
        return
    try:
        with Image.open(path, formats=["PNG"]) as image:
            entry.width, entry.height = image.size
            text = image.info.get("parameters", "")
            graph = image.info.get("prompt", "")
        if isinstance(text, str) and text and len(text) <= 65536:
            line = text.splitlines()[-1]
            if line.startswith("Steps:"):
                fields = dict(part.split(": ", 1) for part in line.split(", ") if ": " in part)
                model, seed, steps = fields.get("Model"), fields.get("Seed"), fields.get("Steps")
            else:
                return
        elif isinstance(graph, str) and graph and len(graph) <= 262144:
            nodes = json.loads(graph)
            if not isinstance(nodes, dict):
                return
            samplers = [v["inputs"] for v in nodes.values() if v.get("class_type") == "KSampler"]
            loaders = [v["inputs"] for v in nodes.values() if v.get("class_type") in
                       ("CheckpointLoaderSimple", "UNETLoader")]
            if len(samplers) != 1 or len(loaders) != 1:
                return
            model = loaders[0].get("ckpt_name") or loaders[0].get("unet_name")
            seed, steps = samplers[0].get("seed"), samplers[0].get("steps")
        else:
            return
        if isinstance(model, str) and 0 < len(model) <= 1024 and model.isprintable():
            entry.legacy_model = re.split(r"[/\\]", model)[-1]
        if re.fullmatch(r"[0-9]{1,16}", str(seed)) and int(seed) <= 2**53-1:
            entry.legacy_seed = int(seed)
        if re.fullmatch(r"[0-9]{1,5}", str(steps)):
            entry.legacy_steps = int(steps)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError, Image.DecompressionBombError):
        return


def listing(storage, tests=False, trash=False):
    if tests and trash:
        raise EngineError("Выберите один раздел Галереи.")
    items = []
    skipped = 0
    imported = set()
    with LOCK:
        if tests:
            for key in identifiers(storage, True):
                try:
                    imported.add(read_record(storage, key).imported)
                except (OSError, ValueError, EngineError):
                    skipped += 1
        for key in identifiers(storage, not tests, trash=trash):
            try:
                path = picture_path(storage, key, studio=not tests, trash=trash)
                entry = read_record(storage, key, tests=tests)
                recover(entry, path)
                recipe = entry.recipe or entry.technical
                model = entry.legacy_model
                if recipe:
                    files = recipe.binding.files()
                    model = recipe.binding.display_name or files.get("checkpoint") or files.get("diffusion_model")
                params = recipe.params if recipe else {}
                stat = path.stat()
                items.append(dict(id=key, created=stat.st_mtime, bytes=stat.st_size, model=model,
                                  favorite=entry.favorite, characters=entry.characters, stage=entry.stage,
                                  imported=key in imported if tests else bool(entry.imported),
                                  original=entry.original, seed=params.get("seed", entry.legacy_seed),
                                  width=entry.width or params.get("width"), height=entry.height or params.get("height"),
                                  steps=params.get("steps", entry.legacy_steps), elapsed_ms=entry.elapsed_ms,
                                  peak_vram=entry.peak_vram, title=params.get("positive", "")[:140],
                                  search_text=" ".join([entry.recipe.idea, entry.recipe.scene,
                                                        params.get("positive", ""), params.get("negative", "")])
                                  if entry.recipe else ""))
            except (OSError, ValueError, EngineError, KeyError, TypeError):
                skipped += 1
    return {"items": sorted(items, key=lambda x: x["created"], reverse=True), "skipped": skipped}


def import_test(storage, key):
    with LOCK:
        source = picture_path(storage, key)
        for existing in identifiers(storage, True):
            try:
                entry = read_record(storage, existing)
            except (OSError, ValueError, EngineError):
                continue
            if entry.imported == key:
                return {"id": existing}
        entry = read_record(storage, key, tests=True)
        recover(entry, source)
        entry.imported = key
        entry.original = None  # The source id belongs to Tests, not Studio.
        data = image_bytes(source)
        target = uuid4().hex
        prepare_disk(storage, target, studio=True)
        path = picture_path(storage, target, studio=True)
        with path.open("xb") as handle:
            handle.write(data)
        try:
            write_json(metadata(storage, target), entry.model_dump(exclude_none=True))
        except Exception:
            path.unlink()
            raise
        return {"id": target}


def item(storage, key, *, edit=None, delete=False, tests=False):
    with LOCK:
        path = picture_path(storage, key, studio=not tests)
        if not path.is_file():
            raise EngineError("Изображение недоступно. Обновите Галерею.")
        if delete:
            move(storage, key, "trash")
            return {"removed": True}
        entry = read_record(storage, key, tests=tests)
        if edit:
            entry = entry.model_copy(update=edit.model_dump(exclude_none=True))
            write_json(metadata(storage, key), entry.model_dump(exclude_none=True))
        return entry


def move(storage, key, action):
    # The PNG's location is the sole source of truth. Sidecars stay put until purge.
    source = picture_path(storage, key, studio=True, trash=action != "trash")
    target = picture_path(storage, key, studio=True, trash=action == "trash")
    record = metadata(storage, key)
    if not source.is_file() or target.exists():
        raise EngineError("Кадр перемещён или недоступен. Обновите Галерею.")
    if action == "purge":
        # A locked PNG must remain recoverable with its parameters.
        if record.exists() and not record.is_file():
            raise EngineError("Недоступны параметры кадра.")
        source.unlink()
        record.unlink(missing_ok=True)
        return
    managed_dir(target.parent, storage.root)
    source.rename(target)


def batch(storage, body):
    failed = []
    keys = list(dict.fromkeys(body.ids))
    with LOCK:
        for key in keys:
            try:
                move(storage, key, body.action)
            except (OSError, EngineError, ValueError):
                failed.append(key)
    return {"changed": len(keys) - len(failed), "failed": failed}
