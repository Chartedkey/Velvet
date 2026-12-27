"""Storage layout, migration and the per-user desktop data lease."""
import hashlib
import os
import shutil
import sqlite3
import time
from contextlib import contextmanager, closing
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory

from .ai_lab.config import read_json, user_root, write_json

DATABASE = "velvet.sqlite3"
MIN_FREE = 16 * 1024 * 1024
DIRECTORIES = {
    "core": "Core", "engines": "Engines", "models": "Models", "data": "Data",
    "workflows": "Workflows", "backups": "Backups", "cache": "Cache", "logs": "Logs",
}


class StorageError(RuntimeError):
    pass


class MissingDatabase(StorageError):
    pass


@dataclass(frozen=True)
class Storage:
    root: Path

    def folder(self, key: str) -> Path:
        return self.root / DIRECTORIES[key]

    def status(self, *, desktop: bool = True):
        data = self.folder("data")
        return {
            "root": str(self.root),
            "folders": {key: str(self.folder(key)) for key in DIRECTORIES},
            "free_bytes": shutil.disk_usage(data if data.is_dir() else self.root).free,
            "can_open": desktop and os.name == "nt",
        }

    def open(self, key: str) -> None:
        folder = self.root if key == "root" else self.folder(key)
        if os.name != "nt" or not folder.is_dir() or not folder.resolve().is_relative_to(self.root):
            raise StorageError("Каталог недоступен.")
        os.startfile(str(folder), "explore")


def development_data() -> Path:
    return Path(os.getenv("VELVET_DATA_DIR", user_root() / "data")).resolve()


def control_home() -> Path:
    # Keep the pointer outside the selected root and outside the app bundle.
    return user_root()


@contextmanager
def desktop_lease(home: Path, *, wait=0):
    home.mkdir(parents=True, exist_ok=True)
    file = home / "storage.lock"
    with file.open("a+b") as handle:
        deadline = time.monotonic() + wait
        while True:
            handle.seek(0)
            try:
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as error:
                if time.monotonic() >= deadline:
                    raise StorageError("Хранилище Velvet уже открыто в другом процессе. Закройте второй экземпляр и повторите запуск.") from error
                time.sleep(0.1)
        yield


def validate_directory(path: Path, root: Path) -> None:
    if path.exists() and (not path.is_dir() or not path.resolve().is_relative_to(root)):
        raise StorageError(f"Недоступный каталог: {path.name}.")


def tree_files(path: Path):
    if not path.exists():
        return
    if path.is_symlink() or path.resolve().parent != path.parent.resolve():
        raise StorageError("При переносе обнаружена ссылка за пределы каталога.")
    if path.is_file():
        yield path
        return
    for child in path.iterdir():
        yield from tree_files(child)


def digest(path: Path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").digest()


def copy_verified(source: Path, destination: Path) -> None:
    files = list(tree_files(source))
    for file in files:
        target = destination / file.relative_to(source)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            if digest(file) != digest(target):
                raise StorageError("Обнаружен конфликт пользовательских файлов.")
            continue
        shutil.copy2(file, target)
        if digest(file) != digest(target):
            raise StorageError("Контрольная сумма перенесённого файла не совпала.")


def verify_database(path: Path) -> None:
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as connection:
        if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise StorageError("SQLite не прошла проверку целостности.")


@contextmanager
def freeze_database(path: Path):
    """The writer reservation spans the snapshot, file copies and pointer publication."""
    if not path.is_file():
        yield
        return
    with closing(sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=1)) as guard:
        try:
            guard.execute("BEGIN IMMEDIATE")
        except sqlite3.Error as error:
            raise StorageError("Закройте предыдущий экземпляр Velvet перед переносом.") from error
        try:
            yield
        finally:
            guard.rollback()


def snapshot_database(source: Path, destination: Path) -> None:
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original:
        with closing(sqlite3.connect(destination)) as copy:
            original.backup(copy)
    verify_database(destination)


def backup_before_update(layout: Storage) -> Path:
    source = layout.folder("data") / DATABASE
    backups = layout.folder("backups")
    validate_directory(backups, layout.root)
    if not source.is_file() or source.is_symlink() or not backups.is_dir() or not source.resolve().is_relative_to(layout.root):
        raise StorageError("База или папка резервных копий недоступна.")
    wal = source.with_name(DATABASE + "-wal")
    required = MIN_FREE + source.stat().st_size + (wal.stat().st_size if wal.exists() else 0)
    if shutil.disk_usage(backups).free < required:
        raise StorageError("Недостаточно места для резервной копии.")
    with TemporaryDirectory(prefix=".update-backup-", dir=backups) as directory:
        snapshot = Path(directory) / DATABASE
        with freeze_database(source):
            snapshot_database(source, snapshot)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
        completed = backups / f"update-{stamp}.sqlite3"
        snapshot.replace(completed)
        return completed


def load_pointer(home: Path) -> Storage | None:
    pointer = home / "storage.json"
    if not pointer.exists():
        return None
    try:
        raw = read_json(pointer)
        root = Path(raw["root"])
        if raw["schema"] != 1 or not root.is_absolute():
            raise ValueError
        return Storage(root.resolve())
    except (OSError, ValueError, TypeError, KeyError) as error:
        raise StorageError("Не удалось прочитать сохранённое расположение Velvet.") from error


