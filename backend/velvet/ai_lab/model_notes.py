"""Private notes keyed by the main file, independent of presets and generation jobs."""
from threading import Lock
from typing import Annotated

from pydantic import AfterValidator, Field

from ..engine_catalog import relative_name
from ..engines import EngineError
from .config import StrictModel, read_json, relative_path, write_json

_lock = Lock()


def model_key(value: str) -> str:
    directory, _, name = value.partition("/")
    if (directory not in ("Checkpoints", "Diffusion_Models") or not name.lower().endswith(".safetensors")
            or relative_name(name) != name or relative_path(name) != name):
        raise ValueError("Invalid model name")
    return value


Key = Annotated[str, AfterValidator(model_key)]
Text = Annotated[str, Field(max_length=2000, pattern=r"^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$")]


class Edit(StrictModel):
    key: Key
    text: Text = Field(repr=False)


class Notes(StrictModel):
    items: dict[Key, Text] = Field(default_factory=dict, repr=False, max_length=4096)


def library(storage, change: Edit | None = None):
    path = storage.folder("data") / "image-model-notes.json"
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            notes = Notes.model_validate(read_json(path)) if path.exists() else Notes()
            if change:
                if text := change.text.strip():
                    notes.items[change.key] = text
                else:
                    notes.items.pop(change.key, None)
                write_json(path, Notes(items=notes.items).model_dump())
            return notes.items
        except (ValueError, OSError, RuntimeError) as error:
            raise EngineError("Заметки недоступны. Проверьте Data/image-model-notes.json и права на папку.") from error
