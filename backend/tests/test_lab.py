import base64
import io
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image, PngImagePlugin

from velvet import engines
from velvet.ai_lab import resource, telemetry
from velvet.app import create_app
from velvet.engine_runtime import EngineManager, Preferences
from velvet.storage import Storage

MODEL = "hf.co/example/test-GGUF:Q4_K_M"
PROMPT = "Тестовое сообщение №72"
PAYLOAD = {"model": MODEL, "system": "Сохрани формат.", "messages": [{"role": "user", "content": PROMPT}]}
LAB = "/api/v1/lab"


@pytest.fixture
def lab(tmp_path, monkeypatch):
    yield from make_lab(tmp_path, monkeypatch)


def make_lab(tmp_path, monkeypatch):
    s = SimpleNamespace(loaded=False, streams=0, requests=[], ready=Event(), resume=Event(),
                        error=None, cloud=False, external=False, stuck=False, generating=0,
                        gpu={"source": "nvml", "total": 12288, "free": 11000}, ram=26000)
    s.resume.set()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, data, status=200):
            self.send_response(status)
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

        def do_GET(self):
            if self.path == "/api/version":
                return self.send({"version": "0.1.0"})
            item = {"name": MODEL, "size": 4096 * 2**20, "digest": "xyz", "size_vram": 4096 * 2**20}
            if s.cloud:
                item["remote_model"] = "hosted"
            if s.error == "offload":
                item["size_vram"] = 0
            if self.path == "/api/tags":
                return self.send({"models": getattr(s, "tags", [item])})
            assert self.path == "/api/ps"
            item.update(getattr(s, "placement", {}))
            self.send({"models": [item] if s.loaded else []})

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            s.requests.append((self.path, body))
            if getattr(s, "reject", (None,))[0] == self.path:
                return self.send({"error": s.reject[1]}, 400)
            if self.path == "/api/chat" and getattr(s, "strict_roles", False):
                if any(m["role"] == "system" for m in body["messages"][1:]):
                    return self.send({"error": "system message must be first"}, 400)
            if self.path == "/api/show":
                return self.send(getattr(s, "show", {"capabilities": ["completion", "thinking"]}))
            if self.path == "/api/generate":
                if s.error == "delayed" and body["keep_alive"]:
                    s.ready.set()
                    s.resume.wait(8)
                if body["keep_alive"] and hasattr(s, "next_digest"):
                    s.placement = {"digest": s.next_digest, "name": body["model"]}
                s.loaded = bool(body["keep_alive"]) or s.stuck
                return self.send({"done": True})
            assert self.path == "/api/chat"
            if hasattr(s, "replies"):
                content, reason = s.replies.pop(0)
                return self.send({"message": {"content": content}, "done": True, "done_reason": reason,
                                  "eval_count": 5, "eval_duration": 500000000})
            if hasattr(s, "reply"):
                return self.send({"message": {"content": s.reply}, "done": True})
            s.streams += 1
            if s.error == "oom":
                return self.send({"error": "out of memory " + PROMPT}, 500)
            if s.error == "redirect":
                self.send_response(302)
                self.send_header("Location", "/blocked")
                self.end_headers()
                return
            self.send_response(200)
            self.end_headers()
            s.generating += 1
            try:
                self.wfile.write(b'{"message":{"thinking":"hidden","content":"Hi "},"done":false}\n')
                self.wfile.flush()
                s.ready.set()
                if s.error == "broken":
                    return
                s.resume.wait(8)
                self.wfile.write(json.dumps({"message": {"content": "мир"}, "eval_duration": 500000000,
                                             "eval_count": 5, "prompt_eval_count": 9, "done": True}).encode())
            except OSError:
                pass
            finally:
                s.generating -= 1

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        monkeypatch.setitem(engines.ENDPOINTS, "ollama", f"http://127.0.0.1:{server.server_port}/api/version")
        monkeypatch.setattr(resource, "SAMPLE_INTERVAL", 0.01)
        storage = Storage(tmp_path.resolve())
        storage.folder("data").mkdir()
        s.manager = EngineManager(storage)
        s.manager.children["ollama"] = SimpleNamespace(alive=lambda: True, stop=lambda: None)
        monkeypatch.setattr(resource, "owns_listener", lambda *_: not s.external)
        app = create_app(tmp_path)
        app.state.engine_setup = s.manager
        try:
            with TestClient(app, base_url="http://127.0.0.1") as client:
                s.client = client
                s.rm = app.state.jobs.resources
                monkeypatch.setattr(s.rm.monitor, "snapshot", lambda: {
                    "gpu": s.gpu, "ram_total": 65536, "ram_free": s.ram, "cpu": 22, "disk_free": 12345,
                })
                assert client.post(LAB + "/text", json=PAYLOAD).status_code == 401
                assert client.post("/api/v1/session").is_success
                yield s
        finally:
            s.resume.set()
            server.shutdown()
            thread.join()


