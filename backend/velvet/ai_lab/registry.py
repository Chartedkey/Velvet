"""Configuration records, not a workflow executor."""
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .config import StrictModel, bundled_root, local_path, read_json, user_root

Identifier = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
SHA256 = Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class Components(StrictModel):
    checkpoint: str | None = None
    diffusion_model: str | None = None
    text_encoder: str | None = None
    vae: str | None = None


class WorkflowSpec(StrictModel):
    path: str
    sha256: SHA256


class SamplingDefaults(StrictModel):
    steps: int | None = Field(default=None, gt=0)
    cfg: float | None = Field(default=None, allow_inf_nan=False)
    sampler: str | None = None
    scheduler: str | None = None


class Capabilities(StrictModel):
    style_reference: bool = False
    multiple_references: bool = False
    cpu_offload: bool = False


class ResourceEstimate(StrictModel):
    vram_mib: int | None = Field(default=None, gt=0)
    ram_mib: int | None = Field(default=None, gt=0)


class LLMModel(StrictModel):
    id: Identifier
    provider: Literal["ollama"] = "ollama"
    model_name: str | None = None
    enabled: bool = False
    parameters_b: float | None = Field(default=None, gt=0)
    quantization: str | None = None
    license: str | None = None

    @model_validator(mode="after")
    def check_enabled(self):
        if self.enabled and not (self.model_name and self.license):
            raise ValueError("Enabled model requires name and license")
        return self


class ImageModel(StrictModel):
    id: Identifier
    family: str
    architecture: Literal["checkpoint", "split", "distilled"]
    provider: Literal["comfyui"] = "comfyui"
    enabled: bool = False
    license: str | None = None
    components: Components = Field(default_factory=Components)
    workflow: WorkflowSpec | None = None
    prompt_style: Literal["tags", "natural"] = "natural"
    sampling_defaults: SamplingDefaults = Field(default_factory=SamplingDefaults)
    capabilities: Capabilities = Field(default_factory=Capabilities)
    estimated_resources: ResourceEstimate = Field(default_factory=ResourceEstimate)

    @model_validator(mode="after")
    def check_components(self):
        c = self.components
        if not self.enabled and not any(c.model_dump().values()):
            return self
        checkpoint = bool(c.checkpoint)
        split = all((c.diffusion_model, c.text_encoder, c.vae))
        if self.architecture == "checkpoint" and not checkpoint:
            raise ValueError("Checkpoint is required")
        if self.architecture == "split" and not split:
            raise ValueError("Split architecture requires all three components")
        if self.architecture == "distilled" and not (checkpoint or split):
            raise ValueError("Distilled model needs a checkpoint or complete split")
        if self.enabled and not (self.license and self.workflow):
            raise ValueError("Enabled model needs license and workflow")
        return self


class ModelRegistry(StrictModel):
    llm_models: list[LLMModel] = Field(default_factory=list)
    image_models: list[ImageModel] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_ids(self):
        ids = [m.id for m in self.llm_models + self.image_models]
        if len(set(ids)) != len(ids):
            raise ValueError("Duplicate model ID")
        return self

    def get_model(self, model_id: str) -> LLMModel | ImageModel:
        for model in self.llm_models + self.image_models:
            if model.id == model_id:
                return model
        raise KeyError(model_id)


def load_registry(bundled: Path | None = None, user: Path | None = None) -> ModelRegistry:
    bundled = bundled or bundled_root()
    user = user or user_root()
    base = ModelRegistry.model_validate(read_json(bundled / "models_registry.json"))
    path = user / "config" / "models_registry.user.json"
    additional = ModelRegistry.model_validate(read_json(path)) if path.exists() else ModelRegistry()
    for registry, root in ((base, bundled / "workflows"), (additional, user / "workflows")):
        for model in registry.image_models:
            if model.workflow:
                local_path(root, model.workflow.path)
        if any(m.enabled for m in registry.llm_models + registry.image_models):
            raise ValueError("Real model activation is deferred to M2.0.2")
    return ModelRegistry(
        llm_models=base.llm_models + additional.llm_models,
        image_models=base.image_models + additional.image_models,
    )
