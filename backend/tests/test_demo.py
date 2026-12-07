import io
import json

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from velvet.app import create_app
from velvet.providers import gpu_status

API = "/api/v1"


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path), base_url="http://127.0.0.1") as session:
        assert session.get(API + "/state").status_code == 401
        assert session.post(API + "/session").is_success
        yield session


def events(client, job):
    response = client.get(API + f"/jobs/{job['id']}/events")
    assert response.headers["content-type"].startswith("text/event-stream")
    return [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]


def test_session_and_origin(client):
    assert client.get(API + "/health", headers={"Host": "example.org"}).status_code == 403
    assert client.post(API + "/demo", headers={"Origin": "https://example.org"}).status_code == 403
    assert client.get(API + "/state").json()["character"] is None


def test_create_edit_and_version(client):
    body = {"name": "Мира", "age": 17, "greeting": "Добрый вечер"}
    assert client.put(API + "/character", json=body).status_code == 422
    body["age"] = 27
    assert client.put(API + "/character", json=body).json()["version"] == 1
    body["personality"] = "Любит тонкий юмор"
    assert client.put(API + "/character", json=body).json()["version"] == 2
    body["name"] = "София"
    assert client.put(API + "/character", json=body).status_code == 409
    body["confirmed"] = True
    assert client.put(API + "/character", json=body).json()["version"] == 3
    assert len(client.get(API + "/character/versions").json()) == 2


def test_reference_validation_and_removal(client):
    image = io.BytesIO()
    Image.new("RGB", (10, 10), (20, 30, 40)).save(image, "PNG")
    files = {"photo": ("reference.png", image.getvalue(), "image/png")}
    assert client.post(API + "/references", files=files, data={"consent": "false"}).status_code == 400
    assert client.post(API + "/references", data={"consent": "true"},
                       files={"photo": ("broken.png", b"broken", "image/png")}).status_code == 400
    ref = client.post(API + "/references", files=files, data={"consent": "true"}).json()
    assert "data" not in ref
    response = client.get(API + "/references/" + ref["id"])
    assert response.headers["content-type"] == "image/webp"
    assert Image.open(io.BytesIO(response.content)).size == (10, 10)
    body = {"name": "Мира", "age": 27, "greeting": "Привет", "references": [ref["id"]]}
    assert client.put(API + "/character", json=body).is_success
    assert client.delete(API + "/references/" + ref["id"]).is_success
    assert client.get(API + "/state").json()["character"]["references"] == []


def test_stream_idempotency_retry_and_memory(client):
    assert client.post(API + "/demo").is_success
    memory = {"content": "Люблю джаз", "category": "Предпочтения", "pinned": True}
    saved = client.post(API + "/memories", json=memory).json()
    body = {"content": "Как насчёт кофе?", "request_id": "test-send"}
    job = client.post(API + "/messages", json=body).json()
    assert client.post(API + "/messages", json=body).json()["id"] == job["id"]
    stream = events(client, job)
    assert len({step["text"] for step in stream if step["text"]}) > 2
    assert stream[-1]["status"] == "completed"
    assert "Люблю джаз" in stream[-1]["text"]
    assert client.delete(API + "/memories/" + saved["id"]).is_success
    retry = client.post(API + "/messages/" + stream[-1]["result"] + "/retry").json()
    done = events(client, retry)[-1]
    assert done["status"] == "completed"
    assert "Люблю джаз" not in done["text"]
    messages = client.get(API + "/state").json()["messages"]
    assert [message["role"] for message in messages] == ["assistant", "user", "assistant"]


def test_queue_cancellation_and_oom(client):
    client.post(API + "/demo")
    chat = client.post(API + "/messages", json={"content": "Дождь", "request_id": "cancel-chat"}).json()
    queued = client.post(API + "/images/jobs", json={"prompt": "Кофе"}).json()
    oom = client.post(API + "/images/jobs", json={"prompt": "Кофе", "simulate_oom": True}).json()
    assert client.get(API + "/jobs/" + queued["id"]).json()["status"] == "queued"
    for job in (queued, chat):
        assert client.post(API + "/jobs/" + job["id"] + "/cancel").json()["cancelled"]
        assert events(client, job)[-1]["status"] == "cancelled"
    assert events(client, oom)[-1]["error"]["code"] == "out_of_memory"
    valid = client.post(API + "/images/jobs", json={"prompt": "Вечерний город", "in_chat": True}).json()
    result = events(client, valid)[-1]
    assert result["status"] == "completed"
    state = client.get(API + "/state").json()
    assert state["messages"][-1]["media_id"] == result["result"]
    assert state["media"][-1]["url"] == "/scenes/night.svg"


def test_reopen_database_and_settings(tmp_path):
    for first in (True, False):
        with TestClient(create_app(tmp_path), base_url="http://localhost") as client:
            client.post(API + "/session")
            if first:
                client.post(API + "/demo")
                response = client.put(API + "/settings", json={"profile": "quality", "panel": False})
                assert response.is_success
            state = client.get(API + "/state").json()
            assert state["character"]["name"] == "Алиса"
            assert state["settings"]["profile"] == "quality"
            assert state["settings"]["panel"] is False
            assert len(state["messages"]) == 1


def test_unavailable_gpu_is_nonfatal(monkeypatch, client):
    monkeypatch.setattr("velvet.providers.shutil.which", lambda _: None)
    assert gpu_status()["available"] is False
    response = client.get(API + "/diagnostics").json()
    assert response["gpu"]["available"] is False
    assert response["target"]["vram"] == 12288
    assert response["engines"]["chat"] == "Mock"


def test_backup_contains_consistent_demo_state(client, tmp_path):
    import sqlite3

    client.post(API + "/demo")
    snapshot = client.get(API + "/backup")
    assert snapshot.status_code == 200
    assert "attachment" in snapshot.headers["content-disposition"]
    target = tmp_path / "snapshot.sqlite3"
    target.write_bytes(snapshot.content)
    with sqlite3.connect(target) as copy:
        assert copy.execute("SELECT COUNT(*) FROM character").fetchone() == (1,)
        assert copy.execute("SELECT COUNT(*) FROM messages").fetchone() == (1,)
        assert copy.execute("PRAGMA integrity_check").fetchone() == ("ok",)
