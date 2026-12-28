"""Local image lab bookmarks and a separately controlled, bounded description history."""
from datetime import datetime, timezone
from functools import cache
from threading import Lock
from typing import Literal
from uuid import uuid4

from pydantic import Field, StrictBool, StrictFloat, StrictInt, field_validator, model_validator

from .config import StrictModel, read_json, write_json

_lock = Lock()


class FaceText(StrictModel):
    prompt: str = Field(min_length=1, max_length=4096, repr=False)
    negative: str | None = Field(default=None, max_length=4096, repr=False)

    @field_validator("prompt")
    @classmethod
    def nonempty(cls, value):
        if not value.strip():
            raise ValueError("Empty face prompt")
        return value


@cache
def generation_rules():
    from .image_graphs import library as graphs

    return graphs().param_constraints


class Generation(StrictModel):
    profile: str = Field(pattern=r"^[a-z0-9_]{1,64}$")
    model: str = Field(max_length=255, pattern=r"^[^/\\:\x00-\x1f]*$")
    params: dict[Literal["width", "height", "steps", "cfg", "clip_skip", "scheduler", "sampler"],
                 StrictInt | StrictFloat | str]

    @field_validator("params")
    @classmethod
    def validate_params(cls, values):
        rules = generation_rules()
        if any(key not in rules or not rules[key].valid(value) for key, value in values.items()):
            raise ValueError("Invalid generation settings")
        return values


class Text(StrictModel):
    scene: str | None = Field(default=None, min_length=1, max_length=4096, repr=False)
    original: str | None = Field(default=None, min_length=1, max_length=4096, repr=False)
    generation: Generation | None = None
    positive: str = Field(default="", max_length=4096, repr=False)
    negative: str = Field(default="", max_length=4096, repr=False)
    face: FaceText | None = None
    seed: int | None = Field(default=None, strict=True, ge=0, le=9007199254740991)

    @model_validator(mode="after")
    def check(self):
        if not (self.positive.strip() or self.scene) or (self.original and not self.scene):
            raise ValueError("Missing prompt")
        if any(value and not value.strip() for value in (self.positive, self.original, self.scene)):
            raise ValueError("Blank prompt")
        return self


class Bookmark(Text):
    title: str = Field(min_length=1, max_length=80, repr=False)

    @field_validator("title")
    @classmethod
    def nonempty(cls, value):
        if not value.strip():
            raise ValueError("Empty title")
        return value.strip()


class Saved(Bookmark):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")


class Library(StrictModel):
    prompts: list[Saved]


class LibraryError(Exception):
    pass


def library(storage, *, add: Bookmark | None = None, delete: str | None = None):
    path = storage.folder("data") / "saved-prompts.json"
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            data = Library.model_validate(read_json(path)) if path.exists() else Library(prompts=[])
            if add:
                if any(item.title.casefold() == add.title.casefold() for item in data.prompts):
                    raise LibraryError("Такое название уже есть. Укажите другое, чтобы сохранить оба варианта.")
                data.prompts.insert(0, Saved(id=uuid4().hex, **add.model_dump()))
            elif delete is not None:
                item = next((p for p in data.prompts if p.id == delete), None)
                if item is None:
                    raise LibraryError("Промт не найден. Откройте список заново.")
                data.prompts.remove(item)
            result = data.model_dump(exclude_none=True)
            if add or delete is not None:
                write_json(path, result)
            return result
        except (ValueError, OSError, RuntimeError) as error:
            raise LibraryError("Библиотека недоступна. Проверьте Data/saved-prompts.json и права на папку.") from error


class HistoryText(Text):
    scene: str = Field(min_length=1, max_length=4096, repr=False)


class Recent(HistoryText):
    id: str = Field(pattern=r"^[a-f0-9]{32}$")
    created: datetime


class HistorySetting(StrictModel):
    enabled: StrictBool


class History(HistorySetting):
    prompts: list[Recent] = Field(max_length=100)


def history(storage, *, add: HistoryText | None = None, enabled=None, clear=False):
    path = storage.folder("data") / "prompt-history.json"
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            data = History.model_validate(read_json(path)) if path.exists() else History(enabled=True, prompts=[])
            if enabled is not None:
                data.enabled = enabled
            if clear:
                data.prompts.clear()
            if add:
                if not data.enabled:
                    return {"enabled": False}
                values = add.model_dump()
                previous = [p for p in data.prompts if p.model_dump(exclude={"id", "created"}) != values]
                item = Recent(id=uuid4().hex, created=datetime.now(timezone.utc), **values)
                data.prompts = [item, *previous[:99]]
            result = data.model_dump(mode="json", exclude_none=True)
            if add or clear or enabled is not None:
                write_json(path, result)
            return {"enabled": True} if add else result
        except (ValueError, OSError, RuntimeError) as error:
            raise LibraryError("История недоступна. Проверьте Data/prompt-history.json и права на папку.") from error
