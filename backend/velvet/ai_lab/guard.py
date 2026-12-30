"""Image safety policy and bounded, content-free samples for the local test panel."""
import time
from typing import Literal

from .config import StrictModel
from .ollama import MemoryLimit
from .telemetry import RAM_RESERVE, VRAM_RESERVE

CRITICAL = 512
MAX_POINTS = 600


class Protection(StrictModel):
    mode: Literal["adaptive", "strict", "custom"] = "adaptive"
    reserve: Literal[768, 1024, 1536] = VRAM_RESERVE
    seconds: Literal[1, 2, 3] = 2

    @property
    def limit(self):
        return self.reserve if self.mode == "custom" else VRAM_RESERVE

    @property
    def grace(self):
        return self.seconds if self.mode == "custom" else 2 if self.mode == "adaptive" else 0


class SafetyStop(MemoryLimit):
    def __init__(self, reason, message, *, free_mib=None):
        self.free_mib = free_mib
        super().__init__(message)
        self.reason = reason


def validate_sample(sample):
    gpu = sample["gpu"]
    if gpu["source"] != "nvml" or type(gpu.get("free")) is not int:
        raise SafetyStop("telemetry", "Нет данных NVML. Проверьте драйвер NVIDIA и повторите проверку.")
    if sample["ram_free"] < RAM_RESERVE:
        raise SafetyStop("ram_limit", "Свободно менее 8 ГиБ RAM. Закройте лишние приложения.")


class ImageGuard:
    def __init__(self, policy, job, hint):
        self.policy, self.job, self.hint = policy, job, hint
        self.since = None
        job["protection"] = {"mode": policy.mode, "reserve": policy.limit, "seconds": policy.grace,
                             "critical": CRITICAL}

    def observe(self, sample, now):
        validate_sample(sample)
        free = sample["gpu"]["free"]
        metrics = self.job["metrics"]
        if free >= self.policy.limit:
            self.since = None
            self.job.pop("warning", None)
            return
        first = self.since is None
        if first:
            self.since = now
        duration = now - self.since
        ms = round(duration * 1000)
        metrics["low_ms"] = max(metrics.get("low_ms", 0), ms)
        self.job["warning"] = {"free": free, "elapsed_ms": ms}
        if free < CRITICAL:
            metrics["critical_first"] = first
            reason, detail = "critical_vram", f"Критический предел {CRITICAL} МиБ."
        elif duration >= self.policy.grace:
            reason = "vram_duration" if self.policy.grace else "vram_strict"
            detail = f"Ниже резерва {self.policy.limit} МиБ в течение {ms} мс."
        else:
            return
        raise SafetyStop(reason, f"Защита Velvet остановила генерацию. Свободно {free} МиБ VRAM. {detail} {self.hint}")


def trace(job, sample):
    """Retain the complete time range even on long runs. Peaks are tracked before thinning."""
    gpu = sample["gpu"]
    valid = gpu["source"] == "nvml" and type(gpu.get("free")) is int
    metrics = job["metrics"]
    if valid:
        metrics["min_free"] = min(metrics.get("min_free", gpu["free"]), gpu["free"])
        metrics["vram_total"] = gpu["total"]
        if job["phase"] == "rendering":
            if "pass_name" in job:
                key = "peak_" + job["pass_name"] + "_vram"
                metrics[key] = max(metrics.get(key, 0), gpu["total"] - gpu["free"])
            stage = {"KSampler": "sample", "VAEDecode": "decode", "VAEDecodeTiled": "decode",
                     "CLIPTextEncode": "encode", "IPAdapterAdvanced": "face", "CLIPVisionLoader": "face",
                     "IPAdapterModelLoader": "face"}.get(job.get("node"))
            if stage:
                key = "peak_" + stage
                metrics[key] = max(metrics.get(key, 0), gpu["total"] - gpu["free"])
    metrics["ram_total"] = sample["ram_total"]
    stage = job.get("node") if job["phase"] == "rendering" else job["phase"]
    stage = stage or "rendering"
    ms = round((time.monotonic() - job["started"]) * 1000)
    points = job.setdefault("trace", [])
    interval = job.get("interval_ms", 200)
    if points and ms - points[-1][0] < interval and points[-1][-1] == stage and valid:
        return
    if len(points) >= MAX_POINTS:
        points[:] = points[::2]
        job["interval_ms"] = interval * 2
    points.append([ms, gpu["total"] - gpu["free"] if valid else None,
                   sample["ram_total"] - sample["ram_free"], gpu.get("load") if valid else None,
                   gpu.get("temperature") if valid else None, stage])
