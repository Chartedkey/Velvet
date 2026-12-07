import sys
from functools import lru_cache
from pathlib import Path

from .ai_lab.config import read_json


@lru_cache(maxsize=1)
def app_version() -> str:
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[2]))
    return read_json(root / "frontend" / "package.json")["version"]
