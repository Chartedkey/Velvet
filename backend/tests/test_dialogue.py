"""Desktop chat via a loopback Ollama fixture. No real people, weights or GPU."""
import json
from threading import Timer

import pytest

import test_lab
from test_lab import MODEL, photo
from test_lab021 import OTHER, chats, setup_series

lab = test_lab.lab
API = "/api/v1"
SETTINGS = API + "/chat/settings"
MESSAGES = API + "/messages"


def state(s):
    return s.client.get(API + "/state").json()


def enable(s, **profile):
    response = s.client.post(API + "/personas", json={
        "name": "Мира", "system_prompt": "Обсуждай книги", "speech": "Тихо", "temperature": 0.4,
        "relationship": "Тренер", "greeting": "Здравствуй", **profile})
    assert response.is_success, response.text
    s.owner = response.json()["id"]
    s.config = {"persona_id": s.owner, "model": MODEL, "vision": OTHER}
    assert s.client.put(SETTINGS, json=s.config).is_success


def send(s, text="Пойдём гулять?", key="one", **options):
    payload = {"persona_id": s.owner, "model": MODEL, "request_id": key, "content": text, **options}
    response = s.client.post(MESSAGES, json=payload)
    assert response.is_success, response.text
    return API + "/jobs/" + response.json()["id"]


def done(s, url):
    rows = s.client.get(url + "/events").text.splitlines()
    result = [json.loads(row[6:]) for row in rows if row.startswith("data: ")][-1]
    assert result["status"] == "completed", result
    return result


def test_live_text_memory_retry_and_stream(lab):
    enable(lab)
    assert lab.client.post(API + "/memories", json={"content": "Люблю джаз", "pinned": True}).is_success
    lab.resume.clear()
    url = send(lab)
    assert lab.ready.wait(4)
    assert send(lab) == url
    timer = Timer(.35, lab.resume.set)
    timer.start()
    stream = lab.client.get(url + "/events").text
    timer.join()
    assert "Hi " in stream and "hidden" not in stream and "Люблю джаз" not in stream
    first, = chats(lab)
    assert first["options"]["temperature"] == .4 and first["options"]["num_ctx"] == 4096
    assert first["think"] is False
    assert [row["role"] for row in first["messages"]] == ["system", "user"]
    assert first["messages"][0]["content"].startswith("Обсуждай книги\n\n")
    assert all(value in first["messages"][0]["content"] for value in ("Мира", "Тихо", "Люблю джаз"))
    assert first["messages"][-1] == {"role": "user", "content": "Пойдём гулять?"}
    last = state(lab)["messages"][-1]
    assert last["provider"] == "ollama" and last["content"] == "Hi мир"
    lab.reply = "Возьмём книгу?"
    retry = lab.client.post(MESSAGES + "/" + last["id"] + "/retry").json()
    done(lab, API + "/jobs/" + retry["id"])
    assert len(state(lab)["messages"]) == 3
    assert len(chats(lab)[1]["messages"]) == 2
    done(lab, send(lab, "Какую?", "two"))
    assert [t["content"] for t in chats(lab)[-1]["messages"][1:]] == ["Пойдём гулять?", "Возьмём книгу?", "Какую?"]
    assert lab.client.post(MESSAGES + "/" + last["id"] + "/retry").status_code == 409


@pytest.mark.parametrize("caption", ["", "Я вместо тренировки"])
def test_photo_follow_up_and_isolation(lab, caption):
    enable(lab)
    setup_series(lab)
    lab.replies = [(word, "stop") for word in ("На столе пицца.", "А как же тренировка?", "После ужина.", "Договорились.")]
    done(lab, send(lab, caption, photo=photo()["data"], consent=True))
    vision, answer = chats(lab)
    assert vision["model"] == OTHER and "images" in vision["messages"][-1]
    assert "Мира" not in str(vision) and "Тренер" not in str(vision)
    assert answer["model"] == MODEL and "images" not in str(answer)
    assert caption in answer["messages"][-1]["content"] and "пицца" in str(answer)
    data = state(lab)
    assert not data["media"] and "пицца" not in str(data) and "base64" not in str(data)
    msg = data["messages"][-2]
    endpoint = MESSAGES + "/" + msg["id"] + "/photo"
    image = lab.client.get(endpoint)
    assert image.content.startswith(b"\x89PNG") and b"sensitive metadata" not in image.content
    assert lab.client.patch(API + "/media/" + msg["photo_id"] + "?favorite=true").status_code == 404
    assert lab.client.post(API + "/personas", json={"name": "Вера"}).is_success
    assert not state(lab)["chat"] and not state(lab)["messages"]
    assert lab.client.get(endpoint).status_code == 404
    assert lab.client.post(API + "/personas/" + lab.owner + "/activate").is_success
    assert state(lab)["chat"]["model"] == MODEL
    done(lab, send(lab, "Когда займёмся?", "two"))
    follow = chats(lab)[-1]
    assert "пицца" in str(follow) and "тренировка" in str(follow) and "images" not in str(follow)
    assert lab.client.delete(endpoint).is_success and lab.client.get(endpoint).status_code == 404
    done(lab, send(lab, "Хорошо", "three"))
    assert "пицца" not in str(chats(lab)[-1])


