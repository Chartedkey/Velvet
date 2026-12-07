from fastapi.testclient import TestClient

from velvet.ai_lab.config import write_json
from velvet.app import create_app
from velvet.db import open_database, put
from velvet.demo import DEMO

API = "/api/v1"


def session(path):
    return TestClient(create_app(path), base_url="http://127.0.0.1")


def test_personas_lifecycle_and_isolation(tmp_path):
    with session(tmp_path) as client:
        client.post(API + "/session")
        assert client.post(API + "/demo").is_success
        original = client.get(API + "/personas").json()["active_id"]
        you = client.post(API + "/personas", json={"name": "Мира", "greeting": "Привет из парка!"}).json()
        current = you["id"]
        assert current != original
        settings = client.get(API + "/personas/" + current).json()
        assert settings["effective"]["chat_model_id"] == "mock_chat"
        assert settings["effective"]["workflow_id"] == "mock_scene"
        assert settings["persona"]["chat_model_id"] is None
        you.update(
            system_prompt="Говори спокойно.\nОбсуждай книги.",
            appearance_prompt="Тёмные волосы", visual_style_prompt="Плёночная фотография",
            chat_model_id="mock_chat", image_model_id="mock_image", workflow_id="mock_scene",
            temperature=0, context_length=8192, memory_config={"enabled": False, "max_messages": 15},
            extra={"notes": ["книги", {"neutral": True}]},
        )
        url = API + "/personas/" + current
        assert client.put(url, json=you).status_code == 409
        saved = client.put(url + "?confirmed=true", json=you).json()
        assert saved["system_prompt"] == you["system_prompt"]
        assert saved["appearance_prompt"] == you["appearance_prompt"]
        assert saved["visual_style_prompt"] == you["visual_style_prompt"]
        assert client.get(url).json()["effective"]["temperature"] == 0
        client.post(API + "/memories", json={"content": "Любит гулять", "pinned": True})
        chat = client.post(API + "/messages", json={"content": "Дождливый день", "request_id": "persona-chat"}).json()
        assert client.post(API + "/personas/" + original + "/activate").status_code == 409
        events = client.get(API + f"/jobs/{chat['id']}/events").text
        assert "completed" in events
        assert "Любит гулять" not in events
        assert client.post(API + "/personas/" + original + "/activate").is_success
        state = client.get(API + "/state").json()
        assert state["character"]["name"] == "Алиса"
        assert all(m["content"] != "Любит гулять" for m in state["memories"])
        assert len(state["messages"]) == 1
        assert client.get(API + f"/jobs/{chat['id']}").status_code == 404
        assert client.post(url + "/activate").is_success
        duplicate = client.post(url + "/duplicate").json()
        assert duplicate["id"] != current and duplicate["name"] == "Мира (копия)"
        assert duplicate["system_prompt"] == you["system_prompt"]
        assert not client.get(API + "/state").json()["memories"]
        exported = client.get(url + "/export")
        assert "attachment" in exported.headers["content-disposition"]
        imported = client.post(API + "/personas/import", json=exported.json()).json()
        assert imported["id"] not in {current, duplicate["id"]}
        assert imported["extra"] == you["extra"]
        assert client.post(url + "/activate").is_success

    with session(tmp_path) as client:
        client.post(API + "/session")
        state = client.get(API + "/state").json()
        assert state["character"]["persona_id"] == current
        assert state["memories"][0]["content"] == "Любит гулять"
        assert client.get(url).json()["persona"]["context_length"] == 8192
        assert client.delete(API + "/state").is_success
        assert not client.get(API + "/personas").json()["items"]


def test_missing_model_never_falls_back_and_legacy_import(tmp_path):
    with session(tmp_path) as client:
        client.post(API + "/session")
        imported = client.post(API + "/personas/import", json={
            "id": "librarian", "name": "Анна", "system_prompt": "Рассказывай о книгах",
            "style_refs": ["notes/portrait.webp"], "chat_model_id": "missing_model",
        }).json()
        assert imported["reference_images"] == ["notes/portrait.webp"]
        assert imported["id"] != "librarian"
        detail = client.get(API + "/personas/" + imported["id"]).json()
        assert "отсутствует" in detail["errors"]["chat_model_id"]
        blocked = client.post(API + "/messages", json={"content": "Привет", "request_id": "check"})
        assert blocked.status_code == 409 and blocked.json()["code"] == "model_unavailable"
        assert not client.get(API + "/state").json()["messages"]
        assert client.post(API + "/personas/import", json={
            "name": "Анна", "avatar_path": "assets/../../private.png",
        }).status_code == 422

        write_json(tmp_path / "config" / "presets.user.json", {"active": "absent"})
        assert client.get(API + "/persona-catalog").status_code == 409
        assert client.get(API + "/personas/" + imported["id"]).json()["persona"]["name"] == "Анна"


def test_existing_m1_db_is_adopted(tmp_path):
    engine = open_database(tmp_path)
    with engine.begin() as connection:
        put(connection, "character", {**DEMO.model_dump(exclude={"confirmed"}), "id": "active",
                                      "version": 4, "demo": True})
        put(connection, "messages", {"id": "message", "role": "user", "content": "Старая запись"})
        put(connection, "media", {"id": "media", "url": "/scenes/window.svg"})
        put(connection, "memories", {"id": "memory", "content": "Старая память"})
    engine.dispose()
    with session(tmp_path) as client:
        client.post(API + "/session")
        state = client.get(API + "/state").json()
        assert state["character"]["version"] == 4
        assert state["character"]["name"] == DEMO.name
        assert state["messages"][0]["content"] == "Старая запись"
        assert state["media"][0]["id"] == "media"
        assert state["memories"][0]["content"] == "Старая память"
        assert len(client.get(API + "/personas").json()["items"]) == 1
