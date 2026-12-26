"""Offline recovery for a missing desktop database. Caller holds desktop_lease."""
import os
import shutil
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from . import engine_windows as windows
from .db import COLLECTIONS, open_database
from .storage import (
    DATABASE, MIN_FREE, Storage, StorageError, freeze_database, load_pointer,
    snapshot_database, verify_database,
)


def missing_target(core: Path, home: Path) -> Path:
    core = core.resolve(strict=True)
    layout = Storage(core.parent)
    if core.name.casefold() != "core" or load_pointer(home) != layout:
        raise StorageError("Проверьте корневую папку установки Velvet.")
    data = layout.folder("data")
    if data.resolve() != data or data.is_symlink() or data.is_junction():
        raise StorageError("Папка Data перенаправлена. Восстановление остановлено.")
    target = data / DATABASE
    # A WAL or a rollback journal may contain the last committed state.
    if data.exists() and any(p.name.casefold().startswith(DATABASE) for p in data.iterdir()):
        raise StorageError("В Data уже есть база или её служебные файлы. Сохраните их и соберите журналы.")
    return target


def check_schema(database: Path):
    verify_database(database)
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        tables = {name for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if (tables != set(COLLECTIONS) | {"alembic_version"}
                or db.execute("SELECT 1 FROM sqlite_master WHERE type IN ('trigger','view')").fetchone()
                or db.execute("SELECT version_num FROM alembic_version").fetchall() != [("0001_demo",)]):
            raise StorageError("Выберите резервную копию совместимой версии Velvet.")
        for table in COLLECTIONS:
            if [r[1] for r in db.execute(f'PRAGMA table_info("{table}")')] != ["id", "data"]:
                raise StorageError("Структура базы Velvet повреждена.")
            if db.execute(f'SELECT 1 FROM "{table}" WHERE NOT json_valid(data) LIMIT 1').fetchone():
                raise StorageError("База Velvet содержит повреждённые записи.")


def recover(core: Path, home: Path, action: str) -> bool:
    target = missing_target(core, home)
    source = None
    if action in ("find", "restore"):
        selected = windows.choose("directory" if action == "find" else "backup")
        if selected is None:
            return False
        if action == "find":
            # Accept either the original root or its Data folder.
            if not (selected / DATABASE).is_file():
                selected = selected / "Data"
            selected = selected / DATABASE
        source = windows.local_path(selected)
        if (source != selected or source.suffix.lower() != ".sqlite3" or not source.is_file()
                or not source.stat().st_size):
            raise StorageError("Выберите локальный файл базы Velvet без перенаправлений.")
    elif action != "new":
        raise StorageError("Неизвестный способ восстановления.")

    required = MIN_FREE
    if source:
        wal = source.with_name(DATABASE + "-wal")
        required += source.stat().st_size + (wal.stat().st_size if wal.exists() else 0)
    if shutil.disk_usage(target.parent.parent).free < required:
        raise StorageError("Недостаточно места для восстановления базы.")
    with TemporaryDirectory(dir=target.parent.parent, prefix=".velvet-recovery-") as tmp:
        staged = Path(tmp) / DATABASE
        if source:
            verify_database(source)
            with freeze_database(source):
                snapshot_database(source, staged)
        else:
            open_database(Path(tmp)).dispose()
        check_schema(staged)
        # Recheck after the Windows picker and copy. Publish only a complete,
        # independent database, never replace a file created concurrently.
        if missing_target(core, home) != target:
            raise StorageError("Путь к хранилищу изменился.")
        target.parent.mkdir(exist_ok=True)
        if os.name == "nt":
            staged.rename(target)  # Windows refuses an existing destination.
        else:
            os.link(staged, target)
    return True
