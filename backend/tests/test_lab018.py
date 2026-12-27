import asyncio
import json
import time

import pytest

from velvet.ai_lab.assistant import PromptRequest
from velvet.ai_lab.comfy import ImageTest, update_progress
from velvet.ai_lab.guard import ImageGuard, Protection, SafetyStop
from velvet.ai_lab.image_graphs import Binding
from velvet.ai_lab.performance import Benchmark, reason
from velvet.ai_lab.resource import check_capacity
from velvet.engines import EngineError

MODEL = "fixture:local"
BINDING = {"profile": "illustrious", "components": {"checkpoint": "private.safetensors"},
           "display_name": "secret", "memory_mode": "balanced", "prompt_style": "natural"}


def sample(free):
    return {"gpu": {"source": "nvml", "free": free}, "ram_free": 16384}


@pytest.mark.parametrize("free", [825, 945, 1016, 512])
def test_grace_is_continuous_and_image_only(free):
    job = {"metrics": {}}
    guard = ImageGuard(Protection(), job, "Режим экономии")
    with pytest.raises(SafetyStop):
        check_capacity(sample(free))
    guard.observe(sample(free), 0)
    guard.observe(sample(free), 1.99)
    assert job["warning"]["elapsed_ms"] == 1990
    guard.observe(sample(1024), 2)
    assert "warning" not in job
    guard.observe(sample(free), 3)
    with pytest.raises(SafetyStop) as err:
        guard.observe(sample(free), 5)
    assert err.value.reason == "vram_duration" and job["metrics"]["low_ms"] == 2000
    assert "контекст" not in str(err.value)


@pytest.mark.parametrize("data,code", [
    (sample(511), "critical_vram"), ({**sample(1024), "ram_free": 8191}, "ram_limit"),
    ({"gpu": {"source": "smi"}}, "telemetry"),
])
def test_no_grace_for_critical_conditions(data, code):
    with pytest.raises(SafetyStop) as exc:
        ImageGuard(Protection(), {"metrics": {}}, "").observe(data, 0)
    assert reason(exc.value) == code


def test_strict_custom_and_preflight():
    with pytest.raises(SafetyStop) as exc:
        ImageGuard(Protection(mode="strict"), {"metrics": {}}, "").observe(sample(1023), 0)
    assert reason(exc.value) == "vram_strict"
    g = ImageGuard(Protection(mode="custom", reserve=768, seconds=3), {"metrics": {}}, "")
    g.observe(sample(768), 0)
    g.observe(sample(640), 1)
    g.observe(sample(640), 3.9)
    with pytest.raises(SafetyStop):
        g.observe(sample(640), 4)
    with pytest.raises(SafetyStop) as exc:
        check_capacity(sample(1500), 800, reserve=768)
    assert reason(exc.value) == "preflight"
    with pytest.raises(ValueError):
        Protection(reserve=0)


def test_confirmed_nodes_only():
    job = {"started": time.monotonic()}
    graph = {"4": {"class_type": "CLIPTextEncode"}}
    event = {"type": "executing", "data": {"prompt_id": "job", "node": "4", "name": "secret"}}
    update_progress(job, "other", graph, event)
    assert "node" not in job
    update_progress(job, "job", graph, event)
    assert job["node"] == "CLIPTextEncode" and "secret" not in str(job)
    update_progress(job, "job", graph, {"type": "progress", "data": {"prompt_id": "job", "value": 2, "max": 8}})
    assert job["steps"] == [2, 8]


@pytest.mark.parametrize("profile,tags", [("illustrious", True), ("anima", True), ("moss", False),
                                          ("krea2", False), ("krea2_turbo", False)])
def test_helper_profiles(profile, tags):
    args = dict(scene="Сцена", model=MODEL, profile=profile)
    draft = PromptRequest(**args).prepare()
    assert ("visual tags" in draft.system) == tags
    assert len(draft.messages) == 1 and draft.messages[0].content == args["scene"]
    assert "fluent" in PromptRequest(**args, style="natural").prepare().system
    assert "Translate faithfully" in PromptRequest(**args, mode="translate").prepare().system
    if profile == "krea2_turbo":
        with pytest.raises(EngineError):
            PromptRequest(**args, negative=True).prepare()
    job = {"metrics": {}, "text": '{"positive":"A cabin."}'}
    draft.preview(job)
    assert job["draft"]["positive"] == "A cabin." and job["text"] == ""
    with pytest.raises(EngineError):
        draft.preview(job)


@pytest.mark.parametrize("action,count", [("complete", 5), ("cancel", 2), ("error", 3)])
def test_benchmark_sequence_and_private_report(action, count):
    b = Benchmark(model=MODEL, binding=Binding(**BINDING), allow_ram=True)
    job, cancel = {}, asyncio.Event()
    calls = []

    class Lab:
        async def execute(self, step, body, cancel):
            calls.append(isinstance(body, ImageTest))
            step["text"] = "private"
            step["metrics"]["path"] = "private"
            if action == "cancel" and len(calls) == 2:
                cancel.set()
            if action == "error" and len(calls) == 3:
                raise SafetyStop("critical_vram", "private")

        async def sample(self, metrics):
            return sample(3000)

    async def run():
        await b.run(Lab(), job, cancel)

    if action == "error":
        with pytest.raises(SafetyStop):
            asyncio.run(run())
    else:
        asyncio.run(run())
    assert calls == [False, False, True, True, False][:count]
    report = job["report"]
    assert len(report["runs"]) == count and report["parameters"]["seed"] == 42
    assert not any(x in json.dumps(report) for x in ("private", "secret", MODEL, "pine forest"))
    with pytest.raises(EngineError):
        Benchmark(model=MODEL, binding=b.binding).sequence()


@pytest.mark.parametrize("changes", [{"profile": "anima"}, {"profile": "moss"}, {"style": "natural"},
                                     {"mode": "translate"}, {"discussion": {"message": "Помоги"}}])
def test_scene_weights_compatibility(changes):
    fields = {"scene": "Главное — свет", "profile": "illustrious", "weights": True, "model": MODEL}
    with pytest.raises(EngineError):
        PromptRequest(**{**fields, **changes}).prepare()


@pytest.mark.parametrize("phrases", [["extra"], ["fox"], ["blue dress", "dress"], ["red", "red"],
                                     ["blue", "dress", "red", "green"], [""], "blue", [2], ["(dress:2)"]])
def test_scene_invalid_weights(phrases):
    draft = PromptRequest(scene="Обязательно платье", profile="illustrious", model=MODEL, weights=True).prepare()
    job = {"metrics": {}, "text": json.dumps({"positive": "red fox, green fox, blue dress", "emphasis": phrases})}
    with pytest.raises(EngineError):
        draft.preview(job)
    assert not job["text"] and "draft" not in job


def test_scene_no_implicit_weights():
    args = {"profile": "illustrious", "model": MODEL, "appearance": "Обязательно голубые глаза"}
    assert not PromptRequest(**args, scene="Важно голубое платье").prepare().weights
    assert not PromptRequest(**args, scene="Лиса на пляже", weights=True).prepare().weights
    assert not PromptRequest(**args, scene="Не обязательно платье", weights=True).prepare().weights
    draft = PromptRequest(**args, scene="ВАЖНО платье", weights=True).prepare()
    assert draft.weights
    job = {"metrics": {"limited": True}, "text": '{"positive":"dress","emphasis":["dress"]}'}
    with pytest.raises(EngineError):
        draft.preview(job)
    assert not job["text"] and "draft" not in job
