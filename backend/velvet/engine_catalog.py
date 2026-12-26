"""Read-only local model discovery. Never inspect weights or follow redirects."""
import json
import os
import re
from http.client import HTTPException
from pathlib import Path, PureWindowsPath
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener

from .engines import ENDPOINTS, MODEL_FOLDERS, EngineError, NoRedirect
from .storage import Storage

EXTENSIONS = {".safetensors", ".ckpt", ".pt", ".pth", ".bin", ".gguf", ".sft", ".pkl"}
LIMIT = 4096
MAX_RESPONSE = 4 * 1024 * 1024
ROUTES = {
    "ollama": {"/api/tags", "/api/ps"},
    "comfyui": {"/queue", *(f"/models/{name}" for name in MODEL_FOLDERS)},
}


def read_api(kind: str, route: str):
    if route not in ROUTES[kind]:
        raise EngineError("Неизвестный метод локального API.")
    base = urlsplit(ENDPOINTS[kind])._replace(path="").geturl()
    try:
        opener = build_opener(ProxyHandler({}), NoRedirect())
        with opener.open(base + route, timeout=3) as response:
            data = response.read(MAX_RESPONSE + 1)
        if len(data) > MAX_RESPONSE:
            raise ValueError
        return json.loads(data)
    except (OSError, ValueError, RecursionError, HTTPException) as error:
        raise EngineError("Не удалось прочитать данные локального API. Проверьте движок и его версию.") from error


def model_name(value):
    if (not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255}", value)
            or ".." in value or "//" in value or "://" in value):
        return None
    return value


def ollama_entries(route):
    data = read_api("ollama", route)
    items = data.get("models") if isinstance(data, dict) else None
    if not isinstance(items, list) or len(items) > LIMIT or not all(isinstance(item, dict) for item in items):
        raise EngineError("Неожиданный список моделей Ollama.")
    return items


def local_ollama_name(item):
    name = model_name(item.get("name") or item.get("model"))
    if (not name or item.get("remote_host") or item.get("remote_model")
            or re.search(r"[:_-]cloud(?:$|[:_-])", name, re.I)):
        return None
    return name


def ollama_catalog():
    installed = ollama_entries("/api/tags")
    try:
        running = {item.get("digest") for item in ollama_entries("/api/ps") if isinstance(item.get("digest"), str)}
    except EngineError:
        running = None
    models = []
    skipped = 0
    for item in installed:
        name = local_ollama_name(item)
        if not name:
            skipped += 1
            continue
        details = item.get("details")
        quant = details.get("quantization_level") if isinstance(details, dict) else None
        size, digest = item.get("size"), item.get("digest")
        models.append({
            "name": name, "bytes": size if type(size) is int and 0 <= size < 2**53 else None,
            "quantization": quant if isinstance(quant, str) and re.fullmatch(r"[\w.+-]{1,48}", quant) else None,
            "loaded": digest in running if running is not None and isinstance(digest, str) and digest else None,
        })
    return {"models": sorted(models, key=lambda row: row["name"].casefold()), "skipped": skipped}


def relative_name(name):
    if not isinstance(name, str) or not name or len(name) > 1024 or any(ord(c) < 32 for c in name):
        return None
    path = PureWindowsPath(name)
    if path.anchor or ".." in path.parts or ":" in name or path.suffix.lower() not in EXTENSIONS:
        return None
    return path.as_posix()


def local_files(folder: Path):
    # Do not dereference user-created symlinks, junctions or nested mount points.
    pending = [folder]
    files = {}
    incomplete = False
    while pending:
        parent = pending.pop()
        try:
            if parent.is_symlink() or parent.is_junction() or parent.is_mount() or parent.resolve() != parent:
                incomplete = True
                continue
            with os.scandir(parent) as entries:
                for entry in entries:
                    path = Path(entry.path)
                    if entry.is_symlink() or path.is_junction():
                        incomplete = True
                        continue
                    if entry.is_dir(follow_symlinks=False):
                        pending.append(path)
                    elif entry.is_file(follow_symlinks=False):
                        name = relative_name(path.relative_to(folder).as_posix())
                        if name:
                            files[name] = entry.stat(follow_symlinks=False).st_size
                    if len(files) >= LIMIT or len(pending) >= LIMIT:
                        return files, True
        except (OSError, RuntimeError):
            incomplete = True
    return files, incomplete


def comfy_catalog(storage: Storage, online: bool):
    groups = []
    root = storage.folder("models")
    if root.is_symlink() or root.is_junction() or root.resolve() != root:
        raise EngineError("Папка Models перенаправлена. Проверьте хранилище Velvet.")
    for key, directory in MODEL_FOLDERS.items():
        local, incomplete = local_files(root / directory)
        visible = None
        if online:
            try:
                names = read_api("comfyui", f"/models/{key}")
                if isinstance(names, list) and len(names) <= LIMIT:
                    visible = {value for item in names if (value := relative_name(item))}
            except EngineError:
                pass  # Keep disk results for older ComfyUI versions.
        # Only relative names are compared. Same names can occur in different roots.
        rows = []
        for name in sorted(set(local) | (visible or set()), key=str.casefold):
            rows.append({"name": name, "bytes": local.get(name), "visible": name in visible if visible is not None else None})
        groups.append({"directory": directory, "files": rows, "incomplete": incomplete,
                       "checked": visible is not None})
    return {"root": str(root), "groups": groups}
