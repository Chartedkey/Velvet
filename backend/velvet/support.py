"""Local support bundle. Never persist free text, URLs, paths or engine output."""
import json
import os
import platform
import re
import shutil
import subprocess
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from zipfile import ZIP_DEFLATED, ZipFile

import psutil

from .engines import NAMES, probe_api
from .providers import gpu_status
from .storage import DATABASE, Storage, control_home
from .version import app_version

ENGINE_EVENTS = {"install", "attach", "discover", "probe", "open", "cancel", "start", "stop", "restart", "models", "scan"}
EVENTS = {
    "velvet": {"start", "ready", "stop", "recovery"},
    "backend": {"startup", "request", "shutdown", "validation"},
    "frontend": {"exception", "rejection"},
    "storage": {"check", "missing", "new", "find", "restore", "backup"},
    "updater": {"checking", "available", "current", "download", "install", "check", "prepare"},
    "resources": {"mock_oom", "mock_job", "text", "image", "load", "release", "blocked", "recover", "oom",
                  "engine_oom", "critical_vram", "vram_duration", "vram_strict", "preflight",
                  "ram_limit", "telemetry", "placement", "prompt", "appearance", "persona", "benchmark", "comparison", "reaction"},
    "ollama": ENGINE_EVENTS, "comfyui": ENGINE_EVENTS,
}
RESULTS = {"ok", "error", "cancelled", "busy", "timeout"}
DAILY_LIMIT = 14 * 1024 * 1024  # Seven UTC files, under 100 MiB combined.
LOCK = Lock()


def log_folder(storage: Storage) -> Path:
    for folder in (storage.folder("logs"), control_home() / "Logs"):
        try:
            if folder.resolve() != folder:
                continue
            folder.mkdir(parents=True, exist_ok=True)
            if folder.is_dir() and os.access(folder, os.W_OK):
                # Windows os.access does not test the directory ACL.
                if os.name == "nt":
                    with NamedTemporaryFile(dir=folder):
                        pass
                return folder
        except (OSError, RuntimeError):
            continue
    raise OSError("Logs unavailable")


def owned(path: Path):
    return (re.fullmatch(r"velvet-\d{8}\.log", path.name) and not path.is_symlink()
            and path.resolve() == path and path.is_file() and path.stat().st_nlink == 1)


def files(folder, today, clear=False):
    keep = {(today - timedelta(days=i)).strftime("velvet-%Y%m%d.log") for i in range(7)}
    active = []
    for path in folder.glob("velvet-????????.log"):
        if not owned(path):
            continue
        if clear or path.name not in keep or path.stat().st_size > DAILY_LIMIT:
            path.unlink()
        else:
            active.append(path)
    return sorted(active)


def record(storage, component, event, result="ok"):
    if not storage or event not in EVENTS.get(component, ()) or result not in RESULTS:
        return
    try:
        with LOCK:
            now = datetime.now(timezone.utc)
            folder = log_folder(storage)
            path = folder / now.strftime("velvet-%Y%m%d.log")
            if not path.exists():
                files(folder, now)
                path.touch(exist_ok=False)
            line = f"{now:%Y-%m-%dT%H:%M:%SZ} {component} {event} {result}\n".encode("ascii")
            if owned(path) and path.stat().st_size + len(line) <= DAILY_LIMIT:
                with path.open("ab") as output:
                    output.write(line)
    except (OSError, RuntimeError):
        pass  # Diagnostics must not prevent startup or database recovery.


def history(folder, now, notes):
    grouped = defaultdict(lambda: deque(maxlen=4000))
    try:
        for path in files(folder, now):
            with path.open("rb") as stream:
                # A foreign or modified file must never be copied into a bundle.
                for raw in stream:
                    if len(raw) > 96 or not raw.isascii():
                        continue
                    fields = raw.decode("ascii").split()
                    if len(fields) != 4:
                        continue
                    stamp, name, event, result = fields
                    if (not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", stamp)
                            or event not in EVENTS.get(name, ()) or result not in RESULTS):
                        continue
                    line = " ".join(fields)
                    grouped[name].append(line)
                    if result in {"error", "timeout", "busy"}:
                        grouped["errors"].append(line)
    except (OSError, RuntimeError):
        notes.append("Часть журнала недоступна.")
    return grouped


