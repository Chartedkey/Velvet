"""Desktop-only lifecycle and discovery. No model loads or inference here."""
import os
import socket
import time
from contextlib import nullcontext
from pathlib import Path
from urllib.parse import urlsplit

import psutil
from pydantic import Field, StrictBool

from . import engine_windows as windows
from .ai_lab import loras
from .ai_lab.face import extension
from .ai_lab.guard import Protection
from .ai_lab.reference import input_folder
from .ai_lab.config import StrictModel, read_json, write_json
from .engine_catalog import comfy_catalog, ollama_catalog, read_api
from .engines import ENDPOINTS, NAMES, EngineError, EngineSetup, portable, probe_api


class Preferences(StrictModel):
    ollama_ram: StrictBool = False
    auto_start: StrictBool = True
    stop_comfy_for_prompt: StrictBool = True
    stop_on_exit: StrictBool = True
    keep_alive: int = Field(default=900, strict=True, ge=-1, le=86400)
    protection: Protection = Field(default_factory=Protection)
    monitor: StrictBool = True
    selection: str | None = Field(default=None, min_length=1, max_length=256)


def port_busy(port):
    with socket.socket() as sock:
        sock.settimeout(0.35)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def owns_listener(child, port):
    # A simultaneous external launch could have won the port.
    return any(c.pid == child.pid and c.status == psutil.CONN_LISTEN
               and c.laddr.ip == "127.0.0.1" and c.laddr.port == port
               for c in psutil.net_connections(kind="tcp4"))


def launch_spec(manager, kind, allow_ram=False, conserve=False, target=1536):
    item = manager.settings().get(kind)
    if not item:
        raise EngineError("Сначала подключите установленный движок.")
    original = Path(item["path"])
    folder = manager.path_for(kind, original)
    if folder != original:
        raise EngineError("Папка движка перенаправлена. Подключите её заново.")
    # Pass Windows runtime and device settings without copying app tokens or Python overrides.
    keys = {"ALLUSERSPROFILE", "APPDATA", "COMSPEC", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA",
            "NUMBER_OF_PROCESSORS", "OS", "PATH", "PATHEXT", "PROCESSOR_ARCHITECTURE", "PROGRAMDATA",
            "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP",
            "TMP", "USERNAME", "USERPROFILE", "WINDIR", "CUDA_PATH", "CUDA_VISIBLE_DEVICES"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keys}
    if kind == "ollama":
        exe = folder / "ollama.exe"
        if not exe.is_file() or exe.resolve() != exe:
            raise EngineError("Не найден локальный ollama.exe.")
        env.update(OLLAMA_HOST="127.0.0.1:11434", OLLAMA_NO_CLOUD="1",
                   OLLAMA_MODELS=str(manager.model_dirs(kind) / "LLM"))
        argv = [str(exe), "serve"]
    else:
        if not portable(folder):
            raise EngineError("Проверьте установку ComfyUI Portable.")
        argv = [str(folder / "python_embeded/python.exe"), "-s", str(folder / "ComfyUI/main.py"),
                "--listen", "127.0.0.1", "--port", "8188", "--disable-auto-launch",
                "--input-directory", str(input_folder(manager.storage)),
                "--disable-all-custom-nodes", "--disable-api-nodes", "--disable-metadata",
                "--reserve-vram", str(target / 1024) if allow_ram and conserve else "1.0", "--cache-none"]
        if not allow_ram:
            argv.append("--gpu-only")
        elif conserve:
            argv.append("--disable-dynamic-vram")
    return argv, folder, env