def submit(lab, payload=PAYLOAD):
    response = lab.client.post(LAB + "/text", json=payload)
    assert response.status_code == 200
    return LAB + "/jobs/" + response.json()["id"]


def finish(lab, url):
    response = lab.client.get(url + "/events")
    assert response.status_code == 200
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    assert events[-1]["status"] not in ("running", "queued")
    return events[-1]


def test_real_protocol_and_isolation(lab, tmp_path):
    payload = {**PAYLOAD, "think": False, "options": {"seed": 0, "temperature": 0.5},
               "messages": [*PAYLOAD["messages"], {"role": "assistant", "content": "ответ"}, *PAYLOAD["messages"]]}
    url = submit(lab, payload)
    result = finish(lab, url)
    assert result["text"] == "Hi мир" and result["status"] == "completed"
    data = result["metrics"]
    assert data["tokens_s"] == 10 and data["tokens"] == 5 and data["prompt_tokens"] == 9
    assert data["peak_vram"] == 1288 and data["peak_ram"] == 39536
    assert data["total_ms"] >= data["ttft_ms"] >= 0
    body = lab.requests[-1][1]
    assert body["keep_alive"] == 900 and body["stream"] is True and body["think"] is False
    assert body["options"]["seed"] == 0 and body["options"]["num_ctx"] == 4096
    assert body["messages"] == [{"role": "system", "content": payload["system"]}, *payload["messages"]]
    assert lab.client.get(LAB).json()["loaded"]
    assert lab.client.get("/api/v1/state").json()["messages"] == []
    assert lab.client.delete(url).is_success and lab.client.get(url).status_code == 404
    assert lab.client.post(LAB + "/recover").is_success and not lab.loaded
    for p in tmp_path.rglob("*"):
        if p.is_file():
            assert PROMPT.encode() not in p.read_bytes() and "Hi мир".encode() not in p.read_bytes()


def test_expiration_and_validation(lab):
    assert lab.client.post("/api/v1/engines/preferences", json={"keep_alive": 0, "monitor": False}).is_success
    assert EngineManager(lab.manager.storage).preferences == Preferences(keep_alive=0, monitor=False)
    assert lab.client.post("/api/v1/engines/preferences", json={"keep_alive": -2}).status_code == 422
    for patch in ({"url": "https://example.org"}, {"model": "../../file"}, {"options": {"num_ctx": 200000}},
                  {"messages": [{"role": "system", "content": "bad"}]}, {"options": {"num_gpu": 0}}):
        assert lab.client.post(LAB + "/text", json={**PAYLOAD, **patch}).status_code == 422
    assert not lab.requests
    assert finish(lab, submit(lab))["status"] == "completed"
    assert lab.requests[-1][1]["keep_alive"] == 0 and not lab.loaded


@pytest.mark.parametrize("reason", ["low", "ram", "smi", "cloud", "external", "offload", "foreign", "absent"])
def test_fail_closed(lab, reason):
    body = PAYLOAD
    if reason == "low":
        lab.gpu["free"] = 5200
    if reason == "ram":
        lab.ram = 6500
    if reason == "smi":
        lab.gpu["source"] = "smi"
    if reason == "absent":
        body = {**PAYLOAD, "model": "not-installed"}
    lab.external = reason == "external"
    lab.cloud = reason == "cloud"
    lab.loaded = reason == "foreign"
    lab.error = reason
    assert finish(lab, submit(lab, body))["status"] == "failed"
    assert lab.streams == 0
    assert lab.loaded == (reason == "foreign")
    assert not any(path == "/api/generate" for path, _ in lab.requests) or reason == "offload"


