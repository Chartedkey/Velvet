"""Validate archive metadata and stream 7-Zip output to Velvet-owned files."""
import re
import shutil
import subprocess
import sys
from contextlib import contextmanager
from pathlib import Path
from threading import Event, Thread
from zlib import crc32

from py7zr import SevenZipFile

from .storage import MIN_FREE


class EngineError(RuntimeError):
    pass


class Cancelled(EngineError):
    pass


def check_cancelled(cancel: Event):
    if cancel.is_set():
        raise Cancelled("Импорт ComfyUI отменён. Временные файлы удалены.")


def check_space(path: Path, size: int):
    free = shutil.disk_usage(path).free
    if free < size + MIN_FREE:
        gib = 1024 ** 3
        raise EngineError(f"Недостаточно места. Нужно {(size + MIN_FREE) / gib:.2f} ГиБ, доступно {free / gib:.2f} ГиБ.")


def member_path(name: str) -> tuple[str, ...]:
    parts = tuple(name.replace("\\", "/").split("/"))
    for item in parts:
        if (not item or item.endswith((" ", ".")) or re.search(r'[\x00-\x1f:<>|?*"~]', item)
                or re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]",
                                item.split(".", 1)[0].rstrip(" "), re.I)):
            raise EngineError("В архиве обнаружен небезопасный путь Windows.")
    return parts


def archive_plan(stream, stage: Path, cancel: Event):
    files = []
    nodes = {}
    explicit = set()
    directories = []
    with SevenZipFile(stream) as archive:
        if archive.needs_password() or len(archive.files) > 150_000:
            raise EngineError("Архив зашифрован или содержит слишком много файлов.")
        for entry in archive.files:
            check_cancelled(cancel)
            parts = member_path(entry.filename)
            key = tuple(part.casefold() for part in parts)
            if key in explicit:
                raise EngineError("Архив содержит конфликтующие имена файлов.")
            explicit.add(key)
            if (entry.is_symlink or entry.is_junction or entry.is_socket
                    or not (entry.is_directory or entry.is_file)):
                raise EngineError("Архив содержит ссылку или специальный файл.")
            for depth in range(1, len(parts) + 1):
                node = (parts[:depth], depth < len(parts) or entry.is_directory)
                if nodes.setdefault(key[:depth], node) != node:
                    raise EngineError("Архив содержит конфликтующие пути.")
            path = stage.joinpath(*parts)
            if entry.is_directory:
                directories.append(path)
                continue
            size, crc = entry.uncompressed, entry.crc32
            if type(size) is not int or size < 0 or (size and crc is None):
                raise EngineError("В архиве отсутствует размер или контрольная сумма файла.")
            files.append((path, size, crc))
    check_space(stage, sum(size for _, size, _ in files) + 4096 * len(nodes))
    return directories, files


def decoder() -> str:
    if getattr(sys, "frozen", False):
        command = Path(sys._MEIPASS) / "7zip/7za.exe"
        if command.is_file():
            return str(command)
    else:
        command = shutil.which("7zz") or shutil.which("7z")
        if command:
            return command
    raise EngineError("Средство распаковки 7-Zip недоступно. Проверьте установку Velvet.")


@contextmanager
def decoded_stream(source: Path, cancel: Event):
    process = subprocess.Popen(
        [decoder(), "x", "-t7z", "-so", "-bso0", "-bsp0", "-bse0", "--", str(source)],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    finished = Event()

    def stop_on_cancel():
        while not finished.wait(0.1):
            if cancel.is_set():
                process.kill()
                return

    watcher = Thread(target=stop_on_cancel, daemon=True)
    watcher.start()
    try:
        with process.stdout:
            yield process.stdout
        if process.wait():
            check_cancelled(cancel)
            raise EngineError("7-Zip не смог прочитать архив. Проверьте целостность архива.")
    finally:
        finished.set()
        watcher.join()
        if process.poll() is None:
            process.kill()
        process.wait()


def extract_portable(source: Path, stream, stage: Path, cancel: Event):
    try:
        directories, files = archive_plan(stream, stage, cancel)
        for path in directories:
            check_cancelled(cancel)
            path.mkdir(parents=True, exist_ok=True)
        # 7-Zip emits members in archive order. It never writes archive paths.
        # Exact byte counts and each non-empty member's CRC are checked before publish.
        with decoded_stream(source, cancel) as unpacked:
            for path, remaining, expected in files:
                check_cancelled(cancel)
                path.parent.mkdir(parents=True, exist_ok=True)
                checksum = 0
                with path.open("xb") as handle:
                    while remaining:
                        data = unpacked.read(min(remaining, 1024 * 1024))
                        check_cancelled(cancel)
                        if not data:
                            raise EngineError("В архиве меньше данных, чем заявлено. Проверьте целостность архива.")
                        handle.write(data)
                        checksum = crc32(data, checksum)
                        remaining -= len(data)
                if expected is not None and checksum != expected:
                    raise EngineError("Контрольная сумма файла не совпала. Проверьте целостность архива.")
            if unpacked.read(1):
                raise EngineError("Архив содержит неожиданные данные.")
        check_cancelled(cancel)
    except EngineError:
        raise
    except Exception as error:
        raise EngineError("Не удалось распаковать .7z. Проверьте целостность архива и доступность диска.") from error
