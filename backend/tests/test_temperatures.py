import mmap
import os
import struct
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest

from velvet.ai_lab import telemetry, temperatures
from velvet.ai_lab.telemetry import nv

GPU = "NVIDIA GeForce RTX 4070 Ti"


def fixture():
    # Extended SM2 record sizes and separate integrated/discrete devices.
    raw = bytearray(48 + 3 * 392 + 5 * 460)
    struct.pack_into("<4sIIq6I", raw, 0, b"HWiS", 2, 1, int(time.time()), 48, 392, 3, 1224, 460, 5)
    for i, device in enumerate(["CPU [#0]: Intel Core: DTS", "iGPU [#0]: Intel", f"dGPU [#1]: {GPU}: Board"]):
        struct.pack_into("<128s", raw, 48 + i * 392 + 8, device.encode())
    for i, (device, label, value, unit) in enumerate([
        (0, b"CPU Package", 129.2, b"\xb0F"),
        (2, b"GPU Hot Spot Temperature", 78.1, b"\xb0C"),
        (2, b"GPU Memory Junction Temperature", 72, b"\xb0C"),
        (1, b"GPU Hot Spot Temperature", 95, b"\xb0C"),
        (2, b"GPU Memory Temperature", float("nan"), b"\xb0C"),
    ]):
        pos = 1224 + i * 460
        struct.pack_into("<II", raw, pos, 1, device)
        struct.pack_into("<128s", raw, pos + 12, label)
        struct.pack_into("<16sd", raw, pos + 268, unit, value)
    return bytes(raw)


def test_current_values_original_labels_and_matching_adapter():
    data = fixture()
    assert temperatures._parse(data, GPU) == {"cpu": 54, "hotspot": 78, "vram": 72}
    assert temperatures._parse(data, GPU + " SUPER") == {"cpu": 54}
    assert temperatures._parse(data, None) == {"cpu": 54}


def test_stale_or_invalid_mapping_is_ignored(monkeypatch):
    data = fixture()
    monkeypatch.setattr(temperatures, "os", SimpleNamespace(name="nt"))
    for sample in (None, b"", data[:12], data[:-1], b"DEAD" + data[4:], data[:12] + bytes(8) + data[20:],
                   data[:40] + b"\xff" * 4 + data[44:]):
        monkeypatch.setattr(temperatures, "_copy_mapping", lambda _: sample)
        assert temperatures.shared_temperatures(GPU) == {}


@pytest.mark.skipif(os.name != "nt", reason="Windows named shared memory")
def test_read_existing_windows_section_without_creating_one(monkeypatch):
    name = "Local\\Velvet-" + uuid4().hex
    monkeypatch.setattr(temperatures, "_MAPPING", name)
    data = fixture()
    assert temperatures._copy_mapping(name) is None
    with mmap.mmap(-1, len(data), tagname=name) as buf:
        buf[:] = data
        assert temperatures.shared_temperatures(GPU) == {"cpu": 54, "hotspot": 78, "vram": 72}
    assert temperatures._copy_mapping(name) is None


def test_ui_reads_extra_sensors_without_changing_protection_samples(tmp_path, monkeypatch):
    m = telemetry.Monitor(tmp_path)
    sample = {"gpu": {"name": GPU, "source": "nvml", "free": 1000}}
    monkeypatch.setattr(m, "snapshot", lambda: sample)
    m.started = True
    monkeypatch.setattr(telemetry, "shared_temperatures", lambda _: {"cpu": 54, "vram": 76})
    monkeypatch.setattr(nv, "nvmlDeviceGetHandleByIndex", lambda _: 0)
    field = SimpleNamespace(nvmlReturn=0, valueType=nv.NVML_VALUE_TYPE_UNSIGNED_INT,
                            value=SimpleNamespace(uiVal=72))

    def readings(handle, fields):
        assert fields == [nv.NVML_FI_DEV_MEMORY_TEMP]
        return [field]

    monkeypatch.setattr(nv, "nvmlDeviceGetFieldValues", readings)
    assert m.display()["temperatures"] == {"cpu": 54, "vram": 72, "vram_source": "NVML"}
    assert "temperatures" not in sample
    field.nvmlReturn = nv.NVML_ERROR_NOT_SUPPORTED
    assert m.display()["temperatures"] == {"cpu": 54, "vram": 76, "vram_source": "HWiNFO"}
    field.nvmlReturn = 0
    field.value.uiVal = 0
    assert m.display()["temperatures"]["vram"] == 76

    def missing(*_):
        raise nv.NVMLError(nv.NVML_ERROR_NOT_SUPPORTED)

    monkeypatch.setattr(nv, "nvmlDeviceGetFieldValues", missing)
    monkeypatch.setattr(telemetry, "shared_temperatures", lambda _: {})
    assert m.display() == {**sample, "temperatures": {}}
