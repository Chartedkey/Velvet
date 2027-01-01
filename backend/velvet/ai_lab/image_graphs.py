"""Bind local components and generation parameters to verified ComfyUI API graphs."""
import hashlib
import json
import math
from pathlib import Path
from typing import Literal

from pydantic import Field, StrictFloat, StrictInt, model_validator

from ..engine_catalog import relative_name
from ..engines import MODEL_FOLDERS, EngineError
from . import face, loras
from .config import StrictModel, bundled_root, local_path, read_json, relative_path
from .registry import Components, Identifier, WorkflowSpec

# Input contracts are independent of architectures and filenames.
SLOTS = {
    "checkpoint": ("checkpoints", "CheckpointLoaderSimple", "ckpt_name"),
    "diffusion_model": ("diffusion_models", "UNETLoader", "unet_name"),
    "text_encoder": ("text_encoders", "CLIPLoader", "clip_name"),
    "vae": ("vae", "VAELoader", "vae_name"),
}
NODES = {loader for _, loader, _ in SLOTS.values()} | {
    "CLIPTextEncode", "CLIPSetLastLayer", "ConditioningZeroOut", "EmptyLatentImage",
    "EmptyFlux2LatentImage", "KSampler", "VAEDecode", "PreviewImage",
}


class Constraint(StrictModel):
    type: Literal["int", "float", "text", "choice"]
    min: float = 0
    max: float = 0
    step: int = Field(default=1, ge=1)
    choices: list[str] = Field(default_factory=list)

    def valid(self, value):
        if self.type == "text":
            return isinstance(value, str) and self.min <= len(value) <= self.max and (not self.min or bool(value.strip()))
        if self.type == "choice":
            return isinstance(value, str) and value in self.choices
        if type(value) not in (int, float) or not self.min <= value <= self.max:
            return False
        return math.isfinite(value) if self.type == "float" else type(value) is int and value % self.step == 0


class Profile(StrictModel):
    label: str
    family: Identifier
    architecture: Literal["checkpoint", "split-components", "distilled"]
    prompt_style: Literal["tags", "natural"]
    spec: WorkflowSpec
    components: dict[str, str]
    allowed_params: dict[Identifier, str]
    output: str


class Library(StrictModel):
    profiles: dict[Identifier, Profile]
    param_constraints: dict[Identifier, Constraint]


class Binding(StrictModel):
    profile: Identifier
    display_name: str = Field("", max_length=80, pattern=r"^[^\x00-\x1f]*$")
    memory_mode: Literal["gpu", "balanced", "conserve"] = "gpu"
    prompt_style: Literal["auto", "tags", "natural"] = "auto"
    components: Components
    defaults: dict[Identifier, str | StrictInt | StrictFloat] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_files(self):
        if self.components.additional or set(self.defaults) & {"positive", "negative"}:
            raise ValueError("Unexpected file or prompt in model settings")
        for value in self.files().values():
            if not relative_name(value) or Path(value).suffix.lower() != ".safetensors":
                raise ValueError("Expected relative safetensors filename")
        return self

    def files(self):
        return self.components.model_dump(exclude_none=True, exclude={"additional"})


class ImageLibrary(StrictModel):
    models: dict[Identifier, Binding] = Field(max_length=512)


def validate_links(graph, output, *, runtime=False):
    allowed = NODES
    if runtime:
        allowed = NODES | {"LoraLoader", "LoadImage", "VAEEncode", "VAEDecodeTiled", "ModelComputeDtype",
                           "CLIPVisionLoader", "IPAdapterModelLoader", "IPAdapterAdvanced", "SetLatentNoiseMask"}
    seen = set()
    visiting = set()

    def visit(key):
        if key in seen:
            return
        if key in visiting or key not in graph:
            raise ValueError("Invalid workflow link")
        visiting.add(key)
        node = graph[key]
        if node["class_type"] not in allowed or set(node) != {"class_type", "inputs"}:
            raise ValueError("Unsupported workflow node")
        for item in node["inputs"].values():
            if isinstance(item, list):
                if len(item) != 2 or type(item[1]) is not int or item[1] < 0:
                    raise ValueError("Invalid output port")
                visit(item[0])
        visiting.remove(key)
        seen.add(key)

    visit(output)
    if len(seen) != len(graph) or graph[output]["class_type"] != "PreviewImage":
        raise ValueError("Expected one connected preview graph")


def address(graph, slot):
    key, name = slot.split(".")
    node = graph[key]
    if isinstance(node["inputs"][name], (list, dict)):
        raise ValueError("Cannot replace a workflow link")
    return node, name


def library(root=None):
    return Library.model_validate(read_json((root or bundled_root() / "workflows") / "profiles.json"))


def template(profile, root=None):
    folder = root or bundled_root() / "workflows"
    data = local_path(folder, profile.spec.path).read_bytes()
    if hashlib.sha256(data).hexdigest() != profile.spec.sha256:
        raise ValueError("Workflow SHA-256 mismatch")
    graph = json.loads(data)
    validate_links(graph, profile.output)
    slots = [*profile.components.values(), *profile.allowed_params.values()]
    if len(set(slots)) != len(slots):
        raise ValueError("Duplicate workflow input")
    for key, slot in profile.components.items():
        node, name = address(graph, slot)
        if (node["class_type"], name) != SLOTS[key][1:]:
            raise ValueError("Invalid loader binding")
    loaders = {f"{index}.{name}" for index, n in graph.items()
               for _, loader, name in SLOTS.values() if n["class_type"] == loader}
    if set(profile.components.values()) != loaders:
        raise ValueError("Unbound loader")
    return graph