def numeric_version(value):
    return value if re.fullmatch(r"\d+(?:\.\d+){1,4}", value) else None


def hardware(storage, notes):
    data = {}
    try:
        ram = psutil.virtual_memory()
        data.update(cpu_cores=psutil.cpu_count(logical=False), cpu_threads=psutil.cpu_count(), ram_total_bytes=ram.total, ram_available_bytes=ram.available)
        data["disk_free_bytes"] = shutil.disk_usage(storage.root).free
    except (OSError, psutil.Error):
        notes.append("Не удалось прочитать все показатели памяти или диска.")
    try:
        gpu = gpu_status()
        if gpu["available"]:
            name = gpu["name"]
            data["gpu"] = {
                "model": name if re.fullmatch(r"NVIDIA [A-Za-z0-9 .()-]{1,72}", name) else None,
                "driver": numeric_version(gpu["driver"]),
                "total_mib": int(gpu["total"]), "free_mib": int(gpu["free"]),
            }
        else:
            notes.append("Данные NVIDIA недоступны.")
    except (OSError, ValueError, subprocess.SubprocessError):
        notes.append("Не удалось проверить GPU.")
    return data


def collect(storage: Storage) -> Path:
    now = datetime.now(timezone.utc)
    folder = log_folder(storage)
    notes = [f"Velvet {app_version()} · {now:%Y-%m-%d %H:%M UTC}", "Чат и студия работают в деморежиме. Тесты используют локальные Ollama и ComfyUI."]
    grouped = history(folder, now, notes)
    system = {"velvet": app_version(), "os": platform.system(), "os_version": numeric_version(platform.version()),
              "python": platform.python_version()}
    metrics = hardware(storage, notes)
    for key in ("data", "models", "engines", "backups", "logs"):
        try:
            exists = storage.folder(key).is_dir()
        except OSError:
            exists = False
        grouped["storage"].append(f"{key}: {'present' if exists else 'unavailable'}")
    try:
        present = (storage.folder("data") / DATABASE).is_file()
    except OSError:
        present = False
    notes.append("Файл базы найден." if present else "Файл базы недоступен.")
    for kind, label in NAMES.items():
        try:
            version = numeric_version(probe_api(kind))
            status = version or "доступен, версия не определена"
        except Exception:
            status = "недоступен"
        notes.append(f"{label} · локальный API: {status}")
        grouped[kind].append(f"API: {status}")
    if "gpu" in metrics:
        gpu = metrics["gpu"]
        grouped["resources"].append(f"VRAM MiB free/total: {gpu['free_mib']}/{gpu['total_mib']}")
    if "ram_available_bytes" in metrics:
        grouped["resources"].append(f"RAM bytes available/total: {metrics['ram_available_bytes']}/{metrics['ram_total_bytes']}")
    if grouped["errors"]:
        notes.append("Последние ошибки (UTC):")
        notes.extend(list(grouped["errors"])[-10:])
    else:
        notes.append("В доступных журналах ошибок нет.")
    target = folder / now.strftime("Velvet_Diagnostics_%Y-%m-%d_%H%M%S_%f.zip")
    with target.open("xb") as output:
        try:
            with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
                archive.writestr("summary.txt", "\n".join(notes))
                archive.writestr("system.json", json.dumps(system, indent=2))
                archive.writestr("hardware.json", json.dumps(metrics, indent=2))
                for name in (*EVENTS, "errors"):
                    archive.writestr(f"{name}.log", "\n".join(grouped[name]) or "Нет доступных событий.")
        except Exception:
            output.close()
            target.unlink(missing_ok=True)
            raise
    return target


def manage_logs(storage: Storage, action: str) -> str:
    if action == "clear":
        with LOCK:
            files(log_folder(storage), datetime.now(timezone.utc), clear=True)
        return "Рабочие журналы очищены. Архивы сохранены."
    if action == "open":
        os.startfile(str(log_folder(storage)), "explore")
        return "Папка журналов открыта."
    if action != "collect":
        raise ValueError
    archive = collect(storage)
    try:
        explorer = Path(os.environ["SystemRoot"]) / "explorer.exe"
        subprocess.Popen([str(explorer), "/select,", str(archive)])
    except OSError:
        return f"Создан {archive.name}. Откройте папку журналов вручную."
    return f"Готово · {archive.name}"
