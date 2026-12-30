"""Co-creation uses synthetic data and a loopback Ollama protocol fixture."""
import json

import pytest

import test_lab
from test_lab import LAB, PAYLOAD, finish, run_helper, submit
from velvet.ai_lab.ollama import join_answer

lab = test_lab.lab
URL = LAB + "/scene-projects"
CAST = [{"role": "Слева", "appearance": "Карие глаза"}, {"role": "Справа", "appearance": "Седые волосы"}]
PLAN = {"initiative": "partner", "cast": CAST, "card": True, "details": {"place": "Париж"}, "locked": ["place"]}
PROJECT = {"title": "Улица", "scene": "Двое гуляют", "plan": PLAN}


def chat(lab):
    return [body for path, body in lab.requests if path == "/api/chat"]


@pytest.mark.parametrize("level", ["careful", "partner", "free"])
def test_from_idea_without_card(lab, level):
    lab.reply = json.dumps({"reply": "Рассвет или закат?", "scene": "Горы"})
    job = finish(lab, run_helper(lab, {"scene": "Горы", "discussion": {"message": "Помоги"},
                                       "plan": {"initiative": level}}))
    assert job["proposal"] == json.loads(lab.reply)
    req, = chat(lab)
    assert req["format"]["required"] == ["reply", "scene"]
    assert req["options"]["temperature"] == {"careful": 0.3, "partner": 0.55, "free": 0.75}[level]
    assert "details" not in json.loads(req["messages"][-1]["content"])


def test_card_protects_locks_and_final_uses_cast(lab):
    lab.reply = json.dumps({"reply": "Мягкий свет", "scene": "Двое на закате", "changes": [
        {"key": "lighting", "value": "Закат"}, {"key": "place", "value": "Рим"}]})
    job = finish(lab, run_helper(lab, {"plan": PLAN, "discussion": {"message": "Предложи свет"}}))
    assert job["proposal"]["changes"] == {"lighting": "Закат"}
    assert "changes" in chat(lab)[0]["format"]["required"]
    lab.reply = json.dumps({"positive": "two people in Paris at sunset"})
    final = finish(lab, run_helper(lab, {"plan": dict(PLAN, details={"place": "Париж", "lighting": "Закат"}),
                                         "scene": job["proposal"]["scene"]}))
    assert final["draft"] == json.loads(lab.reply)
    req = chat(lab)[1]
    ctx = json.loads(req["messages"][-1]["content"])
    assert ctx["cast"] == CAST and ctx["details"] == {"place": "Париж", "lighting": "Закат"}
    assert ctx["locked"] == ["place"] and "request" not in ctx and len(req["messages"]) == 2
    assert "Рим" not in str(req)


def test_disabled_card_never_sent(lab):
    lab.reply = json.dumps({"positive": "two people"})
    finish(lab, run_helper(lab, {"plan": dict(PLAN, card=False)}))
    fields = json.loads(chat(lab)[0]["messages"][-1]["content"])
    assert "locked" not in fields and "details" not in fields and fields["cast"] == CAST


def test_bad_proposal_is_private(lab):
    lab.reply = json.dumps({"reply": "Личный текст", "scene": "Сцена", "changes": [{"key": "bogus", "value": "X"}]})
    job = finish(lab, run_helper(lab, {"plan": PLAN, "discussion": {"message": "Свет"}}))
    assert job["status"] == "failed" and not job["text"] and "proposal" not in job


def test_projects_crud_and_consent(lab):
    c = lab.client
    assert c.get(URL).json() == {"projects": []}
    first, = c.post(URL, json=PROJECT).json()["projects"]
    assert first["plan"] == PLAN and not first["history"] and first["updated"]
    assert c.post(URL, json=PROJECT).status_code == 409
    draft = dict(PROJECT, id=first["id"], history=[{"message": "Эскиз", "reply": "Сумерки"}], context_count=1,
                 message="Уточнение", candidate={"scene": "Закат", "changes": {"time": "Вечер"}})
    assert c.post(URL, json=draft).status_code == 422
    assert c.post(URL, json=dict(draft, include_dialogue=True)).is_success
    saved, = c.get(URL).json()["projects"]
    assert saved["history"] == draft["history"] and saved["candidate"] == draft["candidate"]
    assert c.post(URL, json=PROJECT | {"id": first["id"]}).is_success
    path = lab.manager.storage.folder("data") / "scene-projects.json"
    assert "Сумерки" not in path.read_text(encoding="utf-8")
    assert c.delete(URL + "/" + first["id"]).json() == {"projects": []}
    assert c.delete(URL + "/" + first["id"]).status_code == 409
    path.write_text("invalid", encoding="utf-8")
    assert c.post(URL, json=PROJECT).status_code == 409
    assert path.read_text(encoding="utf-8") == "invalid"
    c.cookies.clear()
    assert c.get(URL).status_code == 401