def test_cancel_is_exclusive(lab):
    enable(lab)
    lab.resume.clear()
    url = send(lab)
    assert lab.ready.wait(4)
    assert lab.client.post(test_lab.LAB + "/text", json=test_lab.PAYLOAD).status_code == 409
    assert lab.client.put(SETTINGS, json=lab.config).status_code == 409
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    assert test_lab.finish(lab, url)["status"] == "cancelled"
    assert not lab.loaded and len(state(lab)["messages"]) == 2


def test_no_vision_or_mock_fallback(lab):
    enable(lab)
    lab.tags = [{"name": OTHER, "size": 2**30, "digest": "xyz"}]
    result = test_lab.finish(lab, send(lab, "", photo=photo()["data"], consent=True))
    assert result["status"] == "failed" and "vision" in result["error"]["message"]
    assert not chats(lab) and state(lab)["messages"][-1]["role"] == "user"
    assert test_lab.finish(lab, send(lab, "Нет модели", "two"))["status"] == "failed"
    assert not chats(lab)


def test_no_memory_when_disabled(lab):
    enable(lab, memory_config={"enabled": False})
    lab.client.post(API + "/memories", json={"content": "Секрет"})
    done(lab, send(lab))
    done(lab, send(lab, "Проверка", "two"))
    assert "Секрет" not in str(chats(lab)) and "гулять" not in str(chats(lab)[-1])


def test_requires_consent_and_matching_model(lab):
    enable(lab)
    body = {"content": "", "request_id": "id", "persona_id": lab.owner, "model": MODEL, "photo": photo()["data"]}
    assert lab.client.post(MESSAGES, json=body).status_code == 422
    assert lab.client.post(MESSAGES, json={**body, "consent": True, "photo": "eHl6"}).status_code == 400
    assert lab.client.post(MESSAGES, json={**body, "consent": True, "model": OTHER}).status_code == 409
    assert len(state(lab)["messages"]) == 1
    assert not chats(lab)


def test_one_model_reuses_vision_then_streams(lab):
    enable(lab)
    assert lab.client.put(SETTINGS, json={**lab.config, "vision": None}).is_success
    setup_series(lab)
    lab.replies = [("Книга.", "stop"), ("Читаешь?", "stop"), ("Здорово!", "stop")]
    result = done(lab, send(lab, "", photo=photo()["data"], consent=True))
    assert result["text"] == "Читаешь?" and lab.loaded
    done(lab, send(lab, "Ага!", "two"))
    assert [b["keep_alive"] for path, b in lab.requests if path == "/api/generate"] == [120]
    assert [c["model"] for c in chats(lab)] == [MODEL]*3
    assert "images" not in str(chats(lab)[1:])


def test_failed_transition_unloads_vision(lab):
    enable(lab)
    assert lab.client.put(SETTINGS, json={**lab.config, "vision": None}).is_success
    setup_series(lab)
    lab.replies = [("Яблоко. " * 480, "stop")]
    result = test_lab.finish(lab, send(lab, "а"*4000, photo=photo()["data"], consent=True))
    assert result["status"] == "failed" and "контекст" in result["error"]["message"]
    assert not lab.loaded and len(chats(lab)) == 1


