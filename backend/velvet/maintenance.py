"""One-shot desktop actions, including when opening the database failed."""
import json
import sqlite3
import subprocess
from pathlib import Path

from .engine_archive import EngineError
from .recovery import recover
from .storage import Storage, StorageError, control_home, desktop_lease
from .support import manage_logs, record


def maintenance(core: Path, action: str):
    storage = Storage(core.resolve(strict=True).parent)
    try:
        if action == "collect":
            return manage_logs(storage, action)
        home = control_home()
        with desktop_lease(home):
            if not recover(core, home, action):
                return "Выбор отменён."
            record(storage, "storage", action)
            return "База подготовлена. Закройте Velvet и запустите его снова."
    except (StorageError, EngineError) as error:
        record(storage, "storage", action, "error")
        return str(error)
    except (OSError, sqlite3.Error, ValueError, RuntimeError, subprocess.SubprocessError):
        record(storage, "storage", action, "error")
        return ("Не удалось создать архив. Проверьте права записи и свободное место."
                if action == "collect" else "Восстановление не выполнено. Проверьте файл, свободное место и права доступа.")


def run_command(core, action):
    # ASCII transport also works with PyInstaller's Windows pipe encoding.
    print(json.dumps(maintenance(core, action), ensure_ascii=True), flush=True)
