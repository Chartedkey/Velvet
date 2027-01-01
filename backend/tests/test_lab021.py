"""Synthetic full-frame inputs, including a loopback Ollama with no GPU."""
import base64
import io
import json

import pytest
from PIL import Image

import test_lab
from test_lab import LAB, MODEL, PAYLOAD, finish, photo
from velvet.ai_lab import reactions

lab = test_lab.lab
URL = LAB + "/reactions"
PRESETS = LAB + "/photo-presets"
OTHER = "text:12b"
DIRECT = {"vision": MODEL}
PAIR = {**DIRECT, "reply": OTHER}
FULL = dict(PAIR, interpret=MODEL)
VISION = {"capabilities": ["vision", "completion", "thinking"]}


def body(**patch):
    return {"data": photo()["data"], "consent": True, "mode": "reaction", "routes": [DIRECT], **patch}


def begin(lab, **patch):
    res = lab.client.post(URL, json=body(**patch))
    assert res.is_success, res.text
    return LAB + "/jobs/" + res.json()["id"]


def chats(lab):
    return [b for path, b in lab.requests if path == "/api/chat"]


def test_reaction_direct_private(lab, tmp_path):
    lab.show = VISION
    lab.reply = "Кажется, тренировка удалась!"
    previous = [{"message": "Привет", "reply": "Добрый вечер"}]
    url = begin(lab, context={"role": "Тренер"}, message="Ужин", previous=previous)
    job = finish(lab, url)
    assert job["status"] == "completed" and not lab.loaded
    answer, = job["answers"]
    assert answer["text"] == lab.reply and answer["steps"][0]["stage"] == "direct"
    chat, = chats(lab)
    assert not chat["think"] and len(chat["messages"]) == 4
    message = chat["messages"][-1]
    assert json.loads(message["content"])["role"] == "Тренер"
    data, = message["images"]
    with Image.open(io.BytesIO(base64.b64decode(data))) as image:
        assert image.size == (96, 64) and not image.info
    assert data not in str(job) and "Тренер" not in str(job)
    assert lab.client.delete(url).is_success
    assert lab.client.get("/api/v1/state").json()["messages"] == []
    for path in tmp_path.rglob("*"):
        if path.is_file():
            assert lab.reply.encode() not in path.read_bytes() and data.encode() not in path.read_bytes()


def setup_series(lab):
    lab.show = VISION
    lab.tags = [{"name": name, "digest": "xyz", "size": 2**30} for name in (MODEL, OTHER)]
    lab.replies = [(word, "stop") for word in ("Ужин", "После спорта", "Привет", "Другое", "Ещё")]


def test_stage_isolation_reuse_and_switch(lab):
    setup_series(lab)
    job = finish(lab, begin(lab, routes=[FULL], context={"background": "План питания"}))
    assert job["status"] == "completed" and not lab.loaded
    answer, = job["answers"]
    assert answer["summary"] == "После спорта" and answer["observation"] == "Ужин"
    assert [s["stage"] for s in answer["steps"]] == ["vision", "interpret", "reply"]
    assert [s["warm"] for s in answer["steps"]] == [False, True, False]
    assert "switch_ms" not in answer["steps"][1]
    assert answer["steps"][2]["switch_ms"] >= answer["steps"][2]["load_ms"]
    assert answer["total_ms"] >= answer["steps"][2]["ttft_ms"]
    assert all(s["peak_ram"] and s["peak_vram"] for s in answer["steps"])
    assert [b["keep_alive"] for path, b in lab.requests if path == "/api/generate"] == [120, 0, 120, 0]
    a, b, c = chats(lab)
    assert "План питания" not in str(a) and "images" in a["messages"][-1]
    assert "images" not in str([b, c]) and c["model"] == OTHER
    assert "Ужин" in str(b) and "После спорта" in str(c) and "План питания" in str(c)


@pytest.mark.parametrize("shared", [False, True])
def test_comparison_full_and_shared(lab, shared):
    setup_series(lab)
    result = finish(lab, begin(lab, mode="compare", routes=[PAIR, dict(PAIR, reply=MODEL)], blind=True, shared=shared))
    assert result["status"] == "completed" and result["blind"]
    assert sorted(a["route"] for a in result["answers"]) == [0, 1]
    assert ("shared_metrics" in result) == shared
    assert len(chats(lab)) == (3 if shared else 4)
    assert len({a["observation"] for a in result["answers"]}) == (1 if shared else 2)
    assert not lab.loaded


def test_review_studio_frame(lab):
    lab.show = VISION
    lab.reply = json.dumps({"reply": "Проверь свет", "positive": "daylight"})
    frame = "a"*32
    folder = lab.manager.storage.root / "Media/Studio"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (frame + ".png")).write_bytes(base64.b64decode(photo()["data"]))
    job = finish(lab, begin(lab, mode="review", data=None, frame=frame, scene="День", positive="night"))
    assert job["answers"][0]["positive"] == "daylight"
    assert "День" in str(chats(lab)) and "night" in str(chats(lab))
    lab.reply = "private invalid reply"
    job = finish(lab, begin(lab, mode="review"))
    assert job["status"] == "failed" and lab.reply not in str(job)