@pytest.mark.parametrize("reason", ["broken", "redirect", "oom"])
def test_failed_inference_releases_memory(lab, reason):
    lab.error = reason
    result = finish(lab, submit(lab))
    assert result["status"] == "failed" and PROMPT not in result["error"]
    assert not lab.loaded and lab.rm.state == "idle"
    if reason == "oom":
        assert "памяти" in result["error"]


def test_serialization_and_targeted_cancel(lab):
    lab.resume.clear()
    url = submit(lab)
    assert lab.ready.wait(5)
    for _ in range(50):
        if lab.client.get(url).json()["text"] == "Hi ":
            break
        time.sleep(0.02)
    assert lab.client.get(url).json()["text"] == "Hi "
    assert lab.client.post(LAB + "/recover").status_code == 409
    assert lab.client.post("/api/v1/engines/ollama/stop").status_code == 409
    second, third = submit(lab), submit(lab)
    assert lab.client.get(second).json()["status"] == "queued" and lab.streams == 1
    assert lab.client.post(LAB + "/jobs/missing/cancel").status_code == 404
    lab.client.post(second + "/cancel")
    assert lab.client.get(second).json()["status"] == "cancelled"
    lab.resume.set()
    assert finish(lab, url)["status"] == "completed"
    assert finish(lab, second)["status"] == "cancelled"
    assert finish(lab, third)["status"] == "completed" and lab.streams == 2


def test_cancel_active_and_block_on_unverified_release(lab, monkeypatch):
    lab.resume.clear()
    url = submit(lab)
    assert lab.ready.wait(5)
    assert lab.client.post(url + "/cancel").json()["requested"]
    assert finish(lab, url)["status"] == "cancelled" and not lab.loaded
    lab.resume.set()
    lab.stuck = True
    monkeypatch.setattr(resource, "RELEASE_TIMEOUT", 0.3)
    assert finish(lab, submit(lab))["status"] == "completed"
    assert lab.client.post(LAB + "/recover").status_code == 409
    assert lab.rm.state == "blocked" and lab.client.post(LAB + "/text", json=PAYLOAD).status_code == 409
    lab.stuck = False
    assert lab.client.post(LAB + "/recover").is_success and lab.rm.state == "idle"


def test_no_lab_in_web_demo(tmp_path):
    with TestClient(create_app(tmp_path), base_url="http://127.0.0.1") as client:
        client.post("/api/v1/session")
        assert client.get(LAB).json() == {"enabled": False}
        assert client.post(LAB + "/text", json=PAYLOAD).status_code == 409


def test_cancel_preload_waits_before_unloading(lab):
    lab.error = "delayed"
    lab.resume.clear()
    url = submit(lab)
    assert lab.ready.wait(5)
    assert lab.client.post(url + "/cancel").json()["requested"]
    time.sleep(0.1)
    assert lab.client.get(url).json()["status"] == "running"
    lab.resume.set()
    assert finish(lab, url)["status"] == "cancelled"
    assert lab.streams == 0 and not lab.loaded
    assert lab.requests[-1][1]["keep_alive"] == 0


def test_monitor_without_driver(tmp_path, monkeypatch):
    def missing():
        raise OSError
    monkeypatch.setattr(telemetry.nv, "nvmlInit", missing)
    monkeypatch.setattr(telemetry, "gpu_status", lambda: {"available": True, "free": 4000})
    m = telemetry.Monitor(tmp_path)
    sample = m.snapshot()
    assert sample["gpu"]["source"] == "smi" and sample["ram_total"] > 0
    with pytest.raises(engines.EngineError):
        resource.check_capacity(sample)
    m.close()


