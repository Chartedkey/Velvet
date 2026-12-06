"""Read-only bundled settings and local user configuration."""
import json
import os
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile

from pydantic import BaseModel, ConfigDict


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


def bundled_root() -> Path:
    return Path(__file__).resolve().parents[3] / "config"


def user_root() -> Path:
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".local" / "share"))
    if not base.is_absolute():
        raise ValueError("LOCALAPPDATA must be absolute")
    return base / "Velvet"


def local_path(root: Path, relative: str) -> Path:
    windows = PureWindowsPath(relative)
    candidate = Path(relative)
    if not relative or windows.anchor or candidate.is_absolute():
        raise ValueError("Expected a relative path")
    if ".." in windows.parts or ".." in candidate.parts:
        raise ValueError("Path traversal")
    if any(":" in part for part in windows.parts):
        raise ValueError("Invalid path")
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
