"""Private preferences for saved image configurations, independent of graph exports."""
from threading import Lock
from typing import Literal

from pydantic import Field, StrictBool, model_validator

from ..engines import EngineError
from .config import StrictModel, read_json, write_json
from .image_graphs import ImageLibrary, settings_path
from .registry import Identifier

_lock = Lock()
View = Literal["lab", "studio"]


class Picks(StrictModel):
    favorites: list[Identifier] = Field(default_factory=list, max_length=512)
    last: dict[View, Identifier] = Field(default_factory=dict)


class Edit(StrictModel):
    id: Identifier
    favorite: StrictBool | None = None
    view: View | None = None

    @model_validator(mode="after")
    def single_change(self):
        if (self.favorite is None) == (self.view is None):
            raise ValueError
        return self


def preferences(storage, change: Edit | None = None):
    path = storage.folder("data") / "image-preferences.json"
    with _lock:
        try:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError
            picks = Picks.model_validate(read_json(path)) if path.exists() else Picks()
            if change:
                library = settings_path(storage)
                models = ImageLibrary.model_validate(read_json(library)).models if library.exists() else {}
                if change.id not in models:
                    raise EngineError("Модель недоступна. Обновите список сохранённых моделей.")
                if change.view:
                    picks.last[change.view] = change.id
                else:
                    picks.favorites = [key for key in picks.favorites if key in models and key != change.id]
                    if change.favorite:
                        picks.favorites.append(change.id)
                write_json(path, picks.model_dump())
            return picks
        except (ValueError, OSError, RuntimeError) as error:
            raise EngineError("Проверьте Data/image-preferences.json и доступ к библиотеке моделей.") from error