def test_nvml_session(tmp_path, monkeypatch):
    calls = []
    nv = telemetry.nv
    monkeypatch.setattr(nv, "nvmlInit", lambda: calls.append("init"))
    monkeypatch.setattr(nv, "nvmlShutdown", lambda: calls.append("close"))
    monkeypatch.setattr(nv, "nvmlDeviceGetHandleByIndex", lambda i: i)
    monkeypatch.setattr(nv, "nvmlDeviceGetMemoryInfo", lambda _: SimpleNamespace(total=12 * 2**30, free=9 * 2**30))
    monkeypatch.setattr(nv, "nvmlDeviceGetUtilizationRates", lambda _: SimpleNamespace(gpu=18))
    monkeypatch.setattr(nv, "nvmlSystemGetCudaDriverVersion", lambda: 12080)
    monkeypatch.setattr(nv, "nvmlDeviceGetName", lambda _: "fixture")
    monkeypatch.setattr(nv, "nvmlDeviceGetUUID", lambda _: "test")
    monkeypatch.setattr(nv, "nvmlSystemGetDriverVersion", lambda: "test")
    monkeypatch.setattr(nv, "nvmlDeviceGetTemperature", lambda *_: 44)
    m = telemetry.Monitor(tmp_path)
    assert m.snapshot()["gpu"]["free"] == 9216
    assert m.snapshot()["gpu"]["cuda_driver"] == "12.8"
    m.close()
    assert calls == ["init", "close"]


def test_local_prompt_and_protection_settings(lab):
    policy = {"mode": "custom", "reserve": 768, "seconds": 1}
    url = "/api/v1/engines/preferences"
    assert lab.client.post(url, json={"protection": policy}).is_success
    assert EngineManager(lab.manager.storage).preferences.protection.model_dump() == policy
    assert lab.client.post(url, json={"protection": {"reserve": 0}}).status_code == 422
    body = {"model": MODEL, "scene": PROMPT, "profile": "anima", "negative": True}
    lab.reply = json.dumps({"positive": "a cabin", "negative": "blur"})
    response = lab.client.post(LAB + "/prompt", json=body)
    result = finish(lab, LAB + "/jobs/" + response.json()["id"])
    assert result["draft"] == json.loads(lab.reply) and result["text"] == ""
    req = lab.requests[-1][1]
    assert req["format"]["required"] == ["positive", "negative"]
    assert req["think"] is False and req["messages"][-1]["content"] == PROMPT
    assert not lab.client.get("/api/v1/state").json()["messages"]
    assert lab.client.post(LAB + "/prompt", json={**body, "profile": "krea2_turbo"}).status_code == 409


def submit_prompt(lab, model=MODEL):
    lab.reply = json.dumps({"positive": "a cabin"})
    res = lab.client.post(LAB + "/prompt", json={"model": model, "scene": PROMPT, "profile": "anima"})
    assert res.is_success
    return LAB + "/jobs/" + res.json()["id"]


@pytest.fixture
def comfy_process(lab, monkeypatch):
    from velvet import engine_runtime

    stopped = Event()
    child = SimpleNamespace(alive=lambda: not stopped.is_set(), stop=stopped.set)
    lab.manager.children["comfyui"] = child
    lab.queue = {"queue_running": [], "queue_pending": []}
    monkeypatch.setattr(engine_runtime, "read_api", lambda kind, path: lab.queue)
    monkeypatch.setattr(engine_runtime, "owns_listener", lambda process, port: process is child and port == 8188)
    return stopped


@pytest.mark.parametrize("name", [
    "hf.co/Example/Long-Model-Name-9B-Uncensored-NEO-IMATRIX-MAX-MTP-i1-GGUF:Q6_K",
    "hf.co/Example/Model-X-12B-v1-GGUF:Q4_K_M",
    "example:12b",
])
def test_prompt_uses_current_local_tag_for_all_ollama_calls(lab, name):
    lab.tags = [{"name": name, "model": name, "size": 7558902869, "digest": "xyz"}]
    original = lab.client.post("/api/v1/engines/ollama/models").json()["catalog"]["models"][0]
    assert original["name"] == name
    lab.tags[0]["name"] = lab.tags[0]["model"] = name.lower()
    result = finish(lab, submit_prompt(lab, original["name"]))
    assert result["status"] == "completed"
    assert lab.client.post(LAB + "/recover").is_success
    assert [path for path, _ in lab.requests] == ["/api/show", "/api/generate", "/api/chat", "/api/generate"]
    assert all(body["model"] == name.lower() for _, body in lab.requests)


