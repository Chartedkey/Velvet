"""Local engine setup. The configured paths are separate from inference providers."""
import json
import os
import re
import shutil
import subprocess
from http.client import HTTPException
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory, gettempdir
from threading import Event, Lock
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

from ruamel.yaml import YAML
from ruamel.yaml.error import YAMLError

from . import engine_windows as windows
from .ai_lab.config import read_json, write_json
from .engine_archive import EngineError, check_cancelled, check_space, extract_portable
from .storage import Storage

NAMES = {"ollama": "Ollama", "comfyui": "ComfyUI"}
ENDPOINTS = {"ollama": "http://127.0.0.1:11434/api/version", "comfyui": "http://127.0.0.1:8188/system_stats"}
MODEL_FOLDERS = {"checkpoints": "Checkpoints", "diffusion_models": "Diffusion_Models",
                 "text_encoders": "Text_Encoders", "vae": "VAE"}


def managed_dir(path: Path, root: Path):
    if path.resolve() != path or not path.is_relative_to(root):
        raise EngineError("Каталог Velvet перенаправлен или указывает за пределы хранилища.")
    path.mkdir(exist_ok=True)
    with NamedTemporaryFile(dir=path):
        pass
    return path


def portable(path: Path) -> bool:
    for relative in ("ComfyUI/main.py", "python_embeded/python.exe", "run_nvidia_gpu.bat"):
        entry = path / relative
        if not entry.is_file() or entry.resolve() != entry or not entry.stat().st_size:
            return False
    return True


