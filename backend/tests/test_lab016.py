import hashlib
import json

import pytest

from test_lab import LAB, MODEL, PAYLOAD, finish
from velvet import ollama_import as imp
from velvet.engines import EngineError

import test_lab

lab = test_lab.lab

URL = "/api/v1/engines/ollama"
SECOND = "demo:12b"


@pytest.fixture
def store(lab, monkeypatch):
    home = lab.manager.storage.root / "user"
    monkeypatch.setattr(imp.Path, "home", lambda: home)
    source = home / ".ollama/models"
    target = lab.manager.model_dirs("ollama") / "LLM"
    (source / "blobs").mkdir(parents=True)
    (target / "blobs").mkdir(exist_ok=True)

    def blob(data):
        digest = hashlib.sha256(data).hexdigest()
        (source / "blobs" / ("sha256-" + digest)).write_bytes(data)
        return {"digest": "sha256:" + digest, "size": len(data)}

    for i, name in enumerate(("hf.co/Example/test-GGUF/Q4_K_M", "registry.ollama.ai/library/demo/12b")):
        path = source / "manifests" / name
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"config": blob(b"{}"), "layers": [blob(b"shared"), blob(bytes([i]))]}))
    return source, target


def plan(lab):
    data = lab.client.post(URL + "/find").json()
    return {"scan": data["scan"], "ids": [item["id"] for item in data["models"]]}


def test_import_shared_and_duplicates(lab, store):
    source, target = store
    scan = lab.client.post(URL + "/find").json()
    assert [r["name"] for r in scan["models"]] == [SECOND, "hf.co/Example/test-GGUF:Q4_K_M"]
    payload = plan(lab)
    assert lab.client.post(URL + "/import", json=payload | {"source": "other"}).status_code == 422
    assert lab.client.post(URL + "/import", json=payload | {"ids": ["../outside"]}).status_code == 409
    assert lab.client.post(URL + "/import", json=payload).json() == {"bytes": 10, "count": 2}
    assert lab.client.post(URL + "/import", json=payload).status_code == 409
    assert all(r["exists"] for r in lab.client.post(URL + "/find").json()["models"])
    assert lab.client.post(URL + "/import", json=plan(lab)).json()["bytes"] == 0
    assert len(list((target / "blobs").iterdir())) == 4
    for p in source.rglob("*"):
        if p.is_file():
            assert p.read_bytes() == (target / p.relative_to(source)).read_bytes()


@pytest.mark.parametrize("reason", ["checksum", "existing", "link", "changed", "cancel", "space"])
def test_failed_import(lab, store, monkeypatch, reason):
    source, target = store
    path = source / "blobs" / ("sha256-" + hashlib.sha256(b"shared").hexdigest())
    dest = target / "blobs" / path.name
    if reason == "existing":
        dest.write_bytes(b"broken")
    payload = plan(lab)
    if reason == "checksum":
        path.write_bytes(b"broken")
    if reason == "link":
        path.unlink()
        try:
            path.symlink_to(source.parent / "other")
        except OSError as error:
            if getattr(error, "winerror", None) == 1314:
                pytest.skip("Windows user cannot create symbolic links")
            raise
    if reason == "changed":
        next((source / "manifests").rglob("12b")).write_bytes(b"{}")
    if reason == "cancel":
        monkeypatch.setattr(imp, "progress", lambda *_: lab.manager.request_cancel())
    if reason == "space":
        monkeypatch.setattr(imp, "check_space", lambda *_: (_ for _ in ()).throw(EngineError("Нет места")))
    assert lab.client.post(URL + "/import", json=payload).status_code == 409
    assert not (target / "manifests").exists()
    assert not list(target.glob(".velvet-import-*"))
    if reason == "existing":
        assert dest.read_bytes() == b"broken"


def test_invalid_manifest_is_not_selectable(lab, store):
    source, target = store
    p = next((source / "manifests").rglob("12b"))
    p.write_text(json.dumps({"config": {}, "layers": [{"digest": "../../file"}]}))
    scan = lab.client.post(URL + "/find").json()
    assert any("issue" in row and "id" not in row for row in scan["models"])
    assert not list((target / "blobs").iterdir())


def test_ollama_notes(lab):
    url = LAB + "/ollama/notes"
    assert lab.client.get(url).json() == {}
    body = {"key": MODEL, "text": "Реплики"}
    assert lab.client.put(url, json=body).json() == {MODEL: body["text"]}
    assert lab.client.get(url).json() == {MODEL: body["text"]}
    assert lab.client.put(url, json=body | {"key": "model:cloud"}).status_code == 422
    assert lab.client.put(url, json=body | {"text": ""}).json() == {}


def compare(lab):
    lab.tags = [{"name": name, "digest": "xyz", "size": 123} for name in (MODEL, SECOND)]
    response = lab.client.post(LAB + "/compare", json={"models": [MODEL, SECOND], "blind": False,
                                                     "question": "вопрос", "system": "стиль"})
    return LAB + "/jobs/" + response.json()["id"]