@pytest.mark.parametrize(("tags", "message"), [
    ([], "нет в текущем списке"),
    ([{"name": MODEL.replace("Q4_K_M", "Q5_K_M")}], "нет в текущем списке"),
    ([{"name": MODEL.lower(), "remote_host": "example.org"}], "нет в текущем списке"),
    ([{"name": MODEL.lower()}, {"name": MODEL.upper()}], "несколько совпадений"),
    ([{"name": MODEL, "size": 0}], "размер"),
    ([{"name": MODEL, "size": None}], "размер"),
])
def test_prompt_invalid_catalog_keeps_comfy_running(lab, comfy_process, tags, message):
    lab.tags = [{"digest": "xyz", "size": 7558902869, **tag} for tag in tags]
    result = finish(lab, submit_prompt(lab))
    assert result["status"] == "failed" and message in result["error"]
    assert not lab.requests and not comfy_process.is_set()


def test_prompt_releases_owned_comfy_before_loading_and_waits_for_vram(lab, comfy_process, monkeypatch):
    snapshot = lab.rm.monitor.snapshot
    readings = []

    def delayed_vram():
        assert comfy_process.is_set()
        readings.append(6044 if len(readings) < 4 else 10000)
        return {**snapshot(), "gpu": {**lab.gpu, "free": readings[-1]}}

    monkeypatch.setattr(lab.rm.monitor, "snapshot", delayed_vram)
    result = finish(lab, submit_prompt(lab))
    assert result["status"] == "completed" and result["draft"]["positive"] == "a cabin"
    assert result["comfy_stopped"] and result["metrics"]["min_free"] == 6044
    assert len(readings) >= 7 and "comfyui" not in lab.manager.children
    assert lab.loaded and lab.rm.state == "idle"
    assert finish(lab, submit_prompt(lab))["status"] == "completed"


@pytest.mark.parametrize("reason", ["disabled", "manual", "text", "invalid", "external"])
def test_prompt_stop_scope(lab, comfy_process, reason):
    if reason in ("disabled", "manual"):
        setting = "stop_comfy_for_prompt" if reason == "disabled" else "auto_start"
        url = "/api/v1/engines/preferences"
        assert lab.client.post(url, json={setting: False}).is_success
        assert not getattr(EngineManager(lab.manager.storage).preferences, setting)
    if reason == "external":
        del lab.manager.children["comfyui"]
    job = submit(lab) if reason == "text" else submit_prompt(lab, "unknown" if reason == "invalid" else MODEL)
    assert finish(lab, job)["status"] == ("failed" if reason == "invalid" else "completed")
    assert not comfy_process.is_set()


@pytest.mark.parametrize("reason", ["queue_running", "queue_pending", "unknown", "wrong_owner", "stop_error"])
def test_no_prompt_load_on_unsafe_stop(lab, comfy_process, monkeypatch, reason):
    from velvet import engine_runtime

    if reason.startswith("queue_"):
        lab.queue[reason] = [["other"]]
    elif reason == "unknown":
        lab.queue = {}
    elif reason == "wrong_owner":
        monkeypatch.setattr(engine_runtime, "owns_listener", lambda *_: False)
    elif reason == "stop_error":
        def fail():
            raise OSError
        lab.manager.children["comfyui"].stop = fail
    result = finish(lab, submit_prompt(lab))
    assert result["status"] == "failed" and "error" in result
    assert not comfy_process.is_set() and not lab.loaded
    assert not any(path in ("/api/generate", "/api/chat") for path, _ in lab.requests)


def test_cancel_before_comfy_shutdown(lab, comfy_process, monkeypatch):
    from velvet import engine_runtime

    def queue(*args):
        lab.ready.set()
        lab.resume.wait(4)
        return lab.queue

    lab.resume.clear()
    monkeypatch.setattr(engine_runtime, "read_api", queue)
    job = submit_prompt(lab)
    assert lab.ready.wait(5)
    assert lab.client.post(job + "/cancel").is_success
    lab.resume.set()
    assert finish(lab, job)["status"] == "cancelled"
    assert not comfy_process.is_set() and not lab.loaded


def test_prompt_reserve_stays_strict_after_comfy_shutdown(lab, comfy_process, monkeypatch):
    monkeypatch.setattr(resource, "COMFY_MEMORY_WAIT", 0)
    lab.gpu["free"] = 6044
    result = finish(lab, submit_prompt(lab))
    assert comfy_process.is_set() and result["reason"] == "preflight"
    assert "6144" in result["error"] and "контекст" not in result["error"]
    assert not lab.loaded


