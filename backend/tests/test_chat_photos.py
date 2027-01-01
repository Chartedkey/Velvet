"""One chat request, two loopback engines. All pictures here are solid colours."""
import base64
import json
from unittest.mock import AsyncMock

import pytest

import test_comfy
import test_lab
from test_dialogue import API, MESSAGES, SETTINGS, chats, done, enable, send, setup_series, state
from velvet.ai_lab.image_graphs import library
from velvet.chat_photos import intent

lab = test_comfy.lab


@pytest.fixture
def ollama(tmp_path, monkeypatch):
    folder = tmp_path / "second"
    folder.mkdir()
    yield from test_lab.make_lab(folder, monkeypatch)


@pytest.mark.parametrize("text, expected", [
    ("Хочу увидеть тебя в Париже", "new"), ("Пришли фотографию с тренировки", "new"),
    ("Покажи, как ты выглядишь сегодня", "new"), ("Покажи, как бы ты там выглядела", "new"),
    ("Мне интересно, как бы ты выглядела в вечернем платье", "new"),
    ("Хочу поехать с тобой в Париж", "text"), ("Ты когда-нибудь была в Париже?", "text"),
    ("Не присылай фото", "text"), ("Хочу увидеть тебя в одном образе. Сейчас опишу", "describe"),
    ("Сейчас опишу, какой хочу тебя увидеть", "describe"), ("Хочу увидеть тебя", "ask"),
    ("Мне понравилось фото", "text"), ("В другом городе было теплее", "text"),
    ("Покажи фото моего кота", "text"), ("А теперь улыбнись", "edit"), ("Давай в другом платье", "edit"),
    ("А можешь показать в полный рост?", "edit"), ("Оставь всё как есть, только пусть будет ночь", "edit"),
    ("А теперь такой же кадр, только ночью", "edit"), ("Почему ты выбрала это платье?", "text"),
])
def test_shortcuts(text, expected):
    assert intent(text) == expected


def configure(lab, ollama, profile="illustrious", **opts):
    lab.manager.children.update(ollama.manager.children)
    lab.manager.stop = lambda *args, **kwargs: None  # The two loopback servers stay up.
    binding = test_comfy.payload(profile)["binding"]
    binding["defaults"] = dict(width=256, height=256, seed=19)
    assert lab.client.put(test_comfy.URL, json={"models": {"studio": binding}}).is_success
    lab.config["pictures"] = {"model": "studio", **opts}
    assert lab.client.put(SETTINGS, json=lab.config).is_success
    prompt = {"positive": "green eyes, Paris"}
    if "negative" in library().profiles[profile].allowed_params:
        prompt["negative"] = "blur"
    ollama.reply = json.dumps(prompt)


def post(lab, text, **opts):
    return lab.client.post(MESSAGES, json=dict(content=text, request_id="q", persona_id=lab.owner,
                                                model=test_lab.MODEL, **opts))


def test_choice_is_not_a_job(lab, ollama):
    enable(lab)
    before = state(lab)
    for text, action in [("Хочу увидеть тебя", "ask"), ("Сейчас опишу, как хочу тебя увидеть", "describe"),
                         ("Хочу увидеть тебя в Париже", "configure")]:
        assert post(lab, text).json() == {"intent": action}
    assert state(lab)["messages"] == before["messages"] and not lab.graphs and not chats(ollama)
    configure(lab, ollama)
    ollama.reply = "Пришли фото"
    done(lab, send(lab, "Пришли фото", picture="text"))
    done(lab, send(lab, "Не присылай фото", "veto", picture="new"))
    assert not lab.graphs


def test_photo_edit_discuss_and_delete(lab, ollama):
    enable(lab, appearance_prompt="зелёные глаза", visual_style_prompt="акварель")
    configure(lab, ollama)
    request = "Хочу увидеть тебя в Париже"
    url = send(lab, request)
    assert "Paris" not in json.dumps(done(lab, url))
    assert send(lab, request) == url
    data = state(lab)
    message = data["messages"][-1]
    assert message["generated"] and message["role"] == "assistant" and "scene_prompt" not in message
    assert not data["memories"] and not data["media"] and not ollama.loaded
    assert len(lab.graphs) == 1 and "green eyes, Paris" in str(lab.graphs[0])
    entry, = lab.client.get(test_comfy.GALLERY).json()["items"]
    assert entry["characters"] == [] and entry["seed"] is None
    path = MESSAGES + "/" + message["id"] + "/photo"
    assert lab.client.get(path).content.startswith(b"\x89PNG")
    detail = json.loads(chats(ollama)[0]["messages"][-1]["content"])
    assert detail["appearance"] == "зелёные глаза" and detail["style"] == "акварель"
    assert detail["request"] == request and not detail["previous_prompt"]
    done(lab, send(lab, "А теперь такой же кадр, только ночью", "edit"))
    assert len(lab.graphs) == 2
    assert json.loads(chats(ollama)[-1]["messages"][-1]["content"])["previous_prompt"] == "green eyes, Paris"
    setup_series(ollama)
    done(lab, send(lab, "Что ты видишь?", "vision", discuss=message["id"]))
    assert chats(ollama)[-2]["messages"][-1]["images"]
    assert "Описание твоего снимка" in chats(ollama)[-1]["messages"][-1]["content"]
    assert len(lab.graphs) == 2
    assert lab.client.delete(path).is_success and lab.client.get(path).status_code == 404
    assert post(lab, "Посмотри", discuss=message["id"]).is_client_error
    assert state(lab)["character"]["appearance"] == "зелёные глаза"
    second = state(lab)["messages"][-3]
    enable(lab)
    assert not state(lab)["chat"].get("pictures")
    assert lab.client.get(MESSAGES + "/" + second["id"] + "/photo").is_client_error
    assert post(lab, "А теперь улыбнись").json() == {"intent": "ask"}