def prepare_desktop(core: Path, home: Path) -> Storage:
    core = core.resolve()
    if core.name.casefold() != "core":
        raise StorageError("Установите Velvet в корневую папку через установщик M2.0.1a.")
    layout = Storage(core.parent)
    saved = load_pointer(home)
    if saved and saved != layout:
        raise StorageError("Установщик должен использовать ранее выбранную папку Velvet.")
    root = layout.root
    for key in DIRECTORIES:
        validate_directory(layout.folder(key), root)
    for name in ("Ollama", "ComfyUI"):
        validate_directory(layout.folder("engines") / name, root)

    data = layout.folder("data")
    target_db = data / DATABASE
    if saved:
        if not target_db.exists() and not target_db.is_symlink():
            raise MissingDatabase("Сохранённая база Velvet недоступна. Проверьте диск и каталог данных.")
        if not target_db.is_file() or target_db.is_symlink() or not target_db.resolve().is_relative_to(data.resolve()):
            raise StorageError("Сохранённая база Velvet недоступна. Проверьте диск и каталог данных.")
    if shutil.disk_usage(root).free < MIN_FREE:
        raise StorageError("Недостаточно свободного места для хранилища Velvet.")
    with NamedTemporaryFile(dir=root):
        pass
    for key in DIRECTORIES:
        if key != "data":
            layout.folder(key).mkdir(exist_ok=True)
            with NamedTemporaryFile(dir=layout.folder(key)):
                pass
    for name in ("Ollama", "ComfyUI"):
        (layout.folder("engines") / name).mkdir(exist_ok=True)
    if saved:
        with NamedTemporaryFile(dir=data):
            pass
        return layout
    migrate_initial(layout, home)
    return layout


def migrate_initial(layout: Storage, home: Path) -> None:
    data = layout.folder("data")
    target_db = data / DATABASE
    legacy_data = home / "data"
    old_db = legacy_data / DATABASE
    has_old = old_db.is_file()
    if legacy_data.exists() and not legacy_data.is_dir():
        raise StorageError("Прежний каталог данных недоступен.")
    if legacy_data.is_dir() and not has_old and any(legacy_data.iterdir()):
        raise StorageError("В старом каталоге есть файлы, но база Velvet недоступна.")
    same_data = has_old and old_db.resolve() == target_db.resolve()
    if target_db.is_symlink() or (old_db.is_file() and old_db.is_symlink()):
        raise StorageError("База Velvet должна быть обычным локальным файлом.")
    if target_db.exists() and has_old and not same_data:
        raise StorageError("В выбранной папке и старом хранилище найдены разные базы Velvet.")

    mappings = [(home / "config", "config"), (home / "personas", "personas"),
                (home / "workflows", "workflows")]
    mappings = [(source, name) for source, name in mappings if source.exists()
                and source.resolve() != (layout.folder("workflows") if name == "workflows" else data / name).resolve()]
    extra = [file for base, _ in mappings for file in tree_files(base)]
    if has_old and not same_data:
        extra += [file for file in tree_files(legacy_data)
                  if file.name not in {DATABASE, DATABASE + "-wal", DATABASE + "-shm", DATABASE + "-journal"}]
    db_bytes = (old_db.stat().st_size if has_old else 0)
    wal = legacy_data / (DATABASE + "-wal")
    db_bytes += wal.stat().st_size if wal.exists() else 0
    if shutil.disk_usage(layout.root).free < MIN_FREE + db_bytes * 2 + sum(file.stat().st_size for file in extra):
        raise StorageError("Недостаточно места для переноса и резервной копии.")

    installed: list[Path] = []
    with freeze_database(old_db), TemporaryDirectory(prefix=".velvet-migrate-", dir=layout.root) as scratch:
        stage = Path(scratch)
        staged_data = stage / "data"
        staged_data.mkdir()
        if has_old:
            snapshot = stage / "backup.sqlite3"
            snapshot_database(old_db, snapshot)
            if not same_data:
                shutil.copy2(snapshot, staged_data / DATABASE)
                verify_database(staged_data / DATABASE)
                for file in extra:
                    if file.is_relative_to(legacy_data):
                        target = staged_data / file.relative_to(legacy_data)
                        target.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy2(file, target)
                        if digest(file) != digest(target):
                            raise StorageError("Контрольная сумма перенесённого файла не совпала.")
        elif target_db.is_file():
            verify_database(target_db)
        else:
            with closing(sqlite3.connect(staged_data / DATABASE)) as fresh:
                fresh.execute("PRAGMA user_version=0")
            verify_database(staged_data / DATABASE)
        for source, name in mappings:
            copy_verified(source, stage / "workflows" if name == "workflows" else staged_data / name)

        def publish(source: Path, destination: Path):
            if not source.exists():
                return
            if destination.exists():
                raise StorageError(f"Конфликт данных в каталоге {destination.name}.")
            source.replace(destination)
            installed.append(destination)

        try:
            if has_old:
                stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f")
                publish(snapshot, layout.folder("backups") / f"migration-{stamp}.sqlite3")
            if not data.exists():
                publish(staged_data, data)
            else:
                for child in staged_data.iterdir():
                    publish(child, data / child.name)
            workflows = layout.folder("workflows")
            if (stage / "workflows").exists():
                for child in (stage / "workflows").iterdir():
                    publish(child, workflows / child.name)
            verify_database(target_db)
            with NamedTemporaryFile(dir=data):
                pass
            write_json(home / "storage.json", {"schema": 1, "root": str(layout.root)})
        except BaseException:
            for path in reversed(installed):
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink(missing_ok=True)
            raise