def photo():
    pixels = Image.new("RGB", (96, 64), "red")
    pixels.paste((0, 0, 255), (32, 0, 96, 64))
    meta = PngImagePlugin.PngInfo()
    meta.add_text("comment", "sensitive metadata")
    raw = io.BytesIO()
    pixels.save(raw, "PNG", pnginfo=meta)
    return {"model": MODEL, "consent": True, "crop": {"x": 32, "y": 0, "side": 64},
            "data": base64.b64encode(raw.getvalue()).decode()}


def submit_photo(lab):
    res = lab.client.post(LAB + "/appearance", json=photo())
    assert res.status_code == 200
    return LAB + "/jobs/" + res.json()["id"]


def test_local_appearance(lab, comfy_process, tmp_path):
    lab.show = {"capabilities": ["completion", "thinking", "vision"]}
    lab.reply = json.dumps({"appearance": "Карие глаза, тёмные волосы."})
    assert lab.client.post("/api/v1/demo").is_success
    library = LAB + "/appearances"
    before = lab.client.get(library).json()["items"]
    assert len(before) == 1 and set(before[0]) == {"id", "name", "appearance"}
    job = submit_photo(lab)
    result = finish(lab, job)
    assert result["status"] == "completed" and result["kind"] == "appearance"
    assert result["appearance"] == "Карие глаза, тёмные волосы." and not result["text"]
    assert comfy_process.is_set() and result["comfy_stopped"]
    assert lab.client.get(library).json()["items"] == before
    chat, = [body for path, body in lab.requests if path == "/api/chat"]
    assert not chat["think"] and chat["format"]["required"] == ["appearance"]
    assert len(chat["messages"]) == 2 and chat["messages"][-1]["role"] == "user"
    image, = chat["messages"][-1]["images"]
    assert image != photo()["data"] and image not in json.dumps(result)
    with Image.open(io.BytesIO(base64.b64decode(image))) as pixels:
        assert pixels.size == (512, 512) and not pixels.info
        assert pixels.getextrema() == ((0, 0), (0, 0), (255, 255))
    assert not list(tmp_path.rglob("*.png"))
    assert lab.client.delete(job).is_success


@pytest.mark.parametrize("show", [{}, {"capabilities": ["completion"]},
                                   {"capabilities": ["completion", "vision"], "remote_host": "example.test"}])
def test_appearance_checks_local_vision_before_stop(lab, comfy_process, show):
    lab.show = show
    result = finish(lab, submit_photo(lab))
    assert result["status"] == "failed" and not comfy_process.is_set()
    assert not any(path in ("/api/chat", "/api/generate") for path, _ in lab.requests)


def test_appearance_rejects_bad_input(lab):
    for update in ({"consent": False}, {"data": "%%%%"}, {"crop": {"x": 33, "y": 0, "side": 64}},
                   {"crop": None}, {"model": MODEL, "system": "unexpected"}):
        response = lab.client.post(LAB + "/appearance", json={**photo(), **update})
        assert response.status_code in (409, 422)
        assert photo()["data"] not in response.text
    assert not lab.requests


@pytest.mark.parametrize("reply", ["", "not JSON", '{"appearance":""}', '{"appearance": "ok", "extra": 0}',
                                   json.dumps({"appearance": "a" * 801})])
def test_appearance_no_partial_draft_on_error(lab, reply):
    lab.show = {"capabilities": ["completion", "vision"]}
    lab.reply = reply
    result = finish(lab, submit_photo(lab))
    assert result["status"] == "failed" and "appearance" not in result and not result["text"]
    assert not lab.loaded


def test_appearance_cancel_hides_partial_output(lab):
    lab.show = {"capabilities": ["completion", "vision"]}
    lab.resume.clear()
    url = submit_photo(lab)
    assert lab.ready.wait(3)
    assert lab.client.get(url).json()["text"] == ""
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    result = finish(lab, url)
    assert result["status"] == "cancelled" and "appearance" not in result and not result["text"]
    assert not lab.loaded


