"""Offline import of locally selected Ollama manifests and their shared blobs."""
import hashlib
import json
import os
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from pydantic import Field

from . import engine_windows as windows
from .ai_lab.config import StrictModel, relative_path
from .engine_archive import MIN_FREE, EngineError, check_space
from .engine_catalog import local_ollama_name

MAX_METADATA = 1024 * 1024


class Selection(StrictModel):
    scan: str = Field(pattern=r"^[a-f0-9]{32}$")
    ids: list[str] = Field(min_length=1, max_length=128)


def checked(root, path):
    if path.resolve() != path or not path.is_relative_to(root) or path.is_symlink() or path.is_junction():
        raise ValueError
    return path


def metadata(path):
    if not path.is_file() or path.stat().st_size > MAX_METADATA:
        raise ValueError
    with path.open("rb") as stream:
        raw = stream.read(MAX_METADATA + 1)
    if len(raw) > MAX_METADATA:
        raise ValueError
    data = json.loads(raw)
    if not isinstance(data, dict) or data.get("remote_host") or data.get("remote_model"):
        raise ValueError
    return data, hashlib.sha256(raw).hexdigest(), len(raw)


def describe(source, target, relative):
    # Reconstruct the tag only from a scanned path, never a path supplied by the UI.
    relative_path(relative.as_posix())
    registry, *middle, tag = relative.parts
    if len(middle) < 2 or any(not re.fullmatch(r"[\w.-]+", part) for part in relative.parts):
        raise ValueError
    prefix = [] if registry == "registry.ollama.ai" else [registry]
    if not prefix and len(middle) == 2 and middle[0] == "library":
        middle = middle[1:]
    name = local_ollama_name({"name": "/".join(prefix + middle) + ":" + tag})
    if not name:
        raise ValueError
    path = Path("manifests") / relative
    doc, digest, length = metadata(checked(source, source / path))
    layers = doc.get("layers")
    if not isinstance(layers, list) or not 1 <= len(layers) <= 256:
        raise ValueError
    parts, missing = {}, {}
    for i, part in enumerate([doc.get("config"), *layers]):
        if not isinstance(part, dict):
            raise ValueError
        key, size = part.get("digest"), part.get("size")
        if (not isinstance(key, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}", key)
                or type(size) is not int or not 0 <= size <= 2**40):
            raise ValueError
        blob = Path("blobs") / key.replace(":", "-")
        dest = checked(target, target / blob)
        if dest.exists():
            file = dest
        else:
            file = checked(source, source / blob)
            missing[key] = size
        if not file.is_file() or file.stat().st_size != size:
            raise ValueError
        if i == 0:
            _, config_digest, _ = metadata(file)
            if config_digest != key[7:]:
                raise ValueError
        parts[blob] = (key[7:], size)
    dest = checked(target, target / path)
    exists = dest.exists()
    if exists and metadata(dest)[1] != digest:
        raise EngineError("Другая версия с таким именем уже в Velvet")
    item = {"name": name, "bytes": sum(size for _, size in parts.values()),
            "missing": missing, "exists": exists and not missing}
    return item, parts, (path, digest, length)


def scan(manager, browse=False):
    with manager.operation("ollama", "scan"):
        source = windows.choose("directory") if browse else Path.home() / ".ollama" / "models"
        if source is None:
            return None
        target = manager.model_dirs("ollama") / "LLM"
        if not source.exists():
            raise EngineError("Хранилище не найдено. Укажите папку с каталогами manifests и blobs.")
        source = windows.local_path(source)
        if source == target or target in source.parents or source in target.parents:
            raise EngineError("Выберите отдельное хранилище Ollama за пределами папки назначения.")
        base = checked(source, source / "manifests")
        if not base.is_dir() or not checked(source, source / "blobs").is_dir():
            raise EngineError("Выберите папку моделей Ollama, содержащую manifests и blobs.")
        entries, rows = {}, []
        pending = [base]
        count = 0
        while pending:
            folder = pending.pop()
            for file in checked(source, folder).iterdir():
                count += 1
                if count > 8192:
                    raise EngineError("Слишком много записей в каталоге manifests.")
                relative = file.relative_to(base)
                try:
                    if checked(source, file).is_dir():
                        if len(relative.parts) < 8:
                            pending.append(file)
                        continue
                    item, _, record = describe(source, target, relative)
                    key = uuid4().hex
                    entries[key] = (relative, record, item["missing"])
                    rows.append(dict(item, id=key))
                except (ValueError, RecursionError, RuntimeError, OSError, EngineError) as error:
                    rows.append({"name": relative.as_posix(), "issue": str(error) if isinstance(error, EngineError)
                                 else "Неполная или неподдерживаемая модель. Проверьте файлы."})
        token = uuid4().hex
        manager.ollama_scan = (token, source, target, entries)
        return {"source": str(source), "target": str(target), "scan": token,
                "free": shutil.disk_usage(target).free, "reserve": MIN_FREE,
                "models": sorted(rows, key=lambda x: x["name"].casefold())}


