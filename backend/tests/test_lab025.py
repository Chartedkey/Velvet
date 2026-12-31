"""Loopback tests for the 4K desktop headroom cases. No real weights or hardware."""
import asyncio
import json

import pytest

import test_comfy
import test_lab
from test_lab import LAB, MODEL, finish, submit, submit_prompt
from test_lab018 import BINDING
from velvet.ai_lab import comfy, memory, resource
from velvet.ai_lab.guard import ImageGuard, Protection, SafetyStop
from velvet.ai_lab.performance import Benchmark
from velvet.ai_lab.telemetry import MIB
from velvet.engines import EngineError

lab = test_lab.lab
image_lab = test_comfy.lab
URL = LAB + "/benchmark"


def calibrate(lab, **params):
    response = lab.client.post(URL, json={"calibrate": True, **params})
    assert response.is_success, response.text
    return finish(lab, LAB + "/jobs/" + response.json()["id"])


def setup(lab, monkeypatch):
    lab.tags = [{"name": MODEL, "digest": "xyz", "size": 8280963937}]
    lab.gpu.update(uuid="private-uuid", driver="example", free=9920)
    lab.placement = dict(size=8000*MIB, size_vram=8000*MIB)
    original = lab.rm.monitor.snapshot

    def snapshot():
        return {**original(), "gpu": {**lab.gpu, "free": lab.gpu["free"] - (8100 if lab.loaded else 0)}}

    monkeypatch.setattr(lab.rm.monitor, "snapshot", snapshot)
    monkeypatch.setattr(resource, "COMFY_MEMORY_WAIT", 0)


def test_calibrate_then_return_to_assistant(lab, monkeypatch, tmp_path):
    setup(lab, monkeypatch)
    failed = finish(lab, submit_prompt(lab))
    assert failed["metrics"]["shortage_mib"] == 26 and not lab.loaded
    report = calibrate(lab, models=[MODEL])["report"]
    r, = report["runs"]
    assert r["status"] == "completed" and not lab.loaded
    stats = r["metrics"]
    assert stats["before_free"] == stats["after_free"] == 9920
    assert stats["min_free"] == 1820 and stats["profile_mib"] + 1024 == 9818
    raw = (tmp_path / "Data" / "memory-profiles.json").read_text()
    assert list(json.loads(raw).values()) == [8100]
    assert not any(word in raw + json.dumps(report) for word in ("private", MODEL, "Hi", "xyz"))
    result = finish(lab, submit_prompt(lab))
    assert result["status"] == "completed" and result["metrics"]["observed_mib"] == 8100
    assert "num_gpu" not in lab.requests[-1][1]["options"]


@pytest.mark.parametrize("change", ["driver", "digest", "broken", "oom"])
def test_profile_scope(lab, monkeypatch, tmp_path, change):
    setup(lab, monkeypatch)
    calibrate(lab, models=[MODEL])
    path = tmp_path / "Data" / "memory-profiles.json"
    assert path.is_file()
    if change == "driver":
        lab.gpu["driver"] = "other"
    if change == "digest":
        lab.tags[0]["digest"] = "new"
    if change == "broken":
        path.write_text("{", encoding="utf-8")
    if change == "oom":
        lab.error = "oom"
        assert finish(lab, submit(lab))["reason"] == "engine_oom"
        assert json.loads(path.read_text()) == {}
    assert finish(lab, submit(lab))["reason"] == "preflight"
    assert not lab.loaded


def test_no_launch_on_large_deficit(lab, monkeypatch):
    setup(lab, monkeypatch)
    lab.gpu["free"] = 9512
    r, = calibrate(lab, models=[MODEL])["report"]["runs"]
    assert r["reason"] == "preflight" and "profile_mib" not in r["metrics"]
    assert [path for path, _ in lab.requests] == ["/api/show"]


def test_bounded_forecast():
    assert memory.forecast(9000, 100, False) == 8872
    assert memory.forecast(9000, None, False) == 9000
    assert memory.forecast(9000, 9200, False) == 9456
    assert memory.profile_key({"source": "smi"}, "x", 1, 1, "v") is None


def test_choices_and_no_implicit_offload():
    for args in [{}, {"models": [MODEL]*2}, {"bindings": [BINDING]},
                 {"models": [str(i) for i in range(6)], "bindings": [BINDING]}]:
        with pytest.raises(EngineError):
            Benchmark(calibrate=True, **args).sequence()
    a, b = Benchmark(calibrate=True, allow_ram=True, bindings=[
        BINDING, dict(BINDING, memory_mode="gpu")]).sequence()
    assert a.allow_ram and not b.allow_ram and not a.cpu_encoder and not b.cpu_encoder