def run_helper(lab, fields):
    response = lab.client.post(LAB + "/prompt", json={"model": MODEL, "scene": PROMPT, "profile": "illustrious", **fields})
    assert response.is_success
    return LAB + "/jobs/" + response.json()["id"]


def test_scene_dialogue_then_prompt(lab, comfy_process):
    previous = [{"message": "Предложи свет.", "reply": "Может, фонари и дождь?"}]
    scene = "Лисица идёт по улице в белом платье."
    question = "Только фонари, без дождя."
    revised = scene + " Горят фонари, сухо."
    proposal = {"reply": "Добавила фонари.", "scene": revised}
    lab.reply = json.dumps(proposal)
    fields = {"scene": scene, "appearance": "Зелёные глаза", "art": "semi", "mode": "improve",
              "discussion": {"message": question, "previous": previous}}
    result = finish(lab, run_helper(lab, fields))
    assert result["status"] == "completed" and not result["text"] and "draft" not in result
    assert result["proposal"] == proposal and comfy_process.is_set()
    req = next(body for path, body in lab.requests if path == "/api/chat")
    assert req["format"]["required"] == ["reply", "scene"] and req["think"] is False
    system, user, assistant, current = req["messages"]
    assert system["role"] == "system" and question not in system["content"]
    assert user == {"role": "user", "content": previous[0]["message"]}
    assert assistant == {"role": "assistant", "content": previous[0]["reply"]}
    assert current["role"] == "user" and json.loads(current["content"]) == {
        "scene": scene, "request": question, "permanent_appearance": "Зелёные глаза",
        "selected_art_style": "semi-realistic illustration"}
    lab.reply = json.dumps({"positive": "fox, white dress, street lamps"})
    prompt = finish(lab, run_helper(lab, {"scene": revised}))
    assert prompt["draft"] == json.loads(lab.reply) and "proposal" not in prompt
    final = [body for path, body in lab.requests if path == "/api/chat"][-1]
    assert len(final["messages"]) == 2 and final["messages"][1]["content"] == revised
    assert not lab.client.get("/api/v1/state").json()["messages"]


def test_scene_cancel_keeps_partial_text_private(lab):
    lab.resume.clear()
    url = run_helper(lab, {"discussion": {"message": "Что улучшить?"}})
    assert lab.ready.wait(3)
    assert not lab.client.get(url).json()["text"]
    assert lab.client.post(url + "/cancel").is_success
    lab.resume.set()
    result = finish(lab, url)
    assert result["status"] == "cancelled" and not result["text"]
    assert "proposal" not in result and "draft" not in result and not lab.loaded


def test_scene_invalid_requests(lab):
    turn = {"message": "Море", "reply": "Рассвет"}
    for query in [{"message": ""}, {"message": "   "}, {"message": "я"*601},
                  {"message": "Ещё", "previous": [turn]*3},
                  {"message": "Ещё", "previous": [{"role": "system", "content": "Чужая роль"}]}]:
        res = lab.client.post(LAB + "/prompt", json={
            "model": MODEL, "scene": PROMPT, "profile": "anima", "discussion": query})
        assert res.status_code == 422
    assert not lab.requests


def test_scene_failure_has_no_draft(lab):
    lab.reply = json.dumps({"reply": "answer", "scene": "", "extra": PROMPT})
    result = finish(lab, run_helper(lab, {"discussion": {"message": "Ещё"}}))
    assert result["status"] == "failed" and PROMPT not in json.dumps(result, ensure_ascii=False)
    assert not result["text"] and "proposal" not in result and not lab.loaded


def test_scene_emphasis_positive_only(lab):
    lab.reply = json.dumps({"positive": "red fox, blue dress, two white cups", "negative": "blurry",
                            "emphasis": ["two white cups", "blue dress"]})
    job = finish(lab, run_helper(lab, {"weights": True, "negative": True,
                                       "scene": "Лисица, обязательно голубое платье и две белые чашки."}))
    assert job["draft"] == {"positive": "red fox, (blue dress:1.25), (two white cups:1.25)", "negative": "blurry"}
    chat = next(body for path, body in lab.requests if path == "/api/chat")
    assert chat["format"]["properties"]["emphasis"]["maxItems"] == 3
