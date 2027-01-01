"""A fixed sequence of lab jobs. Only anonymous technical measurements leave this module."""
import time
from uuid import uuid4

from pydantic import Field, StrictBool

from ..engines import EngineError
from ..version import app_version
from .comfy import ImageTest
from .config import StrictModel
from .guard import SafetyStop
from .image_graphs import Binding, address, build, library
from .ollama import MemoryLimit, Options, TextRequest, Turn

METRICS = {
    "before_free", "next_target_mib", "observed_mib", "profile_mib", "target_mib", "memory_rechecks", "shortage_mib",
    "gpu_layers", "gpu_mib", "model_mib", "ram_mib",
    "scene_ms", "detect_ms", "detail_ms", "peak_scene_vram", "peak_detail_vram",
    "critical_first", "peak_face", "peak_encode", "peak_sample", "peak_decode",
    "queue_ms", "load_ms", "ttft_ms", "tokens_s", "tokens", "prompt_tokens", "estimated_mib",
    "peak_vram", "peak_ram", "min_free", "low_ms", "warm", "vram_total", "ram_total",
    "engine_ms", "graph_ms", "release_ms", "switch_ms", "total_ms", "after_free",
}


def reason(error):
    if isinstance(error, SafetyStop):
        return error.reason
    if isinstance(error, MemoryLimit):
        return "engine_oom"
    return "failed"


def measurement(job):
    # No prompt, response, model name, paths, request IDs, upstream errors or raw GPU details.
    metrics = {k: v for k, v in job["metrics"].items() if k in METRICS and type(v) in (int, float, bool)}
    return {"kind": job["kind"], "status": job["status"], "metrics": metrics,
            **{key: job[key] for key in ("trace", "steps", "node", "stages", "interval_ms", "reason",
                                         "protection", "memory_mode", "release_blocked") if key in job}}


def image_report(image):
    graph = build(image.binding, image.params)
    profile = library().profiles[image.binding.profile]
    parameters = {}
    for key in ("width", "height", "seed", "steps", "cfg", "sampler", "scheduler", "clip_skip"):
        if key in profile.allowed_params:
            node, field = address(graph, profile.allowed_params[key])
            parameters[key] = node["inputs"][field]
    for flag in ("tiled_vae", "cpu_encoder", "bf16"):
        if getattr(image, flag):
            parameters[flag] = 1
    if image.loras:
        parameters["lora_count"] = len(image.loras)
    if image.reference:
        parameters["reference_strength"] = image.reference.strength
        parameters["reference_mode"] = image.reference.mode
    if image.detail:
        parameters.update(detail_adapter=image.detail.adapter,
                          detail_strength=image.detail.strength, detail_denoise=image.detail.denoise,
                          detail_resolution=image.detail.resolution, source="file" if image.detail.scene else "generated")
        if image.detail.scene:
            parameters.pop("reference_strength")
    return {"version": app_version(), "profile": image.binding.profile, "parameters": parameters, "runs": []}


class Benchmark(StrictModel):
    model: str | None = Field(None, min_length=1, max_length=256)
    binding: Binding | None = None
    allow_ram: StrictBool = False
    calibrate: StrictBool = False
    models: list[str] = Field(default_factory=list, max_length=6)
    bindings: list[Binding] = Field(default_factory=list, max_length=6)

    def sequence(self):
        def text(name):
            return TextRequest(model=name,
                               messages=[Turn(role="user", content="Опиши зимний лес в трёх предложениях.")],
                               options=Options(temperature=0.2, seed=42, num_predict=192))

        def image(binding):
            if binding.memory_mode != "gpu" and not self.allow_ram:
                raise EngineError("Подтвердите использование RAM для серии.")
            # Ignore any scene text in defaults, including the negative prompt.
            params = {"positive": "A red cabin in a snowy pine forest at sunrise.", "seed": 42}
            if "negative" in library().profiles[binding.profile].allowed_params:
                params["negative"] = ""
            body = ImageTest(binding=binding, allow_ram=binding.memory_mode != "gpu", params=params)
            build(body.binding, body.params)
            return body

        if self.calibrate:
            if (self.model or self.binding or not 1 <= len(self.models) + len(self.bindings) <= 6
                    or len(set(self.models)) != len(self.models)
                    or any(b in self.bindings[:i] for i, b in enumerate(self.bindings))):
                raise EngineError("Выберите от одной до шести разных моделей.")
            return [text(m) for m in self.models] + [image(b) for b in self.bindings]
        if not self.model or not self.binding or self.models or self.bindings:
            raise EngineError("Выберите текстовую модель и модель изображения.")
        t, i = text(self.model), image(self.binding)
        return t, t, i, i, t

    async def run(self, resources, job, cancel):
        sequence = self.sequence()
        if self.calibrate:
            report = {"version": app_version(), "profile": "memory", "parameters": {"num_ctx": 4096}, "runs": []}
        else:
            report = image_report(sequence[2])
            report["num_ctx"] = sequence[0].options.num_ctx
        job["report"] = report
        job.update(started=time.monotonic(), status="running", phase="benchmark")
        for index, body in enumerate(sequence, 1):
            if cancel.is_set():
                break
            kind = "image" if isinstance(body, ImageTest) else "text"
            step = {"benchmark": True, "calibrate": self.calibrate, "id": uuid4().hex, "kind": kind, "phase": "starting", "text": "",
                    "created": time.monotonic(), "metrics": {}, "status": "running"}
            job.update(index=index, current=step)
            try:
                await resources.execute(step, body, cancel)
                if cancel.is_set():
                    step["status"] = "cancelled"
                    break
                after = await resources.sample(step["metrics"])
                if after["gpu"]["source"] == "nvml":
                    step["metrics"]["after_free"] = after["gpu"]["free"]
                step["status"] = "completed"
            except Exception as error:
                step["status"] = "failed"
                step.setdefault("reason", reason(error))
                if not (self.calibrate and isinstance(error, SafetyStop)
                        and error.reason == "preflight" and resources.state == "idle"):
                    raise
            finally:
                step["metrics"]["total_ms"] = round((time.monotonic() - step["created"]) * 1000)
                reading = measurement(step)
                if self.calibrate and kind == "image":
                    details = image_report(body)
                    reading.update(profile=details["profile"], parameters=details["parameters"])
                report["runs"].append(reading)
                job.pop("current", None)