def test_image_target_and_guard():
    sizes = {"checkpoint": 6656*MIB}
    assert [comfy.allocation_target(n) for n in (7095, 8000, 9600)] == [2560, 2048, 1536]
    assert comfy.budget(sizes, 832, 1216, True)[0] + 1024 == 7150
    assert comfy.budget(sizes, 832, 1216, True, 2560)[0] + 1024 < 7095
    assert comfy.budget(sizes, 832, 1216, False, 2560) == comfy.budget(sizes, 832, 1216, False)
    guard = ImageGuard(Protection(), {"metrics": {}}, "")
    sample = {"gpu": {"source": "nvml", "free": 877}, "ram_free": 48000}
    guard.observe(sample, 0)
    with pytest.raises(SafetyStop, match="2140"):
        guard.observe(sample, 2.14)


def test_image_calibration(image_lab, monkeypatch):
    s = image_lab
    s.free = 7095
    s.manager.comfy_ram = s.manager.comfy_conserve = True
    s.manager.comfy_target = 2560
    binding = dict(test_comfy.payload()["binding"], memory_mode="conserve", defaults={"width": 256, "height": 256})
    monkeypatch.setattr(comfy, "verify_components", lambda *_: {"diffusion_model": 7000*MIB})
    result = calibrate(s, bindings=[binding], allow_ram=True)
    r, = result["report"]["runs"]
    assert r["status"] == "completed" and r["metrics"]["target_mib"] == 2560
    assert r["metrics"]["before_free"] == r["metrics"]["after_free"] == 7095
    assert r["parameters"]["width"] == 256 and r["parameters"]["seed"] == 42
    assert "cpu_encoder" not in r["parameters"] and s.events == ["/prompt", "view", "/free"]


@pytest.mark.parametrize("cancel", [True, False])
def test_wait_for_image(image_lab, monkeypatch, cancel):
    s = image_lab
    values = iter([7095, 7100, 7250, 7300, 7350])
    original = s.rm.monitor.snapshot
    event = asyncio.Event()

    def snapshot():
        s.free = next(values)
        if cancel:
            event.set()
        return original()

    monkeypatch.setattr(s.rm.monitor, "snapshot", snapshot)
    job = {"metrics": {}, "phase": "checking"}
    sample = asyncio.run(s.rm.wait_capacity(job, event, 6126, "", 1024, 6000))
    assert (sample is None if cancel else sample["gpu"]["free"] == 7350)
    assert job["metrics"]["memory_rechecks"] == (1 if cancel else 2)


def test_calibration_learns_image_pressure(image_lab, monkeypatch):
    s = image_lab
    s.manager.comfy_ram = s.manager.comfy_conserve = True
    original = s.rm.monitor.snapshot

    def snapshot():
        sample = original()
        sample["gpu"].update(uuid="fixture", driver="example")
        if s.rm.current and s.rm.current["phase"] == "rendering":
            sample["gpu"]["free"] = 1150
        return sample

    monkeypatch.setattr(s.rm.monitor, "snapshot", snapshot)
    binding = dict(test_comfy.payload()["binding"], memory_mode="conserve", defaults={"width": 256, "height": 256})
    result = calibrate(s, bindings=[binding], allow_ram=True)
    stats = result["report"]["runs"][0]["metrics"]
    assert stats["next_target_mib"] == 2048 and stats["target_mib"] == 1536
    s.manager.comfy_target = 2048
    again = calibrate(s, bindings=[binding], allow_ram=True)
    assert again["report"]["runs"][0]["metrics"]["target_mib"] == 2048


def test_preflight_continues_to_next_model(lab, monkeypatch):
    setup(lab, monkeypatch)
    lab.tags.insert(0, {"name": "large", "digest": "big", "size": 20*1024*MIB})
    results = calibrate(lab, models=["large", MODEL])["report"]["runs"]
    assert [r["status"] for r in results] == ["failed", "completed"]
    assert results[0]["reason"] == "preflight"
    assert lab.streams == 1


def test_cancel_measurement_releases_and_discards(lab, monkeypatch, tmp_path):
    setup(lab, monkeypatch)
    lab.resume.clear()
    response = lab.client.post(URL, json={"calibrate": True, "models": [MODEL]})
    url = LAB + "/jobs/" + response.json()["id"]
    assert lab.ready.wait(5)
    assert lab.client.post(LAB + "/text", json=test_lab.PAYLOAD).status_code == 409
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    assert finish(lab, url)["status"] == "cancelled" and not lab.loaded
    assert not (tmp_path / "Data" / "memory-profiles.json").exists()
