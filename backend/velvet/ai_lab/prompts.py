"""Explicit, local bookmarks for the image lab, separate from model settings."""
from threading import Lock
from uuid import uuid4

from pydantic import Field, field_validator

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


class Bookmark(StrictModel):
    title: str = Field(min_length=1, max_length=80, repr=False)
    positive: str = Field(min_length=1, max_length=4096, repr=False)
    negative: str = Field(default="", max_length=4096, repr=False)
    face: FaceText | None = None
    seed: int | None = Field(default=None, strict=True, ge=0, le=9007199254740991)

    @field_validator("title", "positive")
    @classmethod
    def nonempty(cls, value, info):
        if not value.strip():
            raise ValueError("Empty prompt or title")
        return value.strip() if info.field_name == "title" else value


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
