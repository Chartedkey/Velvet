"""Private, explicitly saved scene projects. No model files, photos or persona IDs."""
from datetime import datetime, timezone
from threading import Lock
from typing import Annotated, Literal, get_args
from uuid import uuid4

from pydantic import Field, StrictBool, StringConstraints, model_validator

from .config import StrictModel, read_json, write_json

Detail = Literal["subjects", "place", "time", "weather", "action", "lighting", "framing", "mood", "clothes"]
DETAILS = get_args(Detail)
DetailText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
Scene = Annotated[str, StringConstraints(min_length=1, max_length=4096, pattern=r"\S")]
Key = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{32}$")]
Mode = Literal["translate", "adapt", "improve", "creative"]
Art = Literal["auto", "photo", "cinematic", "anime", "digital", "cartoon", "semi", "custom"]


class Character(StrictModel):
    role: str = Field(max_length=80)
    outfit: str | None = Field(default=None, max_length=400, repr=False)
    appearance: str = Field(min_length=1, max_length=800, pattern=r"\S", repr=False)


class Plan(StrictModel):
    initiative: Literal["careful", "partner", "free"] = "partner"
    card: StrictBool = False
    details: dict[Detail, DetailText] = Field(default_factory=dict)
    locked: list[Detail] = Field(default_factory=list, max_length=len(DETAILS))
    cast: list[Character] = Field(default_factory=list, max_length=4)

    @model_validator(mode="after")
    def check(self):
        if not set(self.locked) <= self.details.keys() or len(set(self.locked)) != len(self.locked):
            raise ValueError("Invalid locked fields")
        return self

    def context(self):
        result = {}
        if self.card:
            result.update(details=self.details, locked=self.locked)
        if self.cast:
            result["cast"] = [c.model_dump(exclude_none=True) for c in self.cast]
        return result


class Exchange(StrictModel):
    message: str = Field(min_length=1, max_length=600, pattern=r"\S")
    reply: str = Field(min_length=1, max_length=2400, pattern=r"\S")


class Suggestion(StrictModel):
    scene: Scene
    changes: dict[Detail, DetailText] = Field(default_factory=dict)


class Project(StrictModel):
    id: Key | None = None
    title: str = Field(min_length=1, max_length=80, pattern=r"\S")
    scene: Scene
    original: Scene | None = None
    plan: Plan
    mode: Mode = "adapt"
    art: Art = "auto"
    custom_art: str = Field(default="", max_length=180)
    candidate: Suggestion | None = None
    include_dialogue: StrictBool = False
    history: list[Exchange] = Field(default_factory=list, max_length=20, repr=False)
    context_count: int = Field(default=0, ge=0, le=2, strict=True)
    message: str = Field(default="", max_length=600, repr=False)

    @model_validator(mode="after")
    def check(self):
        if self.context_count > len(self.history) or (not self.include_dialogue and (self.history or self.message)):
            raise ValueError("Dialogue was not requested")
        if self.candidate and set(self.candidate.changes).intersection(self.plan.locked):
            raise ValueError("Locked field")
        return self


class Saved(Project):
    id: Key
    updated: datetime


class Library(StrictModel):
    projects: list[Saved] = Field(default_factory=list, max_length=50)


_lock = Lock()


class ProjectError(Exception):
    pass


def projects(storage, *, save: Project | None = None, delete: str | None = None):
    path = storage.folder("data") / "scene-projects.json"
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            library = Library.model_validate(read_json(path)) if path.exists() else Library()
            items = library.projects
            key = save.id if save else delete
            if key is not None:
                previous = next((p for p in items if p.id == key), None)
                if previous is None:
                    raise ProjectError("Проект не найден. Обновите список проектов.")
                items.remove(previous)
            if save:
                if len(items) >= 50:
                    raise ProjectError("Сохранено 50 проектов. Удалите ненужный или обновите существующий.")
                if any(p.title.casefold() == save.title.strip().casefold() for p in items):
                    raise ProjectError("Это название занято. Выберите другое или обновите проект.")
                items.insert(0, Saved(id=key or uuid4().hex, title=save.title.strip(), updated=datetime.now(timezone.utc),
                                      **save.model_dump(exclude={"id", "title"})))
            result = library.model_dump(mode="json", exclude_none=True)
            if save or delete is not None:
                write_json(path, result)
            return result
        except (ValueError, OSError, RuntimeError) as error:
            raise ProjectError("Проверьте Data/scene-projects.json и права на папку. Проекты не изменены.") from error