def test_latest_deleted_memory_and_last_pair_only(lab):
    enable(lab, memory_config={"enabled": True, "max_messages": 2})
    key = lab.client.post(API + "/memories", json={"content": "Люблю вишню"}).json()["id"]
    done(lab, send(lab, "Первая тема"))
    assert "вишню" in str(chats(lab)[0])
    assert lab.client.delete(API + "/memories/" + key).is_success
    done(lab, send(lab, "Вторая тема", "two"))
    done(lab, send(lab, "Третья тема", "three"))
    current = str(chats(lab)[-1])
    assert "вишню" not in current and "Первая" not in current
    assert "Вторая" in current and "Третья" in current


def test_reopen_photo_dialogue_from_local_database(lab, tmp_path):
    from fastapi.testclient import TestClient

    from velvet.app import create_app

    enable(lab)
    setup_series(lab)
    result = done(lab, send(lab, "Подпись", photo=photo()["data"], consent=True))
    saved = state(lab)
    msg = saved["messages"][-2]
    endpoint = MESSAGES + "/" + msg["id"] + "/photo"
    image = lab.client.get(endpoint).content
    # Open a separate backend with a fresh session and no Ollama or in-memory job state.
    with TestClient(create_app(tmp_path), base_url="http://127.0.0.1") as reopened:
        assert reopened.get(endpoint).status_code == 401
        assert reopened.post(API + "/session").is_success
        restored = reopened.get(API + "/state").json()
        assert restored["chat"] == {"model": MODEL, "vision": OTHER}
        assert restored["messages"] == saved["messages"]
        assert restored["messages"][-1]["content"] == result["text"]
        assert restored["jobs"] == [] and reopened.get(endpoint).content == image
        assert reopened.delete(endpoint).is_success
    assert lab.client.get(endpoint).status_code == 404
    assert state(lab)["messages"][-2]["photo_deleted"]

def test_switch_to_strict_template_keeps_history(lab):
    enable(lab)
    done(lab, send(lab, "Где встречаемся?"))
    name = "hf.co/example/Qwen3.5-9B-GGUF:Q6_K"
    lab.strict_roles = True
    lab.tags = [{"name": name, "digest": "new-digest", "size": 6 * 2**30}]
    lab.next_digest = "new-digest"
    assert lab.client.put(SETTINGS, json={**lab.config, "model": name}).is_success
    done(lab, send(lab, "Во сколько?", key="second", model=name))
    turns = chats(lab)[-1]["messages"]
    assert [t["role"] for t in turns] == ["system", "user", "assistant", "user"]
    assert turns[0]["content"].startswith("Обсуждай книги\n\n") and "Мира" in turns[0]["content"]
    assert turns[1]["content"] == "Где встречаемся?" and turns[-1]["content"] == "Во сколько?"
    assert chats(lab)[-1]["model"] == name


@pytest.mark.parametrize("stage, reason, hint", [
    ("chat", "messages must alternate roles", "Шаблон чата"),
    ("chat", "exceeds context length", "контекст"),
    ("chat", "unclassified", "ответ модели"),
    ("generate", "unsupported architecture", "совместимость"),
    ("generate", "runner failed", "Сбой запуска"),
])
def test_private_errors(lab, stage, reason, hint):
    enable(lab)
    lab.reject = ("/api/" + stage, reason + " private-input")
    result = test_lab.finish(lab, send(lab))
    assert result["status"] == "failed"
    message = result["error"]["message"]
    assert hint in message and "HTTP 400" in message and "private-input" not in str(result)
    assert ("загрузка модели" if stage == "generate" else "ответ модели") in message


def test_studio_frame_in_character_conversation(lab):
    import base64

    enable(lab)
    setup_series(lab)
    frame = "a"*32
    folder = lab.manager.storage.root / "Media/Studio"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / (frame + ".png")).write_bytes(base64.b64decode(photo()["data"]))
    for invalid in ({"consent": False}, {"frame": "../"}, {"photo": photo()["data"]}, {"picture": "text"}):
        body = dict(request_id="no", content="", frame=frame, consent=True)
        assert lab.client.post(MESSAGES, json={**body, **invalid}).status_code == 422
    missing = dict(request_id="missing", content="", frame="f"*32, consent=True)
    assert lab.client.post(MESSAGES, json=missing).status_code == 400
    done(lab, send(lab, "", frame=frame, consent=True))
    done(lab, send(lab, "А дальше?", "next", picture="text"))
    first, response, followup = chats(lab)
    assert "images" in first["messages"][-1]
    assert "images" not in str([response, followup]) and "Ужин" in str(followup)
    assert state(lab)["messages"][-4]["photo_id"]
