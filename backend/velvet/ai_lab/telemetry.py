"""One NVML session per desktop backend. Keep the demo usable without NVIDIA."""
import shutil
import time
from threading import Lock

import psutil
import pynvml as nv

from ..providers import gpu_status
from .temperatures import degrees, shared_temperatures

MIB = 1024 ** 2
VRAM_RESERVE = 1024
RAM_RESERVE = 8192


def optional(call, *args):
    try:
        return call(*args)
    except (nv.NVMLError, OSError, ValueError):
        return None


def memory_temperature(handle):
    fields = optional(nv.nvmlDeviceGetFieldValues, handle, [nv.NVML_FI_DEV_MEMORY_TEMP])
    if not fields or fields[0].nvmlReturn != nv.NVML_SUCCESS:
        return None
    field = fields[0]
    types = {
        nv.NVML_VALUE_TYPE_UNSIGNED_INT: "uiVal",
        nv.NVML_VALUE_TYPE_SIGNED_INT: "siVal",
        nv.NVML_VALUE_TYPE_UNSIGNED_LONG: "ulVal",
        nv.NVML_VALUE_TYPE_UNSIGNED_LONG_LONG: "ullVal",
        nv.NVML_VALUE_TYPE_SIGNED_LONG_LONG: "sllVal",
        nv.NVML_VALUE_TYPE_DOUBLE: "dVal",
        nv.NVML_VALUE_TYPE_UNSIGNED_SHORT: "usVal",
    }
    attr = types.get(field.valueType)
    return degrees(getattr(field.value, attr)) if attr else None


class Monitor:
    def __init__(self, root):
        self.root = root
        self.lock = Lock()
        self.started = False
        self.fallback = None
        self.retry_after = 0

    def close(self):
        with self.lock:
            if self.started:
                optional(nv.nvmlShutdown)
                self.started = False

    def gpu(self):
        if not self.started:
            nv.nvmlInit()
            self.started = True
        handle = nv.nvmlDeviceGetHandleByIndex(0)
        mem = nv.nvmlDeviceGetMemoryInfo(handle)
        load = optional(nv.nvmlDeviceGetUtilizationRates, handle)
        cuda = optional(nv.nvmlSystemGetCudaDriverVersion)
        return {
            "source": "nvml", "name": nv.nvmlDeviceGetName(handle),
            "uuid": nv.nvmlDeviceGetUUID(handle), "driver": nv.nvmlSystemGetDriverVersion(),
            "cuda_driver": f"{cuda // 1000}.{(cuda % 1000) // 10}" if cuda else None,
            "free": mem.free // MIB, "total": mem.total // MIB,
            "load": load.gpu if load else None,
            "temperature": optional(nv.nvmlDeviceGetTemperature, handle, nv.NVML_TEMPERATURE_GPU),
        }

    def display(self):
        # Only the UI polls extra sensors. Memory protection uses snapshot().
        data = self.snapshot()
        gpu = data["gpu"]
        temps = shared_temperatures(gpu.get("name"))
        if gpu["source"] == "nvml":
            with self.lock:
                handle = optional(nv.nvmlDeviceGetHandleByIndex, 0) if self.started else None
                vram = memory_temperature(handle) if handle is not None else None
            if vram is not None:
                temps.update(vram=vram, vram_source="NVML")
        if "vram" in temps:
            temps.setdefault("vram_source", "HWiNFO")
        return {**data, "temperatures": temps}

    def snapshot(self):
        with self.lock:
            try:
                gpu = self.gpu()
            except (nv.NVMLError, OSError, ValueError):
                if time.monotonic() >= self.retry_after:
                    self.retry_after = time.monotonic() + 15
                    fallback = gpu_status()
                    self.fallback = {**fallback, "source": "smi" if fallback.get("available") else "unavailable"}
                gpu = self.fallback
            mem = psutil.virtual_memory()
            disk = optional(shutil.disk_usage, self.root)
            cpu = psutil.cpu_percent()
            return {"gpu": gpu, "ram_total": mem.total // MIB, "ram_free": mem.available // MIB,
                    "cpu": cpu, "disk_free": disk.free // MIB if disk else None}