class EngineManager(EngineSetup):
    def __init__(self, storage):
        super().__init__(storage)
        self.ollama_scan = None
        self.children = {}
        self.comfy_ram = False
        self.comfy_conserve = False
        self.comfy_target = 1536
        self.comfy_face = False
        self.preferences = Preferences()
        self.preferences_path = storage.folder("data") / "engine-runtime.json"
        try:
            if self.preferences_path.resolve() != self.preferences_path:
                raise ValueError
            if self.preferences_path.exists():
                saved = read_json(self.preferences_path)
                if isinstance(saved, dict):
                    # Existing installations retain the immediate cutoff until the owner opts in.
                    saved.setdefault("protection", {"mode": "strict"})
                self.preferences = Preferences.model_validate(saved)
        except (OSError, ValueError, RuntimeError):
            # A damaged configuration must not block Velvet or enable automatic startup.
            self.preferences = Preferences(auto_start=False)

    def save(self, preferences: Preferences):
        with self.operation("ollama", "preferences"):
            if self.preferences_path.resolve() != self.preferences_path:
                raise EngineError("Файл настроек движков перенаправлен.")
            if preferences.stop_on_exit != self.preferences.stop_on_exit and any(
                self.owned(kind) for kind in NAMES
            ):
                raise EngineError("Остановите запущенные Velvet движки перед изменением этого параметра.")
            if preferences.selection and preferences.selection != self.preferences.selection:
                if not any(row["name"] == preferences.selection for row in ollama_catalog()["models"]):
                    raise EngineError("Выбранная модель недоступна. Обновите список Ollama.")
            write_json(self.preferences_path, preferences.model_dump())
            self.preferences = preferences
            return preferences.model_dump()

    def owned(self, kind):
        child = self.children.get(kind)
        return bool(child and child.alive())

    def status(self):
        result = super().status()
        result["preferences"] = self.preferences.model_dump()
        for kind, row in result["engines"].items():
            row["owned"] = self.owned(kind)
        result["engines"]["ollama"]["models_path"] = str(self.storage.folder("models") / "LLM")
        return result

    def stop(self, kind, *, closing=False, prompt_cancel=None):
        if not self.owned(kind):
            raise EngineError("Velvet может остановить только запущенный им процесс.")
        if kind == "comfyui" and not closing:
            queue = read_api("comfyui", "/queue")
            if not isinstance(queue, dict) or any(queue.get(field) != [] for field in ("queue_running", "queue_pending")):
                raise EngineError("Проверьте очередь ComfyUI. Остановка возможна только при пустой очереди.")
            if prompt_cancel is not None:
                if not owns_listener(self.children[kind], 8188):
                    raise EngineError("Не удалось подтвердить, что ComfyUI запущен Velvet. Остановка отменена.")
                if prompt_cancel.is_set():
                    return
        try:
            self.children[kind].stop()
        except Exception as error:
            raise EngineError("Windows не удалось остановить движок. Проверьте его состояние.") from error
        del self.children[kind]

    def close(self):
        if self.preferences.stop_on_exit:
            for kind in list(self.children):
                try:
                    if self.owned(kind):
                        self.stop(kind, closing=True)
                except (OSError, EngineError):
                    pass  # The job also terminates on last handle close.
        self.children.clear()

    def start(self, kind, *, automatic=False, allow_ram=False, conserve=False, face_mode=False, target=1536):
        port = urlsplit(ENDPOINTS[kind]).port
        if port_busy(port):
            try:
                version = probe_api(kind)
            except EngineError as error:
                raise EngineError(f"Порт {port} занят, движок не отвечает. Проверьте уже запущенное приложение.") from error
            return version
        if automatic and not self.preferences.auto_start:
            raise EngineError("Автозапуск выключен. Запустите движок и обновите список.")
        if self.owned(kind):
            raise EngineError("Процесс уже запущен. Дождитесь готовности API.")
        argv, folder, env = launch_spec(self, kind, allow_ram, conserve, target)
        with (extension(self.storage) if face_mode and kind == "comfyui" else nullcontext([]) as args,
              loras.paths(self.storage) if kind == "comfyui" else nullcontext([]) as extra):
            return self._spawn(kind, port, argv + args + extra, folder, env, allow_ram, conserve, face_mode, target)

    def _spawn(self, kind, port, argv, folder, env, allow_ram, conserve, face_mode, target):
        try:
            child = windows.EngineProcess(argv, folder, env, self.preferences.stop_on_exit)
        except Exception as error:
            raise EngineError("Windows не удалось запустить движок. Проверьте путь и права доступа.") from error
        self.children[kind] = child
        if kind == "comfyui":
            self.comfy_ram = allow_ram
            self.comfy_conserve = conserve
            self.comfy_target = target
            self.comfy_face = face_mode
        deadline = time.monotonic() + 90
        try:
            while time.monotonic() < deadline:
                if not child.alive():
                    raise EngineError(f"{NAMES[kind]} завершился при запуске. Проверьте файлы и версию движка.")
                if port_busy(port):
                    try:
                        version = probe_api(kind)
                    except EngineError:
                        pass
                    else:
                        if not owns_listener(child, port):
                            raise EngineError("Порт принадлежит другому процессу. Проверьте подключение.")
                        return version
                time.sleep(0.4)
            raise EngineError("Локальный API не ответил за 90 с. Проверьте установку и драйвер.")
        except Exception as error:
            try:
                child.stop()
            except Exception as stop_error:
                raise EngineError("Проверьте состояние процесса. Остановка не подтверждена.") from stop_error
            del self.children[kind]
            if isinstance(error, EngineError):
                raise
            raise EngineError("Не удалось подтвердить запуск локального движка.") from error

    def perform(self, kind, action):
        if action in ("install", "discover", "attach") and self.owned(kind):
            raise EngineError("Остановите движок перед сменой установки.")
        if action == "stop":
            self.stop(kind)
            return {"message": f"{NAMES[kind]} остановлен."}
        if action == "restart":
            self.stop(kind)
        if action in ("start", "restart"):
            version = self.start(kind)
            return {"version": version, "message": "Движок запущен Velvet." if self.owned(kind)
                    else "Используется внешний сервер. Его процесс остаётся под вашим управлением."}
        if action == "models":
            version = self.start(kind, automatic=True)
            data = ollama_catalog() if kind == "ollama" else comfy_catalog(self.storage, True)
            return {"version": version, "catalog": data}
        if action == "scan":
            if kind != "comfyui":
                raise EngineError("Список Ollama доступен только через локальный API.")
            return {"catalog": comfy_catalog(self.storage, False)}
        return super().perform(kind, action)
