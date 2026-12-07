from pathlib import Path

from ..ai_lab.config import bundled_root, local_path, read_json, user_root, write_json
from .. import db
from .models import Persona


class PersonaStore:
    def __init__(self, bundled: Path | None = None, user: Path | None = None, *, connection=None):
        self.connection = connection
        self.bundled = (bundled or bundled_root()) / "personas"
        self.user = (user or user_root()) / "personas"

    def list(self) -> list[Persona]:
        if self.connection is not None:
            return [Persona.model_validate(row) for row in db.records(self.connection, "character")]
        result = {}
        for folder in (self.bundled, self.user):
            for file in sorted(folder.glob("*.json")):
                path = local_path(folder, file.name)
                persona = Persona.model_validate(read_json(path))
                if persona.id != file.stem:
                    raise ValueError("Persona ID does not match filename")
                result[persona.id] = persona
        return sorted(result.values(), key=lambda p: p.id)

    def get(self, persona_id: str) -> Persona:
        if self.connection is not None:
            row = db.get(self.connection, "character", persona_id)
            if row is None:
                raise KeyError(persona_id)
            return Persona.model_validate(row)
        for persona in self.list():
            if persona.id == persona_id:
                return persona
        raise KeyError(persona_id)

    def save(self, persona: Persona) -> None:
        persona = Persona.model_validate(persona.model_dump())
        if self.connection is not None:
            db.put(self.connection, "character", persona.model_dump(mode="json"))
            return
        for relative in [*persona.reference_images, persona.avatar_path]:
            if relative is not None:
                local_path(self.user, relative)
        write_json(local_path(self.user, persona.id + ".json"), persona.model_dump(mode="json"))
