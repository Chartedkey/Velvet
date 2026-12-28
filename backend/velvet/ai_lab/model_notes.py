"""Private notes keyed by the main file, independent of presets and generation jobs."""
from threading import Lock
from typing import Annotated

from pydantic import AfterValidator, Field

from ..engine_catalog import local_ollama_name, relative_name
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


def text_key(value: str) -> str:
    if not local_ollama_name({"name": value}):
        raise ValueError("Invalid local tag")
    return value


TextKey = Annotated[str, AfterValidator(text_key)]


class TextEdit(StrictModel):
    key: TextKey
    text: Text = Field(repr=False)


class TextNotes(StrictModel):
    items: dict[TextKey, Text] = Field(default_factory=dict, repr=False, max_length=4096)


def library(storage, change: Edit | TextEdit | None = None, *, text_models=False):
    schema = TextNotes if text_models else Notes
    path = storage.folder("data") / ("ollama-notes.json" if text_models else "image-model-notes.json")
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            notes = schema.model_validate(read_json(path)) if path.exists() else schema()
            if change:
                if text := change.text.strip():
                    notes.items[change.key] = text
                else:
                    notes.items.pop(change.key, None)
                write_json(path, schema(items=notes.items).model_dump())
            return notes.items
        except (ValueError, OSError, RuntimeError) as error:
            raise EngineError(f"Заметки недоступны. Проверьте Data/{path.name} и права на папку.") from error