def test_cancel_render(lab, ollama):
    enable(lab)
    configure(lab, ollama)
    lab.action = "running"
    url = send(lab, "Вечер", picture="new")
    assert lab.started.wait(6)
    assert lab.client.post(url + "/cancel").json()["cancelled"]
    assert test_lab.finish(lab, url)["status"] == "cancelled"
    assert lab.cancelled and not state(lab)["messages"][-1].get("photo_id")


def test_failed_prompt_stops_and_retry(lab, ollama):
    enable(lab)
    configure(lab, ollama)
    reply = ollama.reply
    ollama.reply = "invalid"
    result = test_lab.finish(lab, send(lab, "Фото в парке", picture="new"))
    assert result["status"] == "failed" and not lab.graphs
    ollama.reply = reply
    source = state(lab)["messages"][-1]
    job = lab.client.post(MESSAGES + "/" + source["id"] + "/retry").json()
    done(lab, API + "/jobs/" + job["id"])
    assert len(lab.graphs) == 1


def setup_portrait(lab, ollama, monkeypatch, **options):
    enable(lab)
    ref = test_comfy.detail_request(lab, monkeypatch)["reference"]
    lab.patch = 768
    raw = base64.b64decode(ref["data"])
    key = lab.client.post(API + "/references", files={"photo": ("image.png", raw)}, data={"consent": True}).json()["id"]
    path = API + "/personas/" + lab.owner
    profile = lab.client.get(path).json()["persona"]
    profile.update(reference_ids=[key], portrait_reference_id=key)
    assert lab.client.put(path + "?confirmed=true", json=profile).is_success
    configure(lab, ollama, portrait=key, crop=ref["crop"], **options)
    return key


@pytest.mark.parametrize("found", [True, False])
def test_portrait_pass(lab, ollama, monkeypatch, found):
    key = setup_portrait(lab, ollama, monkeypatch)
    if found:
        crop = test_comfy.Crop(x=50, y=50, side=80)
        monkeypatch.setattr(test_comfy.comfy.face_search, "locate", AsyncMock(return_value=crop))
    done(lab, send(lab, "На мосту", picture="new"))
    assert len(lab.graphs) == (2 if found else 1)
    assert state(lab)["messages"][-1]["first_pass"] is not found
    assert lab.client.delete(API + "/references/" + key).is_success
    assert post(lab, "Пришли фото").status_code == 409

@pytest.mark.parametrize("profile", ["anima", "moss", "krea2", "krea2_turbo"])
def test_split_components_and_recipe(lab, ollama, profile):
    enable(lab)
    configure(lab, ollama, profile, recipe=True)
    done(lab, send(lab, "Пришли фото с прогулки"))
    entry, = lab.client.get(test_comfy.GALLERY).json()["items"]
    assert entry["characters"] == ["Мира"] and entry["seed"] == 19
    assert len(lab.graphs) == 1
    assert lab.client.delete(test_comfy.GALLERY + "/" + entry["id"]).is_success
    key = state(lab)["messages"][-1]["id"]
    assert lab.client.get(MESSAGES + "/" + key + "/photo").is_success


def test_cancel_before_comfy(lab, ollama):
    enable(lab)
    configure(lab, ollama)
    ollama.error = "delayed"
    ollama.resume.clear()
    url = send(lab, "Пришли селфи")
    try:
        assert ollama.ready.wait(6)
        assert lab.client.post(url + "/cancel").json()["cancelled"]
    finally:
        ollama.resume.set()
    assert test_lab.finish(lab, url)["status"] == "cancelled"
    assert not lab.graphs and not state(lab)["messages"][-1].get("photo_id")


@pytest.mark.parametrize("memory", [True, False])
def test_scene_on_old_page(lab, ollama, memory):
    from test_long_chat import fill

    enable(lab, memory_config={"enabled": memory}, appearance_prompt="Веснушки")
    configure(lab, ollama, features="auburn hair, freckles")
    fill(lab, 90)
    before = state(lab)["messages"][0]["id"]
    page = lab.client.get(MESSAGES, params={"persona": lab.owner, "before": before}).json()["messages"]
    selected = page[9]
    url = send(lab, "В полный рост", scene_from=selected["id"])
    done(lab, url)
    assert send(lab, "В полный рост", scene_from=selected["id"]) == url
    assert len(lab.graphs) == 1
    assert lab.graphs[0]["prompt"]["4"]["inputs"]["text"].startswith("auburn hair, freckles, ")
    payload = json.loads(chats(ollama)[0]["messages"][-1]["content"])
    assert payload["request"] == "В полный рост" and payload["selected_reply"] == selected["content"]
    assert bool(payload["recent"]) is memory and ("question" in payload) is memory
    if memory:
        assert payload["question"] == page[8]["content"]
        assert payload["recent"] == [[page[i]["content"], page[i+1]["content"]] for i in (4, 6)]
    assert "№000010" not in str(payload) and "№000089" not in str(payload)
    result = state(lab)
    assert result["messages"][-2]["scene_excerpt"] == selected["content"]
    assert result["character"]["appearance"] == "Веснушки"
    assert result["messages"][-1]["generated"] and not result["memories"]