@pytest.mark.parametrize("patch", [
    {"plan": {"cast": CAST * 3}}, {"plan": {"locked": ["place"]}}, {"plan": {"details": {"invalid": "x"}}},
    {"candidate": {"scene": "Другой текст", "changes": {"place": "Лондон"}}}, {"photo": "test"},
    {"context_count": 2}, {"message": "Черновик"}, {"title": " "}, {"scene": " "},
])
def test_invalid_project(lab, patch):
    assert lab.client.post(URL, json=PROJECT | patch).status_code == 422
    assert lab.client.get(URL).json() == {"projects": []}


def test_two_continuations_keep_single_answer(lab):
    lab.replies = [("Тихий вечер", "length"), ("в Париже", "length"), ("у реки.", "stop")]
    result = finish(lab, submit(lab, dict(PAYLOAD, auto_continue=True)))
    assert result["text"] == "Тихий вечер в Париже у реки."
    assert result["metrics"]["continuations"] == 2 and result["metrics"]["stop_reason"] == "stop"
    assert result["metrics"]["tokens"] == 15 and not result["metrics"]["limited"]
    assert chat(lab)[2]["messages"][-2]["content"] == "Тихий вечер в Париже"
    assert len(chat(lab)) == 3 and all("auto_continue" not in req for req in chat(lab))


def test_stop_on_repeat_and_budget(lab):
    lab.replies = [("Париж", "length"), ("Париж", "length")]
    job = finish(lab, submit(lab, PAYLOAD | {"auto_continue": True}))
    assert job["text"] == "Париж" and job["metrics"]["stop_reason"] == "repeat" and len(chat(lab)) == 2
    lab.replies = [("один", "length"), ("два", "length"), ("три", "length")]
    job = finish(lab, submit(lab, PAYLOAD | {"auto_continue": True}))
    assert job["status"] == "completed" and job["metrics"]["limited"] and len(chat(lab)) == 5
    assert join_answer("Идут по набережной", "по набережной Сены") == "Идут по набережной Сены"


def test_auto_is_opt_in_and_explicit_stop_wins(lab):
    lab.replies = [("Идея", "length"), ("Без точки", "stop")]
    assert finish(lab, submit(lab))["metrics"]["limited"]
    assert finish(lab, submit(lab, PAYLOAD | {"auto_continue": True}))["text"] == "Без точки"
    assert len(chat(lab)) == 2


def test_retry_private_structured_output(lab):
    proposal = {"reply": "Закат?", "scene": "Море"}
    lab.replies = [('{"reply":"оборвано', "length"), (json.dumps(proposal), "stop")]
    job = finish(lab, run_helper(lab, {"auto_continue": True, "plan": {}, "discussion": {"message": "Помоги"}}))
    assert job["proposal"] == proposal and job["metrics"]["continuations"] == 1
    assert not job["text"] and "оборвано" not in str(job) and "оборвано" not in str(chat(lab)[1])
    assert chat(lab)[0]["format"] == chat(lab)[1]["format"]


def test_outfit_is_separate_for_quick_prompt_and_each_role(lab):
    lab.reply = json.dumps({"positive": "a walk in the park"})
    finish(lab, run_helper(lab, {"appearance": "Карие глаза", "outfit": "Белая куртка"}))
    fields = json.loads(chat(lab)[0]["messages"][-1]["content"])
    assert fields["permanent_appearance"] == "Карие глаза" and fields["outfit"] == "Белая куртка"
    cast = [dict(CAST[0], outfit="Белая куртка"), dict(CAST[1], outfit="Синий плащ")]
    plan = dict(PLAN, cast=cast, card=False)
    finish(lab, run_helper(lab, {"plan": plan}))
    assert json.loads(chat(lab)[1]["messages"][-1]["content"])["cast"] == cast
    assert lab.client.post(URL, json=dict(PROJECT, plan=plan)).is_success
    assert lab.client.get(URL).json()["projects"][0]["plan"]["cast"] == cast