def progress(manager, delta=0):
    with manager.lock:
        if manager.cancel.is_set():
            raise EngineError("Импорт отменён. Исходные модели сохранены.")
        manager.running["processed"] += delta


def transfer(manager, selection):
    with manager.operation("ollama", "import"):
        snapshot = getattr(manager, "ollama_scan", None)
        if not snapshot or selection.scan != snapshot[0]:
            raise EngineError("Список устарел. Повторите поиск моделей.")
        _, source, target, entries = snapshot
        if (target != manager.model_dirs("ollama") / "LLM" or source != windows.local_path(source)
                or not set(selection.ids) <= entries.keys() or len(set(selection.ids)) != len(selection.ids)):
            raise EngineError("Проверьте выбор моделей и повторите поиск.")
        parts, records = {}, {}
        missing = {}
        for key in selection.ids:
            relative, original, planned = entries[key]
            item, blobs, record = describe(source, target, relative)
            if record != original or item["missing"] != planned:
                raise EngineError("Файлы изменились после поиска. Повторите поиск.")
            parts.update(blobs)
            missing.update(planned)
            path, digest, length = record
            records[path] = (digest, length)
        check_space(target, sum(missing.values()) + sum(x[1] for x in records.values()))
        with manager.lock:
            manager.running.update(cancellable=True, processed=0, total=sum(x[1] for x in parts.values()))
        with TemporaryDirectory(dir=target, prefix=".velvet-import-") as temp:
            publish = []
            # Verify even existing shared data before making any new manifest visible.
            for path, (digest, length) in [*parts.items(), *records.items()]:
                dest = checked(target, target / path)
                exists = dest.exists()
                origin = dest if exists else checked(source, source / path)
                if not origin.is_file() or origin.stat().st_size != length:
                    raise EngineError("Размер файла изменился. Повторите поиск.")
                staged = Path(temp) / uuid4().hex
                checksum = hashlib.sha256()
                with origin.open("rb") as stream:
                    if not exists:
                        with staged.open("xb") as out:
                            remaining = length
                            while remaining:
                                progress(manager)
                                block = stream.read(min(4 * 1024**2, remaining))
                                if not block:
                                    raise EngineError("Загрузка модели не завершена.")
                                out.write(block)
                                remaining -= len(block)
                        publish.append((staged, dest))
                    with (origin if exists else staged).open("rb") as saved:
                        while block := saved.read(4 * 1024**2):
                            checksum.update(block)
                            progress(manager, len(block) if path in parts else 0)
                if checksum.hexdigest() != digest:
                    raise EngineError("Контрольная сумма не совпала. Проверьте исходные файлы и копии в Velvet.")
            with manager.lock:
                if manager.cancel.is_set():
                    raise EngineError("Импорт отменён.")
                manager.running["cancellable"] = False
            for staged, dest in publish:
                checked(target, dest).parent.mkdir(parents=True, exist_ok=True)
                checked(target, dest)
                # Atomic, no replace. Windows rename fails for any conflicting destination.
                if os.name == "nt":
                    staged.rename(dest)
                else:
                    os.link(staged, dest)
        manager.ollama_scan = None
        return {"count": len(records), "bytes": sum(missing.values())}