def test_probe_and_metadata(lab, monkeypatch):
    lab.show = VISION
    caps = lab.client.post(LAB + "/photo-models", json={"names": [MODEL, OTHER]}).json()
    assert caps == {MODEL: {"text": True, "vision": True, "thinking": True}}
    assert not chats(lab)
    picture, expected = reactions.challenge()
    monkeypatch.setattr(reactions, "challenge", lambda: (picture, expected))
    for reply, passed in [(expected, True), ("incorrect", False)]:
        lab.reply = reply
        answer, = finish(lab, begin(lab, mode="probe", consent=False, data=None))["answers"]
        assert answer["passed"] == passed
        assert expected not in chats(lab)[-1]["messages"][-1]["content"]


@pytest.mark.parametrize("patch", [
    {"consent": False}, {"data": "invalid"}, {"frame": "../outside"}, {"routes": [DIRECT]*2},
    {"mode": "probe"}, {"routes": [dict(DIRECT, interpret=MODEL)]}, {"routes": [{"vision": "test:cloud"}]},
    {"mode": "compare", "routes": [DIRECT, PAIR], "shared": True}, {"previous": [{"message": "x", "reply": "x"}]*3},
])
def test_invalid_reaction(lab, patch):
    res = lab.client.post(URL, json=body(**patch))
    assert res.status_code in (409, 422) and photo()["data"] not in res.text and not lab.requests


def test_reaction_requires_vision_and_safe_release(lab, monkeypatch):
    assert finish(lab, begin(lab))["status"] == "failed" and not chats(lab)
    setup_series(lab)
    monkeypatch.setattr(test_lab.resource, "RELEASE_TIMEOUT", 0.3)
    lab.stuck = True
    assert finish(lab, begin(lab, routes=[PAIR]))["status"] == "failed"
    assert lab.rm.state == "blocked" and len(chats(lab)) == 1


def test_reaction_cancel_and_exclusive_queue(lab):
    lab.show = VISION
    lab.resume.clear()
    url = begin(lab, routes=[dict(DIRECT, reply=MODEL)])
    assert lab.ready.wait(4)
    assert lab.client.post(LAB + "/text", json=PAYLOAD).status_code == 409
    lab.client.post(url + "/cancel")
    lab.resume.set()
    result = finish(lab, url)
    assert result["status"] == "cancelled" and not lab.loaded and "answers" not in result
    assert len(chats(lab)) == 1


def test_photo_presets_no_image_or_conversation(lab):
    c = lab.client
    config = {"title": "Сравнение", "routes": [DIRECT, FULL], "blind": True, "shared": False}
    for key in ["data", "frame", "previous", "message"]:
        assert c.put(PRESETS, json=config | {key: "x"}).status_code == 422
    assert c.put(PRESETS, json=config).is_success
    assert c.get(PRESETS).json()["items"] == [config]
    assert c.put(PRESETS, json=config | {"context": {"role": "Тренер"}}).is_success
    item, = c.get(PRESETS).json()["items"]
    assert item["context"]["role"] == "Тренер"
    assert c.delete(PRESETS, params={"title": config["title"]}).json()["items"] == []


@pytest.mark.parametrize("route", [DIRECT, PAIR, FULL])
def test_text_followup(lab, route):
    setup_series(lab)
    previous = [{"message": str(i), "reply": "Ответ " + str(i)} for i in range(10)]
    context = {"role": "Друг"}
    followup = {"observation": "Книга"} if route.get("reply") else {"reaction": "Прочитаем?"}
    options = dict(data=None, message="Продолжим?", routes=[route], context=context, followup=followup)
    job = finish(lab, begin(lab, previous=previous, **options))
    assert job["answers"][0]["text_only"] and len(job["answers"][0]["steps"]) == 1
    request, = chats(lab)
    assert "images" not in str(request) and len(request["messages"]) == 22
    assert request["model"] == route.get("reply", MODEL)
    assert "Друг" in str(request) and next(iter(followup.values())) in str(request)
    assert not lab.client.get("/api/v1/state").json()["messages"]
    long = [{"message": str(i), "reply": "к"*2300} for i in range(20)]
    assert finish(lab, begin(lab, previous=long, **options))["status"] == "completed"
    messages = chats(lab)[-1]["messages"]
    assert 4 <= len(messages) < 12 and messages[-3]["content"] == "19"
    for patch in ({"data": photo()["data"]}, {"frame": "a"*32}, {"consent": False}, {"mode": "probe"},
                  {"retry": "b"*32}, {"previous": []}, {"previous": long + previous}, {"message": " "}):
        assert lab.client.post(URL, json=body(**{**options, "previous": previous, **patch})).status_code == 422


def test_catalog_busy_is_recoverable(lab):
    with lab.manager.operation("comfyui", "start"):
        result = lab.client.post("/api/v1/engines/ollama/models")
        assert result.status_code == 409 and result.json()["code"] == "engine_busy"
