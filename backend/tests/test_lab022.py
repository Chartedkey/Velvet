"""Regression cases for empty responses and GPU preflight in local photo sessions."""
import base64
import io
import json

import pytest
from PIL import Image

import test_lab
from test_lab021 import DIRECT, FULL, MODEL, OTHER, PAIR, URL, begin, body, chats, finish, setup_series
from velvet.ai_lab import resource

lab = test_lab.lab
SAME = dict(DIRECT, interpret=MODEL, reply=MODEL)


def run(lab, **params):
    return finish(lab, begin(lab, **params))


def test_stage_options_and_context_reload(lab):
    setup_series(lab)
    settings = {"vision": {"thinking": "auto", "num_ctx": 2048}, "interpret": {"num_predict": 128},
                "reply": {"thinking": "on", "num_predict": 1024}}
    result = run(lab, routes=[dict(SAME, settings=settings)])
    assert result["status"] == "completed" and not lab.loaded
    a, b, c = chats(lab)
    assert "think" not in a and b["think"] is False and c["think"] is True
    assert [r["options"]["num_predict"] for r in (a, b, c)] == [600, 128, 1024]
    assert [r["options"]["num_ctx"] for r in (a, b, c)] == [2048, 4096, 4096]
    assert [m["warm"] for m in result["answers"][0]["steps"]] == [False, False, True]
    assert "images" not in str([b, c])


@pytest.mark.parametrize("settings", [{"num_ctx": 2047}, {"num_ctx": 16385}, {"num_predict": 4097},
                                      {"num_predict": 2048, "num_ctx": 2048}, {"thinking": True}])
def test_bad_options(lab, settings):
    assert lab.client.post(URL, json=body(routes=[dict(DIRECT, settings={"direct": settings})])).status_code == 422
    assert not lab.requests


def test_unsupported_thinking(lab):
    lab.show = {"capabilities": ["vision", "completion"]}
    result = run(lab, routes=[dict(DIRECT, settings={"direct": {"thinking": "on"}})])
    assert "размышления" in result["error"] and not chats(lab)
    assert result["stage"] == "direct" and result["model"] == MODEL


@pytest.mark.parametrize("stage", ["vision", "interpret", "reply"])
@pytest.mark.parametrize("reason,expected", [("length", "Лимит"), ("stop", "без видимого"), ("other", "причину")])
def test_empty_at_any_stage(lab, stage, reason, expected):
    setup_series(lab)
    offset = ["vision", "interpret", "reply"].index(stage)
    lab.replies[offset] = ("", reason)
    failed = run(lab, routes=[FULL])
    assert expected in failed["error"] and failed["stage"] == stage
    assert failed["model"] == (OTHER if stage == "reply" else MODEL)
    assert len(failed["progress"]) == offset and not lab.loaded
    lab.replies = [("Ответ", "stop")]*3
    retried = run(lab, routes=[dict(FULL, settings={stage: {"num_predict": 850}})], retry=failed["retry"])
    assert retried["status"] == "completed" and not lab.loaded
    assert len(chats(lab)) == 4 and chats(lab)[offset+1]["options"]["num_predict"] == 850
    assert sum(bool(m.get("reused")) for m in retried["answers"][0]["steps"]) == offset
    assert lab.client.post(URL, json=body(routes=[FULL], retry=failed["retry"])).status_code == 409


def test_review_resume_private_and_bound(lab):
    setup_series(lab)
    lab.replies = [("Описание", "stop"), ("private-broken-json", "stop")]
    failed = run(lab, routes=[PAIR], mode="review")
    assert "private-broken-json" not in str(failed)
    assert failed["progress"][0]["text"] == "Описание"
    key = failed["retry"]
    picture = io.BytesIO()
    Image.new("RGB", (50, 50), "red").save(picture, "PNG")
    for patch in ({"message": "Другой запрос"}, {"data": base64.b64encode(picture.getvalue()).decode()},
                  {"routes": [FULL]}, {"routes": [dict(PAIR, settings={"vision": {"num_predict": 800}})]}):
        payload = body(mode="review", routes=[PAIR], retry=key) | patch
        assert lab.client.post(URL, json=payload).status_code == 409
    lab.replies = [(json.dumps({"reply": "Готово", "positive": "sunny"}), "stop")]
    result = run(lab, mode="review", routes=[dict(PAIR, reply=MODEL)], retry=key)
    assert result["answers"][0]["text"] == "Готово"
    assert len(chats(lab)) == 3 and "images" not in str(chats(lab)[-1])
    assert chats(lab)[-1]["options"]["num_predict"] == 1536