def build(binding: Binding, params: dict, *, root=None):
    config = library(root)
    profile = config.profiles.get(binding.profile)
    if not profile:
        raise EngineError("Профиль графа не найден.")
    files = binding.files()
    if set(files) != set(profile.components):
        raise EngineError("Состав компонентов не соответствует профилю.")
    graph = template(profile, root)
    for key, slot in profile.components.items():
        node, name = address(graph, slot)
        node["inputs"][name] = files[key]
    values = {**binding.defaults, **params}
    if set(values) - profile.allowed_params.keys():
        raise EngineError("Граф не поддерживает один из параметров.")
    for key, slot in profile.allowed_params.items():
        node, name = address(graph, slot)
        value = values.get(key, node["inputs"][name])
        if not config.param_constraints[key].valid(value):
            raise EngineError(f"Недопустимое значение параметра {key}.")
        node["inputs"][name] = value
    return graph


def verify_components(binding: Binding, catalog):
    """Match the local library and /models lists separately, retaining the API spelling."""
    sizes = {}
    groups = {g["directory"]: g for g in catalog["groups"]}
    for key, filename in binding.files().items():
        directory = MODEL_FOLDERS[SLOTS[key][0]]
        group = groups.get(directory)
        if not group or not group["checked"] or group["incomplete"]:
            raise EngineError(f"Не удалось полностью проверить каталог {directory}.")
        matches = [f for f in group["files"] if f["name"] == relative_path(filename)]
        if len(matches) != 1 or not matches[0]["bytes"] or not matches[0]["visible"]:
            raise EngineError(f"Проверьте файл в {directory} и обновите список ComfyUI.")
        sizes[key] = matches[0]["bytes"]
    return sizes


def check_nodes(graph, info):
    """Validate nodes and input types against /object_info before any inference."""
    for node in graph.values():
        kind = node["class_type"]
        schema = info.get(kind)
        if not schema or schema.get("api_node"):
            raise EngineError(f"Недоступен локальный узел {kind}.")
        inputs = schema["input"]
        required = inputs.get("required", {})
        allowed = {**required, **inputs.get("optional", {})}
        if not required.keys() <= node["inputs"].keys() <= allowed.keys():
            raise EngineError(f"Изменились входы узла {kind}. Проверьте версию ComfyUI.")
        for name, value in node["inputs"].items():
            spec = allowed[name]
            expected = spec[0]
            options = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
            choices = options.get("options") if expected == "COMBO" else expected
            if isinstance(value, list):
                src, port = value
                outputs = info[graph[src]["class_type"]]["output"]
                if port >= len(outputs) or outputs[port] != expected:
                    raise EngineError(f"Несовместимые соединения в узле {kind}.")
            elif isinstance(choices, list):
                if value not in choices:
                    matches = [v for v in choices if isinstance(v, str) and v.replace(chr(92), "/") == value]
                    if len(matches) != 1:
                        raise EngineError(f"ComfyUI не поддерживает выбранное значение {kind}.{name}.")
                    node["inputs"][name] = matches[0]
            elif expected in ("INT", "FLOAT"):
                if not options.get("min", -math.inf) <= value <= options.get("max", math.inf):
                    raise EngineError(f"Параметр {kind}.{name} вне диапазона ComfyUI.")
            elif expected != "STRING" or not isinstance(value, str):
                raise EngineError(f"Неизвестный тип входа {kind}.{name}.")


def settings_path(storage):
    path = storage.folder("data") / "image-models.json"
    if path.resolve() != path or path.is_symlink():
        raise EngineError("Настройки моделей перенаправлены. Проверьте каталог Data.")
    return path


def validate_library(data):
    for model in data.models.values():
        build(model, {"positive": "test"})
    return data


def describe(storage):
    from ..engine_catalog import comfy_catalog

    path = settings_path(storage)
    data = validate_library(ImageLibrary.model_validate(read_json(path))) if path.exists() else ImageLibrary(models={})
    config = library()
    profiles = {}
    for key, profile in config.profiles.items():
        graph = template(profile)
        defaults = {}
        for param, slot in profile.allowed_params.items():
            n, field = address(graph, slot)
            defaults[param] = n["inputs"][field]
        profiles[key] = {"label": profile.label, "style": profile.prompt_style, "defaults": defaults,
                         "slots": {s: MODEL_FOLDERS[SLOTS[s][0]] for s in profile.components}}
    return {"loras": loras.catalog(storage), "profiles": profiles, "constraints": config.param_constraints, "models": data.models,
            "face_files": face.components(storage), "groups": comfy_catalog(storage, False)["groups"]}


def configure_run(graph, body, filename):
    """Only modify known ports on an already authenticated, bound graph."""
    if body.loras:
        loras.apply(graph, body.loras)
    if body.cpu_encoder:
        graph["2"]["inputs"]["device"] = "cpu"
    if body.bf16:
        sampler = graph["7"]["inputs"]
        graph["10"] = {"class_type": "ModelComputeDtype",
                       "inputs": {"model": sampler["model"], "dtype": "bf16"}}
        sampler["model"] = ["10", 0]
    if body.tiled_vae:
        graph["8"]["class_type"] = "VAEDecodeTiled"
        graph["8"]["inputs"].update(tile_size=512, overlap=64, temporal_size=64, temporal_overlap=8)
    if body.reference:
        if not filename:
            raise EngineError("Референс недоступен.")
        graph["10"] = {"class_type": "LoadImage", "inputs": {"image": filename}}
        if body.reference.mode == "face":
            face.apply(graph, body.reference.strength)
        else:
            graph["6"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["10", 0], "vae": ["1", 2]}}
            graph["7"]["inputs"]["denoise"] = (100 - body.reference.strength) / 100
    validate_links(graph, "9", runtime=True)
