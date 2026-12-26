import os
import shutil
import subprocess
from collections.abc import Iterator
from typing import Protocol

import psutil

from .version import app_version

PROFILES = {
    "eco": {"chunks": 12, "image_mib": 512, "label": "Экономный"},
    "balanced": {"chunks": 20, "image_mib": 1024, "label": "Сбалансированный"},
    "quality": {"chunks": 28, "image_mib": 2048, "label": "Качество"},
}
TARGET = {"system": "Windows", "cpu": "Intel Core i5-13500", "gpu": "RTX 4070 Ti", "vram": 12288, "ram": 65536}


class ChatProvider(Protocol):
    def reply(self, character: dict, message: str, memory: list[dict]) -> Iterator[str]: ...


class ImageProvider(Protocol):
    def illustration(self, prompt: str) -> str: ...


class MockProvider:
    def reply(self, character, message, memory):
        greeting = "Рада, что ты поделился этим." if character["traits"]["warmth"] >= 50 else "Давай поговорим об этом."
        note = next((entry["content"] for entry in memory if entry["pinned"]), "")
        context = f" Я помню: {note[:100]}." if note else ""
        words = message.casefold()
        if "дожд" in words:
            topic = "В дождь хочется остаться у окна, с музыкой и чем-нибудь горячим."
        elif "кофе" in words or "кафе" in words:
            topic = "Представь угловой столик в книжном кафе: тёплый свет, тихий джаз и запах свежего кофе."
        elif "день" in words:
            topic = "Сегодня я выбирала книгу для клуба и по дороге домой зашла в маленькое кафе."
        elif character["interests"]:
            topic = f"Можно начать с того, что мне близко: {character['interests'][:100]}."
        else:
            topic = "Давай начнём с одной детали, которая тебе особенно запомнилась."
        voice = f" ({character['speech'][:80]})" if character["speech"] else ""
        return iter(f"{greeting}{voice} {topic}{context} Расскажешь ещё немного?".split(" "))

    def illustration(self, prompt):
        words = prompt.casefold()
        if any(word in words for word in ("окно", "кофе", "дожд")):
            return "/scenes/window.svg"
        if any(word in words for word in ("вечер", "город", "ноч")):
            return "/scenes/night.svg"
        return "/portrait.webp"


def gpu_status():
    command = shutil.which("nvidia-smi")
    if command is None:
        return {"available": False, "reason": "nvidia-smi не найден"}
    try:
        result = subprocess.run(
            [command, "--query-gpu=name,driver_version,memory.total,memory.free", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=3, check=True,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        name, driver, total, free = [part.strip() for part in result.stdout.splitlines()[0].split(",")]
        return {"available": True, "name": name, "driver": driver, "total": int(total), "free": int(free)}
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return {"available": False, "reason": "Не удалось получить данные GPU"}


def diagnostics(folder):
    memory = psutil.virtual_memory()
    disk = shutil.disk_usage(folder)
    return {
        "version": app_version(), "gpu": gpu_status(), "ram_total": memory.total, "ram_free": memory.available,
        "disk_free": disk.free, "data_path": str(folder), "target": TARGET, "cuda": "Совместимость не проверялась",
        "engines": {"chat": "Mock", "image": "Mock", "ollama": "Не подключён", "comfyui": "Не подключён"},
    }
