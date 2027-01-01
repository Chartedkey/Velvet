"""Private persona draft jobs with a synthetic loopback Ollama."""
import json

import pytest

import test_lab
from test_lab import LAB, MODEL, finish
from velvet.ai_lab.persona_assistant import SCORES, TEXT

lab = test_lab.lab
URL = LAB + "/persona"
REQUEST = {"model": MODEL, "action": "generate", "message": "Придумай соседку-реставратора."}


def start(lab, **patch):
    result = lab.client.post(URL, json=REQUEST | patch)
    assert result.status_code == 200, result.text
    return LAB + "/jobs/" + result.json()["id"]


def test_discussion_and_draft_without_profile_side_effects(lab):
    assert lab.client.post("/api/v1/demo").is_success
    before = lab.client.get("/api/v1/state").json()
    lab.reply = json.dumps({"reply": "Что она восстанавливает?"})
    discussion = finish(lab, start(lab, action="discuss"))
    assert discussion["draft"] == json.loads(lab.reply) and discussion["text"] == ""
    previous = [{"message": REQUEST["message"], **discussion["draft"]}]
    current = {"name": "Мира", "warmth": 80}
    expected = {key: "Короткий текст" for key in TEXT if key != "name"}
    expected.update({key: 65 for key in SCORES if key != "warmth"}, age=30)
    lab.reply = json.dumps(expected)
    url = start(lab, previous=previous, message="Картины", current=current, locked=list(current))
    job = finish(lab, url)
    assert job["status"] == "completed" and job["draft"] == expected and not job["text"]
    first, second = [data for path, data in lab.requests if path == "/api/chat"]
    assert first["format"]["required"] == ["reply"]
    assert second["think"] is False and second["options"]["num_ctx"] == 4096
    assert set(second["format"]["required"]) == set(expected)
    assert set(second["format"]["properties"]) == set(expected)
    context = json.loads(second["messages"][-1]["content"])
    assert context["current"] == current and context["previous"] == previous
    assert context["request"] == "Картины" and context["locked"] == list(current)
    assert lab.client.get("/api/v1/state").json() == before
    assert lab.client.delete(url).is_success
    assert lab.client.get(url).status_code == 404


def test_only_selected_fields(lab):
    lab.reply = json.dumps({"system_prompt": "  Говори от первого лица.  "})
    job = finish(lab, start(lab, current={"speech": "Коротко"}, target="system_prompt", message=""))
    assert job["draft"] == {"system_prompt": "Говори от первого лица."}
    lab.reply = json.dumps({key: 0 for key in SCORES if key != "humor"})
    job = finish(lab, start(lab, target="traits", locked=["humor"], current={"humor": 100}))
    assert job["draft"] == json.loads(lab.reply)


@pytest.mark.parametrize("target,output", [
    ("age", 17), ("age", 121), ("age", "29"), ("humor", True), ("humor", -1), ("warmth", 101),
    ("name", "a" * 81), ("speech", "  "), ("greeting", "нет\x00"), ("biography", ["текст"]),
])
def test_untrusted_output_is_private(lab, target, output):
    lab.reply = json.dumps({target: output})
    job = finish(lab, start(lab, target=target))
    assert job["status"] == "failed" and not job["text"] and "draft" not in job


def test_unrequested_locked_truncated_and_broken(lab):
    lab.replies = [('{"name":"новое","speech":"текст"}', "stop"), ('{"speech":"текст"}', "length"),
                   ('{"speech":', "stop"), ('{}', "stop")]
    while lab.replies:
        job = finish(lab, start(lab, target="speech", current={"name": "Мира"}, locked=["name"]))
        assert job["status"] == "failed" and "draft" not in job and "текст" not in str(job)
    assert lab.client.post(URL, json=REQUEST | {"target": "age", "current": {"age": 20},
                                                "locked": ["age"]}).status_code == 409


@pytest.mark.parametrize("patch", [
    {"target": "memory_config"}, {"current": {"appearance": "Текст"}}, {"current": {"humor": True}},
    {"locked": ["age"]}, {"photo": "test"}, {"current": {"age": 14}}, {"message": " "},
    {"previous": [{"message": "x", "reply": "y"}] * 4}, {"current": {"description": "a" * 4001}},
])
def test_bad_request(lab, patch):
    assert lab.client.post(URL, json=REQUEST | patch).status_code == 422
    assert not lab.requests


def test_cancel_cloud_budget(lab):
    assert lab.client.post(URL, json=REQUEST | {"current": {"speech": "x" * 3500,
                                                           "biography": "y" * 2500}}).status_code == 409
    lab.cloud = True
    assert finish(lab, start(lab))["status"] == "failed"
    assert not lab.requests
    lab.cloud = False
    lab.resume.clear()
    url = start(lab)
    assert lab.ready.wait(4)
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    job = finish(lab, url)
    assert job["status"] == "cancelled" and not job["text"] and "draft" not in job


def test_wizard_preserves_instruction_and_description(lab):
    profile = {"name": "Мира", "age": 30, "greeting": "Здравствуй!", "description": "Реставратор",
               "personality": "Спокойная", "system_prompt": "Пиши кратко."}
    created = lab.client.put("/api/v1/character", json=profile).json()
    saved = lab.client.get("/api/v1/personas/" + created["persona_id"]).json()["persona"]
    assert all(saved[key] == value for key, value in profile.items())


def test_approved_draft_reaches_live_chat_without_discussion(lab):
    from test_dialogue import done, enable, send, state

    details = {key: "Короткий текст" for key in TEXT}
    details.update(name="Мира", age=29, speech="Говори образно", system_prompt="Пиши от первого лица.",
                   greeting="Здравствуй, сосед!")
    traits = {key: 65 for key in SCORES}
    lab.reply = json.dumps(details | traits)
    draft = finish(lab, start(lab, previous=[{"message": "Скрытый набросок", "reply": "Какая профессия?"}]))["draft"]
    scores = {key: draft.pop(key) for key in SCORES}
    enable(lab, **draft, traits=scores)
    assert [row["content"] for row in state(lab)["messages"]] == ["Здравствуй, сосед!"]
    lab.reply = "Пойдём к маяку?"
    done(lab, send(lab))
    request = [data for path, data in lab.requests if path == "/api/chat"][-1]
    assert request["messages"][0]["content"].startswith(details["system_prompt"] + "\n\n")
    assert all(value in request["messages"][0]["content"] for value in ("Мира", "Говори образно", "humor=65"))
    assert "Скрытый набросок" not in str(request)
    assert state(lab)["messages"][-1]["content"] == lab.reply
