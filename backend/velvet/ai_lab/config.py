"""Read-only bundled settings and local user configuration."""
import json
import os
import sys
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile

from pydantic import BaseModel, ConfigDict


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def bundled_root() -> Path:
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3])) / "config"


def user_root() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".local" / "share"))
    if not base.is_absolute():
        raise ValueError("LOCALAPPDATA must be absolute")
    return base / "Velvet"


def relative_path(relative: str) -> str:
    windows = PureWindowsPath(relative)
    if not windows.parts or windows.anchor or ".." in windows.parts:
        raise ValueError("Expected a relative path inside the configuration directory")
    for part in windows.parts:
        if part.endswith((" ", ".")) or any(char in part for char in ':<>|?*"\x00'):
            raise ValueError("Invalid path")
        if PureWindowsPath(part).is_reserved():
            raise ValueError("Reserved path")
    return "/".join(windows.parts)


def local_path(root: Path, relative: str) -> Path:
    candidate = Path(relative_path(relative))
    root = root.resolve()
    result = (root / candidate).resolve()
    if not result.is_relative_to(root) or result == root:
        raise ValueError("Path outside configuration directory")
    return result


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as handle:
            temporary = Path(handle.name)
            json.dump(data, handle, ensure_ascii=False, indent=2, allow_nan=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
