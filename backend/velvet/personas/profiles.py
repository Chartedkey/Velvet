"""Canonical persona profiles and adapters for the original M0–M1 API."""
from uuid import uuid4

from .. import db
from ..schemas import Character
from .models import Persona
from .store import PersonaStore

LEGACY_FIELDS = ("name", "age", "biography", "interests", "personality", "speech", "relationship", "traits")


def legacy_profile(persona):
    if persona is None:
        return None
    values = persona.model_dump(include=set(LEGACY_FIELDS))
    references = persona.reference_ids
    return {
        **values, "id": "active", "persona_id": persona.id, "greeting": persona.greeting or "",
        "appearance": persona.appearance_prompt, "style": persona.visual_style_prompt,
        "references": references, "avatar_reference_id": persona.avatar_reference_id,
        **({"portrait_reference_id": persona.portrait_reference_id} if persona.portrait_reference_id else {}),
        "version": persona.version, "demo": persona.demo,
    }


def from_legacy(character, previous=None, **changes):
    values = character.model_dump(include=set(LEGACY_FIELDS) | {"greeting"})
    if previous is None:
        values["system_prompt"] = character.personality
    for key in ("system_prompt", "description"):
        if getattr(character, key) is not None:
            values[key] = getattr(character, key)
    return Persona.model_validate({
        **(previous.model_dump() if previous else {}), **values, "reference_ids": character.references,
        "appearance_prompt": character.appearance, "visual_style_prompt": character.style, **changes,
    })


def current(connection):
    persona_id = db.active_id(connection)
    return PersonaStore(connection=connection).get(persona_id) if persona_id else None


def migrate_legacy(connection):
    legacy = db.get(connection, "character", "active")
    if legacy is None or db.active_id(connection):
        return
    character = Character.model_validate({key: value for key, value in legacy.items() if key in Character.model_fields})
    persona = from_legacy(character, version=legacy["version"], demo=legacy["demo"])
    store = PersonaStore(connection=connection)
    # Older standalone persona JSON could use "active" as an ordinary identifier.
    store.save(persona)
    db.select_persona(connection, persona.id)
    db.adopt_unowned(connection, persona.id)
    db.remove(connection, "character", "active")


def local_copy(persona, *, name=None):
    return Persona.model_validate({
        **persona.model_dump(), "id": uuid4().hex, "name": name or persona.name,
        "version": 1, "demo": False, "reference_ids": [], "avatar_reference_id": None,
        "portrait_reference_id": None,
    })
