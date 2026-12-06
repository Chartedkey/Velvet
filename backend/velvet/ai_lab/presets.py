from pathlib import Path

from pydantic import Field, model_validator

from .config import StrictModel, bundled_root, read_json, user_root
from .registry import Identifier, ImageModel, LLMModel, ModelRegistry


class PresetSpec(StrictModel):
    chat_model_id: Identifier
    image_model_id: Identifier
    keep_alive: str | int = "120s"
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    steps: int | None = Field(default=None, gt=0)
    cfg: float | None = Field(default=None, allow_inf_nan=False)
    reserve_vram_mib: int = Field(ge=0)


class Presets(StrictModel):
    active: Identifier
    presets: dict[Identifier, PresetSpec]

    @model_validator(mode="after")
    def active_exists(self):
        if self.active not in self.presets:
            raise ValueError("Unknown active preset")
        return self

    def resolve(self, registry: ModelRegistry) -> PresetSpec:
        preset = self.presets[self.active]
        chat = registry.get_model(preset.chat_model_id)
        image = registry.get_model(preset.image_model_id)
        if not isinstance(chat, LLMModel) or not isinstance(image, ImageModel):
            raise ValueError("Wrong model type")
        if not chat.enabled or not image.enabled:
            raise ValueError("Model not enabled")
        return preset


def load_presets(registry: ModelRegistry, bundled: Path | None = None,
                 user: Path | None = None) -> Presets:
    bundled = bundled or bundled_root()
    user = user or user_root()
    raw = read_json(bundled / "presets.json")
    path = user / "config" / "presets.user.json"
    if path.exists():
        override = read_json(path)
        if set(override) - {"active", "presets"}:
            raise ValueError("Unknown preset configuration key")
        raw["active"] = override.get("active", raw["active"])
        for key, value in override.get("presets", {}).items():
            raw["presets"][key] = {**raw["presets"].get(key, {}), **value}
    presets = Presets.model_validate(raw)
    for preset in presets.presets.values():
        if not isinstance(registry.get_model(preset.chat_model_id), LLMModel):
            raise ValueError("Unknown chat model")
        if not isinstance(registry.get_model(preset.image_model_id), ImageModel):
            raise ValueError("Unknown image model")
    return presets
