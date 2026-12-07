from pathlib import Path

from pydantic import Field, model_validator

from .config import StrictModel, bundled_root, local_path, read_json, user_root, write_json
from .registry import Identifier, ImageModel, LLMModel, ModelRegistry


class PresetSpec(StrictModel):
    chat_model_id: Identifier
    image_model_id: Identifier
    workflow_id: Identifier | None = None
    temperature: float = Field(default=0.7, ge=0, le=2, allow_inf_nan=False)
    context_length: int = Field(default=4096, ge=128, le=262144)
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
    path = local_path(user, "config/presets.user.json")
    override = read_json(path) if path.exists() else {}
    return merge_presets(registry, read_json(bundled / "presets.json"), override)


def save_presets(registry, override, bundled=None, user=None):
    bundled = bundled or bundled_root()
    user = user or user_root()
    presets = merge_presets(registry, read_json(bundled / "presets.json"), override)
    write_json(local_path(user, "config/presets.user.json"), override)
    return presets


def merge_presets(registry, raw, override):
    if not isinstance(override, dict) or set(override) - {"active", "presets"}:
        raise ValueError("Invalid preset configuration")
    overrides = override.get("presets", {})
    if not isinstance(overrides, dict) or any(not isinstance(value, dict) for value in overrides.values()):
        raise ValueError("Invalid preset overrides")
    raw["active"] = override.get("active", raw["active"])
    for key, value in overrides.items():
        raw["presets"][key] = {**raw["presets"].get(key, {}), **value}
    presets = Presets.model_validate(raw)
    for preset in presets.presets.values():
        if not isinstance(registry.get_model(preset.chat_model_id), LLMModel):
            raise ValueError("Unknown chat model")
        if not isinstance(registry.get_model(preset.image_model_id), ImageModel):
            raise ValueError("Unknown image model")
        if preset.workflow_id and not registry.get_workflow(preset.workflow_id):
            raise ValueError("Unknown workflow")
    return presets