def comfy_config(target: Path, models: Path, backups: Path):
    path = target / "ComfyUI/extra_model_paths.yaml"
    if path.resolve() != path or (path.exists() and not path.is_file()):
        raise EngineError("extra_model_paths.yaml должен быть обычным локальным файлом.")
    yaml = YAML()
    yaml.preserve_quotes = True
    yaml.width = 120
    exists = path.is_file()
    previous = b""
    try:
        if exists:
            with path.open("rb") as handle:
                previous = handle.read(1024 * 1024 + 1)
            if len(previous) > 1024 * 1024:
                raise EngineError("extra_model_paths.yaml слишком большой для безопасного изменения.")
        settings = yaml.load(previous.decode("utf-8-sig"))
    except (UnicodeError, YAMLError, ValueError, RecursionError) as error:
        raise EngineError("Не удалось прочитать extra_model_paths.yaml. Исходный файл сохранён.") from error
    if settings is None:
        # Loading a comments-only document returns None. Keep those comments below.
        if any(line.strip() and not line.lstrip().startswith(b"#") for line in previous.splitlines()):
            previous_text = ""
        else:
            previous_text = previous.decode("utf-8-sig")
        settings = {}
    elif not isinstance(settings, dict):
        raise EngineError("extra_model_paths.yaml должен содержать список именованных настроек.")
    else:
        previous_text = ""
    block = {"base_path": str(models), **MODEL_FOLDERS}
    if "velvet_shared_models" in settings:
        if settings["velvet_shared_models"] == block:
            return
        raise EngineError("В extra_model_paths.yaml уже есть другая настройка velvet_shared_models. Проверьте её вручную.")
    settings["velvet_shared_models"] = block
    temporary = None
    try:
        with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            if previous_text:
                handle.write(previous_text.rstrip("\r\n") + "\n")
            yaml.dump(settings, handle)
        if exists:
            stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
            with (backups / f"comfyui-extra-model-paths-{stamp}.yaml").open("xb") as handle:
                handle.write(previous)
        temporary.replace(path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def probe_api(kind: str) -> str:
    try:
        opener = build_opener(ProxyHandler({}), NoRedirect())
        with opener.open(ENDPOINTS[kind], timeout=2) as response:
            payload = response.read(64 * 1024 + 1)
        if len(payload) > 64 * 1024:
            raise ValueError
        parsed = json.loads(payload)
        version = parsed["version"] if kind == "ollama" else parsed["system"]["comfyui_version"]
        if not isinstance(version, str) or not re.fullmatch(r"[0-9][A-Za-z0-9.+_-]{0,63}", version):
            raise ValueError
        return version
    except (URLError, HTTPException, OSError, UnicodeError, ValueError, KeyError, TypeError, RecursionError) as error:
        raise EngineError("Локальный API недоступен или вернул неожиданный ответ. Запустите движок и проверьте порт.") from error


class EngineBusy(EngineError):
    """The exclusive engine operation is held by another request."""


class EngineSetup:
    def __init__(self, storage: Storage):
        self.storage = storage
        self.lock = Lock()
        self.running: dict | None = None
        self.cancel = Event()
        self.ollama_metadata = {}

    def target(self, kind: str) -> Path:
        return self.storage.folder("engines") / NAMES[kind]

    def config_path(self) -> Path:
        path = self.storage.folder("data") / "engines.json"
        if path.resolve() != path:
            raise EngineError("Файл подключений движков указывает за пределы своего расположения.")
        return path

    def settings(self):
        path = self.config_path()
        try:
            if not path.exists():
                return {}
            settings = read_json(path)
            if (not isinstance(settings, dict) or set(settings) - NAMES.keys()
                    or any(not isinstance(item, dict) or not isinstance(item.get("path"), str)
                           or not Path(item["path"]).is_absolute()
                           or (item.get("version") is not None and not isinstance(item["version"], str))
                           for item in settings.values())):
                raise ValueError
            return settings
        except (ValueError, RecursionError) as error:
            raise EngineError("Не удалось прочитать сохранённые подключения движков.") from error

    def discover_ollama(self):
        registered = windows.installed_ollama()
        default = Path(os.environ["LOCALAPPDATA"]) / "Programs/Ollama" if "LOCALAPPDATA" in os.environ else None
        for candidate in (self.target("ollama"), *registered, default):
            if candidate and candidate.is_absolute() and (candidate / "ollama.exe").is_file():
                return candidate.resolve(), registered.get(candidate)
        return None, None

    def path_for(self, kind: str, candidate: Path):
        path = windows.local_path(candidate)
        root = self.storage.root
        allowed = path == self.target(kind) or path.is_relative_to(self.target(kind))
        if path != candidate and candidate.is_relative_to(root):
            raise EngineError("Каталог движка в Velvet не должен быть ссылкой.")
        if (path.is_relative_to(root) and not allowed) or root.is_relative_to(path):
            raise EngineError("Каталог движка конфликтует с хранилищем Velvet.")
        if not path.is_dir():
            raise EngineError("Выберите папку установленного движка.")
        return path

    def status(self):
        settings = self.settings()
        with self.lock:
            operation = self.running.copy() if self.running else None
        rows = {}
        for kind in NAMES:
            saved = settings.get(kind)
            detected = self.target(kind)
            version = None
            if kind == "ollama" and not saved:
                detected, version = self.discover_ollama()
            elif kind == "comfyui" and not portable(detected):
                detected = None
            path = Path(saved["path"]) if saved else detected
            available = bool(path and path.is_dir() and ((kind == "ollama" and (path / "ollama.exe").is_file())
                                                        or (kind == "comfyui" and portable(path))))
            if saved:
                version = saved.get("version")
            if kind == "ollama" and available and os.name == "nt":
                # Refresh previously unknown versions without modifying engines.json.
                try:
                    exe = path / "ollama.exe"
                    key = (exe, exe.stat().st_mtime_ns, path.stat().st_mtime_ns)
                    if key not in self.ollama_metadata and exe.resolve() == exe:
                        self.ollama_metadata = {key: windows.ollama_version(exe)}
                    version = self.ollama_metadata.get(key) or version
                except (EngineError, OSError, subprocess.SubprocessError):
                    pass
            rows[kind] = {
                "path": str(path) if path else None, "target": str(self.target(kind)),
                "version": version, "endpoint": ENDPOINTS[kind],
                "status": ("connected" if available else "missing") if saved else ("detected" if available else "unconfigured"),
            }
        return {"enabled": True, "engines": rows, "operation": operation}

    @contextmanager
    def operation(self, kind: str, action: str):
        with self.lock:
            if self.running:
                raise EngineBusy("Дождитесь завершения текущей операции с движком.")
            self.cancel.clear()
            self.running = {"kind": kind, "action": action, "cancellable": False}
        try:
            yield
        finally:
            with self.lock:
                self.running = None

    def request_cancel(self):
        with self.lock:
            if not self.running or not self.running["cancellable"]:
                raise EngineError("Сейчас нет импорта, который можно отменить.")
            self.cancel.set()
            self.running["cancellable"] = False
            return self.running["kind"]

    def is_busy(self):
        with self.lock:
            return self.running is not None

    def model_dirs(self, kind: str):
        root = self.storage.root
        models = managed_dir(self.storage.folder("models"), root)
        for name in (MODEL_FOLDERS.values() if kind == "comfyui" else ["LLM"]):
            managed_dir(models / name, root)
        return models

    def configure(self, kind: str, path: Path, settings):
        if kind == "ollama":
            executable = path / "ollama.exe"
            if not executable.is_file() or executable.resolve() != executable:
                raise EngineError("В выбранной папке не найден обычный файл ollama.exe.")
            try:
                version = windows.ollama_version(executable)
            except (EngineError, OSError, subprocess.SubprocessError):
                version = None
            windows.set_ollama_models(self.model_dirs(kind) / "LLM")
            message = "Ollama подключён. Полностью завершите Ollama и запустите его снова, чтобы применить OLLAMA_MODELS."
        else:
            if not portable(path):
                raise EngineError("Выберите корень Windows Portable NVIDIA с ComfyUI, встроенным Python и run_nvidia_gpu.bat.")
            models = self.model_dirs(kind)
            backups = managed_dir(self.storage.folder("backups"), self.storage.root)
            comfy_config(path, models, backups)
            version = comfy_version(path)
            message = "ComfyUI подключён. Перезапустите ComfyUI, чтобы применить пути к общей библиотеке моделей."
        settings[kind] = {"path": str(path), "version": version}
        write_json(self.config_path(), settings)
        return message

    def install(self, kind: str, source: Path, settings):
        root = self.storage.root
        engines = managed_dir(self.storage.folder("engines"), root)
        target = managed_dir(self.target(kind), root)
        windows.local_path(target)
        windows.local_path(engines)
        if any(target.iterdir()):
            raise EngineError("Целевая папка уже содержит файлы. Подключите существующую установку или освободите папку вручную.")
        source = windows.local_path(source)
        if not source.is_file() or source.is_relative_to(target):
            raise EngineError("Выберите исходный пакет вне целевого каталога движка.")
        if kind == "ollama":
            if source.name.casefold() != "ollamasetup.exe":
                raise EngineError("Выберите официальный файл OllamaSetup.exe.")
            discovered, _ = self.discover_ollama()
            if discovered or windows.installed_ollama() or shutil.which("ollama.exe"):
                raise EngineError("Ollama уже установлен в Windows. Подключите существующую установку.")
            size = source.stat().st_size
            check_space(target, max(size * 2, 1024 ** 3))
            check_space(Path(gettempdir()), size)
            with windows.read_locked(source):
                windows.run_ollama_setup(source, target)
            return self.configure(kind, target, settings)
        if source.suffix.casefold() != ".7z":
            raise EngineError("Выберите архив Windows Portable NVIDIA в формате .7z.")
        with self.lock:
            self.running["cancellable"] = True
        with TemporaryDirectory(prefix=".velvet-comfyui-import-", dir=engines) as temporary:
            stage = Path(temporary).resolve()
            with windows.read_locked(source) as stream:
                extract_portable(source, stream, stage, self.cancel)
            content = stage
            if not portable(content):
                children = list(stage.iterdir())
                if len(children) != 1 or not children[0].is_dir() or not portable(children[0]):
                    raise EngineError("В архиве отсутствуют обязательные файлы ComfyUI Windows Portable NVIDIA.")
                content = children[0]
            models = self.model_dirs(kind)
            backups = managed_dir(self.storage.folder("backups"), root)
            comfy_config(content, models, backups)
            version = comfy_version(content)
            with self.lock:
                check_cancelled(self.cancel)
                self.running["cancellable"] = False
            # rmdir refuses a non-empty target. On Windows rename also refuses any
            # conflicting destination created after rmdir.
            target.rmdir()
            try:
                content.rename(target)
            except OSError:
                target.mkdir(exist_ok=True)
                raise
            try:
                settings[kind] = {"path": str(target), "version": version}
                write_json(self.config_path(), settings)
            except OSError:
                target.rename(content)
                target.mkdir()
                raise
        return "ComfyUI размещён и подключён. Можно запустить run_nvidia_gpu.bat вручную."

    def run(self, kind: str, action: str):
        with self.operation(kind, action):
            return self.perform(kind, action)

    def perform(self, kind, action):
        settings = self.settings()
        if action == "probe":
            return {"version": probe_api(kind)}
        if action == "open":
            row = self.status()["engines"][kind]
            os.startfile(str(self.path_for(kind, Path(row["path"] or row["target"]))), "explore")
            return {}
        if action == "discover":
            chosen = self.discover_ollama()[0] if kind == "ollama" else self.target(kind)
            if chosen is None:
                raise EngineError("Установка не найдена. Укажите её папку вручную.")
        else:
            chosen = windows.choose(kind if action == "install" else "directory")
            if chosen is None:
                return {"message": "Выбор отменён."}
        if action == "install":
            message = self.install(kind, chosen, settings)
        else:
            message = self.configure(kind, self.path_for(kind, chosen), settings)
        return {"message": message}


def comfy_version(path: Path):
    try:
        with (path / "ComfyUI/comfyui_version.py").open(encoding="utf-8") as handle:
            text = handle.read(4096)
        match = re.search(r'^__version__\s*=\s*[\'\"]([0-9][A-Za-z0-9.+_-]{0,63})[\'\"]', text, re.M)
        return match[1] if match else None
    except (OSError, UnicodeError):
        return None


def engine_issue(error: Exception):
    if isinstance(error, EngineError):
        return str(error)
    if isinstance(error, subprocess.TimeoutExpired):
        return "Системная операция Windows превысила время ожидания. Повторите попытку."
    return "Не удалось завершить операцию. Проверьте права записи, свободное место и доступность пути."
