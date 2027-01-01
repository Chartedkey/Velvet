from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StringConstraints, model_validator

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Score = Annotated[int, Field(ge=0, le=100)]
Category = Literal["Факты", "События", "Предпочтения", "Отношения", "Резюме"]
Profile = Literal["eco", "balanced", "quality"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Traits(Input):
    warmth: Score = 50
    humor: Score = 50
    initiative: Score = 50
    romance: Score = 50
    talkative: Score = 50
    seriousness: Score = 50
    empathy: Score = 50
    confidence: Score = 50
    independence: Score = 50


class Character(Input):
    description: str | None = Field(default=None, max_length=4000)
    system_prompt: str | None = Field(default=None, max_length=4000)
    name: Short
    age: int = Field(ge=18, le=120)
    style: str = Field(default="", max_length=4000)
    appearance: str = Field(default="", max_length=4000)
    biography: str = Field(default="", max_length=4000)
    interests: str = Field(default="", max_length=4000)
    personality: str = Field(default="", max_length=4000)
    speech: str = Field(default="", max_length=4000)
    relationship: str = Field(default="", max_length=4000)
    greeting: Text
    traits: Traits = Field(default_factory=Traits)
    references: list[str] = Field(default_factory=list, max_length=10)
    confirmed: bool = False


class Message(Input):
    request_id: Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9-]{1,64}$")]
    content: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]
    persona_id: str | None = Field(default=None, max_length=128)
    model: str | None = Field(default=None, max_length=256)
    picture: Literal["new", "text"] | None = None
    scene_from: str | None = Field(default=None, min_length=1, max_length=128)
    compare_face: str | None = Field(default=None, min_length=1, max_length=128)
    discuss: str | None = Field(default=None, max_length=128)
    frame: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$")
    photo: str | None = Field(default=None, min_length=4, max_length=11184812, repr=False)
    consent: StrictBool = False

    @model_validator(mode="after")
    def valid(self):
        if sum(bool(x) for x in (self.picture, self.discuss, self.photo, self.frame, self.scene_from, self.compare_face)) > 1:
            raise ValueError
        if self.compare_face and self.content:
            raise ValueError
        if (self.photo or self.frame) and not self.consent:
            raise ValueError
        if not (self.content or self.photo or self.frame or self.scene_from or self.compare_face):
            raise ValueError
        return self


class ImageRequest(Input):
    prompt: Text
    clothing: str = Field(default="", max_length=150)
    background: str = Field(default="", max_length=150)
    lighting: str = Field(default="", max_length=150)
    style: str = Field(default="", max_length=150)
    size: Literal["512×768", "768×1024", "1024×1024"] = "512×768"
    in_chat: bool = False
    simulate_oom: bool = False


class Memory(Input):
    keywords: str = Field(default="", max_length=160)
    content: Text
    category: Category = "Факты"
    pinned: bool = False
    source: str | None = None


class Settings(Input):
    profile: Profile = "balanced"
    hardware: Literal["auto", "target"] = "auto"
    panel: bool = True