def test_comparison(lab):
    result = finish(lab, compare(lab))
    assert result["status"] == "completed" and not lab.loaded
    assert [a["name"] for a in result["answers"]] == [MODEL, SECOND]
    assert all(a["metrics"]["tokens_s"] == 10 and a["text"] == "Hi мир" for a in result["answers"])
    calls = [b for p, b in lab.requests if p == "/api/chat"]
    assert calls[0]["messages"] == calls[1]["messages"]
    assert calls[0]["options"] == calls[1]["options"] and calls[0]["think"] is False
    assert [b["keep_alive"] for b in calls] == [0, 0]
    assert [(b["model"], b["keep_alive"]) for p, b in lab.requests if p == "/api/generate"] == [
        (MODEL, 120), (MODEL, 0), (SECOND, 120), (SECOND, 0)]
    assert not lab.client.get("/api/v1/state").json()["messages"]


def test_cancel_comparison(lab):
    lab.resume.clear()
    url = compare(lab)
    assert lab.ready.wait(4)
    assert lab.client.post(LAB + "/text", json=PAYLOAD).status_code == 409
    assert lab.client.post(url + "/cancel").is_success
    assert finish(lab, url)["status"] == "cancelled" and not lab.loaded
    assert lab.streams == 1


@pytest.mark.parametrize("models", [[MODEL], [SECOND, SECOND.upper()], [SECOND, "hosted:cloud"]])
def test_bad_comparison(lab, models):
    assert lab.client.post(LAB + "/compare", json={"models": models, "question": "тест"}).status_code == 422
    assert not lab.requests


def test_long_helper_reply_and_context(lab):
    answer = "Предложение о цвете и свете. " * 35
    lab.reply = json.dumps({"reply": answer, "scene": "Маяк"})
    result = finish(lab, test_lab.run_helper(lab, {"discussion": {
        "message": "Продолжи", "previous": [{"message": "Как улучшить?", "reply": answer}]}}))
    assert result["proposal"]["reply"] == answer
    req = next(body for path, body in lab.requests if path == "/api/chat")
    assert req["format"]["properties"]["reply"]["maxLength"] == 2400
    assert req["options"]["num_predict"] == 2048


def test_length_without_reason_preserves_text(lab):
    result = finish(lab, test_lab.submit(lab, PAYLOAD | {"options": {"num_predict": 5}}))
    assert result["text"] == "Hi мир" and result["metrics"]["limited"] is True


def test_explicit_stop_reason():
    from velvet.ai_lab.ollama import chunk
    from velvet.ai_lab.assistant import Draft

    job = {"metrics": {}, "text": "unfinished"}
    for reason in ("stop", "length"):
        assert chunk({"done": True, "done_reason": reason, "eval_count": 5}, job, job["metrics"], 0, 5)
        assert job["metrics"]["limited"] == (reason == "length")
    with pytest.raises(EngineError, match="лимит токенов"):
        Draft(**PAYLOAD, negative=False, discuss=True).preview(job)
    assert job["text"] == "" and "proposal" not in job


def test_russian_history_and_bookmarks(lab):
    c = lab.client
    url = LAB + "/prompt-history"
    assert c.get(url).json() == {"enabled": True, "prompts": []}
    entry = {"scene": "Маяк вечером", "original": "Маяк", "positive": "lighthouse", "negative": "rain",
             "seed": 0, "generation": {"profile": "illustrious", "model": "demo.safetensors",
                                        "params": {"steps": 26, "width": 832, "cfg": 4.5, "sampler": "euler"}}}
    for _ in range(2):
        assert c.post(url, json=entry).is_success
    saved, = c.get(url).json()["prompts"]
    assert saved.pop("id") and saved.pop("created") and saved == entry
    assert c.post(LAB + "/prompts", json=entry | {"title": "Свет"}).is_success
    assert c.post(LAB + "/prompts", json={"title": "Без перевода", "scene": "Горы"}).is_success
    assert c.put(url, json={"enabled": False}).is_success
    assert c.post(url, json={"scene": "Дождь"}).json() == {"enabled": False}
    assert len(c.get(url).json()["prompts"]) == 1
    assert c.delete(url).json() == {"enabled": False, "prompts": []}
    assert c.get(url).json()["enabled"] is False
    assert len(c.get(LAB + "/prompts").json()["prompts"]) == 2
    assert c.put(url, json={"enabled": True}).is_success
    for extra in ({"reply": "слова"}, {"scene": " "}, {"image": "data"}, {"generation": {
            **entry["generation"], "params": {"width": 1}}}):
        assert c.post(url, json=entry | extra).status_code == 422
    path = lab.manager.storage.folder("data") / "prompt-history.json"
    path.write_text("invalid", encoding="utf-8")
    assert c.post(url, json=entry).status_code == 409
    assert path.read_text(encoding="utf-8") == "invalid"


def test_history_limit(lab):
    from velvet.ai_lab.prompts import HistoryText, history

    for i in range(102):
        history(lab.manager.storage, add=HistoryText(scene=str(i)))
    assert [row["scene"] for row in history(lab.manager.storage)["prompts"]] == [
        str(i) for i in range(101, 1, -1)]
