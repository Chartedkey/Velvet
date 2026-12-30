"""Partial offload with a loopback Ollama and synthetic memory readings."""
import json

import pytest

import test_lab
from test_lab import LAB, MODEL, finish, run_helper, submit
from test_lab021 import VISION, begin, chats, setup_series
from test_lab022 import SAME
from velvet.ai_lab import resource
from velvet.ai_lab.telemetry import MIB
from velvet.engine_runtime import EngineManager

lab = test_lab.lab
comfy_process = test_lab.comfy_process
PREFS = "/api/v1/engines/preferences"


def configure(lab):
    assert lab.client.post(PREFS, json={"ollama_ram": True}).is_success
    lab.tags = [{"name": MODEL, "digest": "xyz", "size": 8280963937}]
    lab.show = dict(VISION, model_info={"general.architecture": "example", "example.block_count": 40,
                                       "clip.vision.block_count": 24})
    lab.placement = dict(size=8000*MIB, size_vram=6200*MIB)


def test_explicit_setting(lab):
    assert lab.client.get(LAB).json()["preferences"]["ollama_ram"] is False
    assert lab.client.post(PREFS, json={"ollama_ram": 1}).status_code == 422
    configure(lab)
    assert EngineManager(lab.manager.storage).preferences.ollama_ram
    assert lab.client.get(LAB).json()["preferences"]["ollama_ram"]


def test_return_to_assistant(lab, comfy_process):
    configure(lab)
    lab.gpu["free"] = 9512
    lab.reply = json.dumps({"reply": "Готово", "scene": "Мягкий свет"})
    result = finish(lab, run_helper(lab, {"discussion": {"message": "Измени свет"}}))
    assert result["status"] == "completed" and comfy_process.is_set()
    m = result["metrics"]
    assert m["gpu_mib"] == 6200 and m["ram_mib"] == 1800
    assert m["estimated_mib"] + 1024 <= 9512
    assert 0 < m["gpu_layers"] < 40
    assert [b["options"]["num_gpu"] for path, b in lab.requests if "options" in b] == [m["gpu_layers"]]*2
    assert "Измени свет" in chats(lab)[0]["messages"][-1]["content"]


def test_warm_photo_steps(lab):
    setup_series(lab)
    configure(lab)
    lab.gpu["free"] = 9740
    result = finish(lab, begin(lab, routes=[SAME]))
    assert result["status"] == "completed" and not lab.loaded
    steps = result["answers"][0]["steps"]
    assert [m["warm"] for m in steps] == [False, True, True]
    assert steps[0]["estimated_mib"] + 1024 <= 9740
    assert [x["options"]["num_gpu"] for x in chats(lab)] == [steps[0]["gpu_layers"]]*3
    assert all(m["ram_mib"] == 1800 for m in steps)


def test_strict_after_hybrid(lab):
    configure(lab)
    assert finish(lab, submit(lab))["status"] == "completed"
    assert lab.client.post(PREFS, json={"ollama_ram": False}).is_success
    result = finish(lab, submit(lab))
    assert result["reason"] == "placement" and not lab.loaded
    loads = [b for path, b in lab.requests if path == "/api/generate"]
    assert [b["keep_alive"] for b in loads] == [120, 0, 120, 0]
    assert "num_gpu" not in loads[2]["options"] and len(chats(lab)) == 1


@pytest.mark.parametrize("gpu", [0, None, 8001*MIB])
def test_no_cpu_only_or_unknown_placement(lab, gpu):
    configure(lab)
    lab.placement["size_vram"] = gpu
    assert finish(lab, submit(lab))["reason"] == "placement"
    assert not chats(lab) and not lab.loaded


@pytest.mark.parametrize("issue", ["ram", "vram", "metadata"])
def test_split_limits_before_load(lab, issue):
    configure(lab)
    if issue == "ram":
        lab.ram = 12000
    elif issue == "vram":
        lab.gpu["free"] = 2000
    else:
        lab.show = VISION
    result = finish(lab, submit(lab))
    assert result["status"] == "failed"
    assert {"ram": "RAM", "vram": "VRAM", "metadata": "слоёв"}[issue] in result["error"]
    assert [p for p, _ in lab.requests] == ["/api/show"]


def test_cancel_hybrid(lab):
    configure(lab)
    lab.resume.clear()
    url = submit(lab)
    assert lab.ready.wait(4)
    assert lab.client.post(PREFS, json={"ollama_ram": False}).status_code == 409
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    assert finish(lab, url)["status"] == "cancelled" and not lab.loaded


def test_adjust_for_free_memory():
    def planned(free):
        return resource.plan_split({"gpu": {"source": "nvml", "free": free}, "ram_free": 26000}, 7898, 1024, 40)
    assert 0 < planned(5800)[0] < planned(9512)[0] <= 32


def test_reserve_during_load(lab, monkeypatch):
    configure(lab)
    snapshot = lab.rm.monitor.snapshot

    def readings():
        data = snapshot()
        if lab.loaded:
            data["gpu"] = dict(lab.gpu, free=980)
        return data

    monkeypatch.setattr(lab.rm.monitor, "snapshot", readings)
    result = finish(lab, submit(lab))
    assert result["reason"] == "vram_strict" and not lab.loaded and not chats(lab)


def test_same_split_on_continuation(lab):
    configure(lab)
    lab.replies = [("Первый", "length"), (" второй", "stop")]
    result = finish(lab, submit(lab, dict(test_lab.PAYLOAD, auto_continue=True)))
    assert result["status"] == "completed"
    assert [b["options"]["num_gpu"] for b in chats(lab)] == [result["metrics"]["gpu_layers"]]*2