def test_scene_invalid_source_and_persona(lab, ollama):
    enable(lab)
    configure(lab, ollama)
    greeting = state(lab)["messages"][0]["id"]
    done(lab, send(lab, "", scene_from=greeting))
    assert json.loads(chats(ollama)[0]["messages"][-1]["content"])["selected_reply"] == "Здравствуй"
    before = state(lab)["messages"]
    for row in before[-2:]:
        assert post(lab, "", scene_from=row["id"]).status_code == 409
    assert post(lab, "", scene_from=greeting, picture="new").status_code == 422
    assert post(lab, "", scene_from=greeting, discuss=greeting).status_code == 422
    assert post(lab, "", compare_face=before[-1]["id"]).status_code == 409
    assert state(lab)["messages"] == before
    enable(lab)
    configure(lab, ollama)
    assert post(lab, "", scene_from=greeting).status_code == 409
    assert len(lab.graphs) == 1


def test_scene_rejects_replaced_answer_and_oversized_text(lab, ollama):
    enable(lab)
    configure(lab, ollama)
    ollama.reply = "Старая версия"
    done(lab, send(lab, "Где ты?"))
    old = state(lab)["messages"][-1]["id"]
    ollama.reply = "Слишком длинная история " * 460
    retry = lab.client.post(MESSAGES + "/" + old + "/retry").json()
    done(lab, API + "/jobs/" + retry["id"])
    assert post(lab, "", scene_from=old).status_code == 409
    current = state(lab)["messages"][-1]
    result = post(lab, "", scene_from=current["id"])
    assert result.status_code == 409 and "слишком длинная" in result.json()["message"]
    assert not lab.graphs


@pytest.mark.parametrize("adapter", ["plus", "plus_face"])
def test_compare_preserves_first_scene_and_controls(lab, ollama, monkeypatch, adapter):
    key = setup_portrait(lab, ollama, monkeypatch, adapter=adapter, strength=70, denoise=35, features="green eyes")
    crop = test_comfy.Crop(x=50, y=50, side=80)
    detect = AsyncMock(return_value=crop)
    monkeypatch.setattr(test_comfy.comfy.face_search, "locate", detect)
    greeting = state(lab)["messages"][0]["id"]
    done(lab, send(lab, "", scene_from=greeting))
    first = state(lab)["messages"][-1]
    assert first["comparison"]["portrait"] == key
    assert "face_run" not in first and "params" not in first["comparison"]
    done(lab, send(lab, "", "compare", compare_face=first["id"]))
    second = state(lab)["messages"][-1]
    assert len(lab.graphs) == 3 and len(chats(ollama)) == 1 and detect.await_count == 1
    assert second["comparison"]["other"] == first["comparison"]["final"]
    assert second["comparison"]["original"] == first["comparison"]["original"]
    assert second["comparison"]["adapter"] != first["comparison"]["adapter"]
    assert state(lab)["chat"]["pictures"]["adapter"] == adapter
    variants = [row["prompt"] for row in lab.graphs[1:]]
    assert {g["11"]["inputs"]["ipadapter_file"] for g in variants} == {
        test_comfy.face.ADAPTER, test_comfy.face.PLUS_FACE}
    for graph in variants:
        assert graph["13"]["inputs"]["weight"] == .7 and graph["7"]["inputs"]["denoise"] == .35
        assert graph["7"]["inputs"]["seed"] == 19 and graph["4"]["inputs"]["text"].startswith("green eyes, ")
    frame = first["comparison"]["original"]
    assert lab.client.delete(test_comfy.GALLERY + "/" + frame).is_success
    failed = test_lab.finish(lab, send(lab, "", "missing", compare_face=first["id"]))
    assert failed["status"] == "failed" and "первый проход" in failed["error"]["message"]
    assert len(lab.graphs) == 3
    assert lab.client.delete(MESSAGES + "/" + first["id"] + "/photo").is_success
    assert post(lab, "", compare_face=first["id"]).status_code == 409
    assert not next(m for m in state(lab)["messages"] if m["id"] == first["id"]).get("comparison")


@pytest.mark.parametrize("bad", [{"adapter":"plus_face"}, {"strength":96}, {"denoise":100}, {"features":"a"*321}])
def test_chat_face_settings_limits(lab, bad):
    enable(lab)
    assert lab.client.put(SETTINGS, json={**lab.config, "pictures": {"model":"studio", **bad}}).status_code == 422
