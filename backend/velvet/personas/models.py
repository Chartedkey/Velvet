from typing import Annotated
from uuid import uuid4

from pydantic import AliasChoices, Field, JsonValue, StringConstraints, field_validator

from ..ai_lab.config import StrictModel, relative_path
from ..ai_lab.registry import Identifier
from ..schemas import Traits

Prompt = Annotated[str, StringConstraints(max_length=4000)]


class MemoryConfig(StrictModel):
    suggest: bool = True
    enabled: bool = True
    max_messages: int = Field(default=30, ge=0, le=200)


class Outfit(StrictModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    description: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]


class Persona(StrictModel):
    id: Identifier = Field(default_factory=lambda: uuid4().hex)
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    description: Prompt = ""
    biography: Prompt = ""
    greeting: Prompt | None = None
    age: int = Field(default=25, ge=18, le=120)
    system_prompt: Prompt = ""
    appearance_prompt: Prompt = ""
    visual_style_prompt: Prompt = ""
    reference_images: list[str] = Field(default_factory=list, max_length=10,
                                       validation_alias=AliasChoices("reference_images", "style_refs"))
    avatar_path: str | None = None
    chat_model_id: Identifier | None = None
    image_model_id: Identifier | None = None
    workflow_id: Identifier | None = None
    temperature: float | None = Field(default=None, ge=0, le=2, allow_inf_nan=False)
    context_length: int | None = Field(default=None, ge=128, le=262144)
    memory_config: MemoryConfig = Field(default_factory=MemoryConfig)
    extra: dict[str, JsonValue] = Field(default_factory=dict)

    # Legacy profile details and IDs of uploads in the local database.
    interests: Prompt = ""
    personality: Prompt = ""
    speech: Prompt = ""
    relationship: Prompt = ""
    traits: Traits = Field(default_factory=Traits)
    reference_ids: list[str] = Field(default_factory=list, max_length=10)
    avatar_reference_id: str | None = None
    portrait_reference_id: str | None = None
    outfits: list[Outfit] = Field(default_factory=list, max_length=12)
    version: int = Field(default=1, ge=1)
    demo: bool = False

    @field_validator("outfits")
    @classmethod
    def unique_outfits(cls, outfits):
        if len({item.name.casefold() for item in outfits}) != len(outfits):
            raise ValueError("Duplicate outfit name")
        return outfits

    @field_validator("reference_images")
    @classmethod
    def validate_paths(cls, paths):
        return [relative_path(path) for path in paths]

    @field_validator("avatar_path")
    @classmethod
    def validate_avatar(cls, path):
        return relative_path(path) if path is not None else None
