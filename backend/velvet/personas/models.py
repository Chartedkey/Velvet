from pydantic import Field, JsonValue

from ..ai_lab.config import StrictModel
from ..ai_lab.registry import Identifier


class MemoryConfig(StrictModel):
    enabled: bool = True
    max_messages: int = Field(default=30, ge=0, le=200)


class Persona(StrictModel):
    id: Identifier
    name: str = Field(min_length=1, max_length=80)
    system_prompt: str = Field(min_length=1, max_length=4000)
    greeting: str | None = None
    memory_config: MemoryConfig = Field(default_factory=MemoryConfig)
    style_refs: list[str] = Field(default_factory=list)
    avatar_path: str | None = None
    extra: dict[str, JsonValue] = Field(default_factory=dict)