def test_blind_shared_resume(lab):
    setup_series(lab)
    routes = [PAIR, dict(PAIR, reply=MODEL)]
    lab.replies = [("Кадр", "stop"), ("Один", "stop"), ("", "length"), ("Два", "stop")]
    cfg = dict(mode="compare", shared=True, blind=True, routes=routes)
    failed = run(lab, **cfg)
    assert failed["index"] == 2 and len(failed["progress"]) == 2
    result = run(lab, **cfg, retry=failed["retry"])
    assert result["answers"][1]["route"] == failed["route"]
    assert [a["text"] for a in result["answers"]] == ["Один", "Два"]
    assert result["shared_metrics"]["reused"]
    assert len(chats(lab)) == 4
    cfg["routes"][0] = dict(PAIR, settings={"vision": {"num_ctx": 2048}})
    assert lab.client.post(URL, json=body(**cfg)).status_code == 422


def test_forget_failed_job(lab):
    setup_series(lab)
    lab.replies[1] = ("", "stop")
    url = begin(lab, routes=[PAIR])
    retry = finish(lab, url)["retry"]
    assert lab.client.delete(url).is_success
    assert lab.client.post(URL, json=body(routes=[PAIR], retry=retry)).status_code == 409


def test_wait_for_memory_after_switch(lab, monkeypatch):
    setup_series(lab)
    lab.tags[1]["size"] = 8280963937
    original = lab.rm.stable

    async def stable(needed=0, metrics=None, hint=None, **kw):
        if needed > 8000 and not metrics.get("memory_rechecks"):
            lab.gpu["free"] = 9300
        else:
            lab.gpu["free"] = 11000
        return await original(needed, metrics, hint, **kw)

    monkeypatch.setattr(lab.rm, "stable", stable)
    result = run(lab, routes=[PAIR])
    assert result["answers"][0]["steps"][1]["memory_rechecks"] == 1
    assert len(chats(lab)) == 2


def test_guard_keeps_reserve(lab, monkeypatch):
    setup_series(lab)
    monkeypatch.setattr(resource, "COMFY_MEMORY_WAIT", 0.06)
    lab.tags[0]["size"] = 8280963937
    lab.gpu["free"] = 9740
    failed = run(lab, routes=[SAME])
    assert "10458" in failed["error"] and failed["reason"] == "preflight"
    assert not any(path in ("/api/generate", "/api/chat") for path, _ in lab.requests)


comfy_process = test_lab.comfy_process


def test_return_to_prompt_after_image(lab, comfy_process, monkeypatch):
    lab.tags = [{"name": MODEL, "digest": "xyz", "size": 8280963937}]
    lab.gpu["free"] = 9512
    monkeypatch.setattr(resource, "COMFY_MEMORY_WAIT", 0.25)
    fields = {"discussion": {"message": "Измени свет"}}
    failed = finish(lab, test_lab.run_helper(lab, fields))
    assert comfy_process.is_set() and failed["comfy_stopped"]
    assert failed["max_model_mib"] == 7464 and "434 МиБ" in failed["error"]
    assert "9946" in failed["error"] and not chats(lab)
    assert failed["metrics"]["memory_rechecks"] > 0
    lab.tags[0]["size"] = 7558902869
    lab.reply = json.dumps({"reply": "Готово", "scene": "Мягкий свет"})
    assert finish(lab, test_lab.run_helper(lab, fields))["status"] == "completed"
    assert "Измени свет" in chats(lab)[0]["messages"][-1]["content"]


def test_abort_preflight_without_preload(lab, monkeypatch):
    setup_series(lab)
    lab.gpu["free"] = 2500
    marker = test_lab.Event()
    original = lab.rm.stable

    async def signal(*args, **kwargs):
        marker.set()
        await original(*args, **kwargs)

    monkeypatch.setattr(lab.rm, "stable", signal)
    url = begin(lab)
    assert marker.wait(4)
    lab.client.post(url+"/cancel")
    assert finish(lab, url)["status"] == "cancelled"
    assert not chats(lab) and not lab.loaded


def test_settings_persist_without_intermediate_data(lab):
    url = test_lab.LAB + "/photo-presets"
    settings = {"reply": {"num_ctx": 6144, "num_predict": 900, "thinking": "auto"}}
    saved = {"title": "Проверка", "routes": [dict(FULL, settings=settings)]}
    assert lab.client.put(url, json=saved).is_success
    assert lab.client.get(url).json()["items"][0]["routes"][0]["settings"] == settings
    assert lab.client.put(url, json={**saved, "retry": "b"*32}).status_code == 422
    assert lab.client.put(url, json={**saved, "progress": []}).status_code == 422
