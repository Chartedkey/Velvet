import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from velvet import engine_catalog as catalog
from velvet import engine_runtime as runtime
from velvet import engines
from velvet.app import create_app
from velvet.engine_runtime import EngineError, EngineManager, Preferences
from velvet.storage import Storage

MODEL = "hf.co/example/local-GGUF:Q4_K_M"


@pytest.fixture
def manager(tmp_path, monkeypatch):
    storage = Storage(tmp_path.resolve())
    for name in ("data", "models", "engines"):
        storage.folder(name).mkdir()
    result = EngineManager(storage)
    for kind in engines.NAMES:
        result.target(kind).mkdir()
        result.model_dirs(kind)
    monkeypatch.setattr(engines.windows, "installed_ollama", lambda: {})
    monkeypatch.setattr(engines.windows, "EngineProcess", lambda *_: pytest.fail("unexpected launch"))
    return result


@pytest.fixture
def server(monkeypatch):
    responses = {
        "/api/version": {"version": "0.1.0"},
        "/api/tags": {"models": [
            {"name": MODEL, "digest": "xyz", "size": 700, "details": {"quantization_level": "Q4_K_M"}},
            {"name": "remote:cloud"}, {"name": "other", "remote_host": "example.org"}, {"name": "../x"},
        ]},
        "/api/ps": {"models": [{"digest": "xyz"}]},
        "/system_stats": {"system": {"comfyui_version": "0.2.0"}},
        "/models/text_encoders": ["nested\\one.safetensors", "two.safetensors", "../outside.pt"],
        "/models/vae": [],
        "/queue": {"queue_running": [], "queue_pending": []},
    }
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append(self.path)
            if self.path not in responses:
                self.send_response(302)
                self.send_header("Location", "/blocked")
                self.end_headers()
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps(responses[self.path]).encode())

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as httpd:
        for kind, route in (("ollama", "/api/version"), ("comfyui", "/system_stats")):
            monkeypatch.setitem(engines.ENDPOINTS, kind, f"http://127.0.0.1:{httpd.server_port}{route}")
        thread = Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield responses, requests
        finally:
            httpd.shutdown()
            thread.join()


def test_local_session_and_external_ollama(manager, server, tmp_path):
    responses, requests = server
    app = create_app(tmp_path)
    app.state.engine_setup = manager
    with TestClient(app, base_url="http://127.0.0.1") as client:
        prefix = "/api/v1/engines/"
        assert client.post(prefix + "ollama/models").status_code == 401
        assert client.post(prefix + "preferences", json={}).status_code == 401
        assert client.post("/api/v1/session").is_success
        assert client.post(prefix + "preferences", json={"auto_start": "yes"}).status_code == 422
        assert client.post(prefix + "preferences", json={"auto_start": False}).is_success
        assert not requests
        result = client.post(prefix + "ollama/models").json()
        assert result["catalog"] == {"skipped": 3, "models": [
            {"name": MODEL, "bytes": 700, "loaded": True, "quantization": "Q4_K_M"}
        ]}
        assert requests == ["/api/version", "/api/tags", "/api/ps"]
        assert client.post(prefix + "preferences", json={"selection": "remote:cloud"}).status_code == 409
        assert client.post(prefix + "preferences", json={"selection": MODEL}).is_success
        assert EngineManager(manager.storage).preferences.selection == MODEL
        for action in ("stop", "restart"):
            assert client.post(prefix + "ollama/" + action).status_code == 409
        del responses["/api/ps"]
        assert catalog.ollama_catalog()["models"][0]["loaded"] is None
        assert "/blocked" not in requests
        responses["/api/version"] = {}
        assert client.post(prefix + "ollama/start").status_code == 409


def test_catalog_is_read_only_and_compares_relative_names_per_group(manager, server):
    _, requests = server
    root = manager.storage.folder("models")
    nested = root / "Text_Encoders/nested"
    nested.mkdir()
    (nested / "one.safetensors").write_bytes(b"fixture")
    (nested / "ignore.txt").touch()
    (root / "VAE/one.safetensors").touch()
    offline = manager.run("comfyui", "scan")["catalog"]["groups"]
    assert not requests and all(not row["checked"] for row in offline)
    groups = {g["directory"]: g for g in manager.run("comfyui", "models")["catalog"]["groups"]}
    assert groups["Text_Encoders"]["files"] == [
        {"name": "nested/one.safetensors", "bytes": 7, "visible": True},
        {"name": "two.safetensors", "bytes": None, "visible": True},
    ]
    assert groups["VAE"]["files"] == [{"name": "one.safetensors", "bytes": 0, "visible": False}]
    assert not groups["Checkpoints"]["checked"] and "/blocked" not in requests
    with pytest.raises(EngineError):
        catalog.read_api("comfyui", "/prompt")


@pytest.mark.skipif(os.name == "nt", reason="symlink privileges")
def test_skip_directory_and_file_links(manager):
    root = manager.storage.folder("models")
    (root / "VAE/sample.pt").touch()
    directory = root / "Checkpoints"
    (directory / "outside").symlink_to(root / "VAE")
    (directory / "link.pt").symlink_to(root / "VAE/sample.pt")
    assert catalog.local_files(directory) == ({}, True)


def test_invalid_preferences_disable_automatic_startup(manager):
    manager.preferences_path.write_text('{"auto_start": "yes"}', encoding="utf-8")
    assert not EngineManager(manager.storage).preferences.auto_start


def test_fixed_launch_arguments(manager, monkeypatch):
    ollama, comfy = (manager.target(key) for key in ("ollama", "comfyui"))
    (ollama / "ollama.exe").touch()
    for name in ("python_embeded/python.exe", "ComfyUI/main.py", "run_nvidia_gpu.bat"):
        file = comfy / name
        file.parent.mkdir(exist_ok=True)
        file.write_bytes(b"fixture")
    monkeypatch.setattr(manager, "settings", lambda: {k: {"path": str(manager.target(k))} for k in engines.NAMES})
    monkeypatch.setenv("OLLAMA_HOST", "0.0.0.0")
    monkeypatch.setenv("VELVET_SECRET", "fixture")
    argv, cwd, env = runtime.launch_spec(manager, "ollama")
    assert argv == [str(ollama / "ollama.exe"), "serve"] and cwd == ollama
    assert env["OLLAMA_HOST"] == "127.0.0.1:11434" and env["OLLAMA_NO_CLOUD"] == "1"
    assert env["OLLAMA_MODELS"] == str(manager.storage.folder("models") / "LLM")
    assert "VELVET_SECRET" not in env
    argv, cwd, env = runtime.launch_spec(manager, "comfyui")
    assert {"--gpu-only", "--cache-none", "--disable-metadata"} <= set(argv)
    assert argv[argv.index("--input-directory") + 1] == str(manager.storage.root / "Tests" / "ComfyInput")
    balanced = runtime.launch_spec(manager, "comfyui", allow_ram=True)[0]
    assert "--gpu-only" not in balanced
    assert "--disable-dynamic-vram" not in argv + balanced
    economical = runtime.launch_spec(manager, "comfyui", allow_ram=True, conserve=True)[0]
    assert "--disable-dynamic-vram" in economical
    assert economical[economical.index("--reserve-vram") + 1] == "1.5" and "--gpu-only" not in economical
    tight = runtime.launch_spec(manager, "comfyui", allow_ram=True, conserve=True, target=2560)[0]
    assert tight[tight.index("--reserve-vram") + 1] == "2.5" and "--gpu-only" not in tight
    assert cwd == comfy and argv[0] == str(comfy / "python_embeded/python.exe")
    assert argv[3:7] == ["--listen", "127.0.0.1", "--port", "8188"]
    assert {"--disable-auto-launch", "--disable-all-custom-nodes", "--disable-api-nodes"} <= set(argv)


class Child:
    stopped = False

    def alive(self):
        return not self.stopped

    def stop(self):
        self.stopped = True


def test_queue_and_exit_policy(manager, server):
    responses, _ = server
    child = manager.children["comfyui"] = Child()
    for busy in ({}, {"queue_pending": [1], "queue_running": []}):
        responses["/queue"] = busy
        with pytest.raises(EngineError, match="очеред"):
            manager.run("comfyui", "stop")
        assert child.alive()
    with pytest.raises(EngineError):
        manager.save(Preferences(stop_on_exit=False))
    responses["/queue"] = {"queue_pending": [], "queue_running": []}
    manager.run("comfyui", "stop")
    assert not child.alive()
    child = manager.children["ollama"] = Child()
    manager.close()
    assert not child.alive()
    manager.save(Preferences(stop_on_exit=False))
    child = manager.children["ollama"] = Child()
    manager.close()
    assert child.alive()


@pytest.mark.parametrize("scenario", ["timeout", "race", "success"])
def test_launch_ownership(manager, monkeypatch, scenario):
    child = Child()
    busy = iter([False, False, True])
    monkeypatch.setattr(runtime, "port_busy", lambda _: next(busy))
    manager.save(Preferences(auto_start=False))
    with pytest.raises(EngineError, match="Автозапуск"):
        manager.run("ollama", "models")
    monkeypatch.setattr(runtime, "launch_spec", lambda *_: ([], None, {}))
    monkeypatch.setattr(runtime.windows, "EngineProcess", lambda *_: child)
    monkeypatch.setattr(runtime, "probe_api", lambda _: "1.0")
    monkeypatch.setattr(runtime, "owns_listener", lambda *_: scenario == "success")
    clock = iter([0, 100 if scenario == "timeout" else 1])
    monkeypatch.setattr(runtime, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    if scenario == "success":
        assert manager.run("ollama", "start")["version"] == "1.0"
        assert manager.owned("ollama")
        manager.run("ollama", "stop")
    else:
        with pytest.raises(EngineError, match="90|другому"):
            manager.run("ollama", "start")
    assert child.stopped and not manager.children


@pytest.mark.skipif(os.name != "nt", reason="Windows job objects")
def test_windows_job(tmp_path):
    code = ("import socket,time,pathlib; s=socket.socket(); s.bind(('127.0.0.1', 0)); s.listen(); "
            "pathlib.Path('port').write_text(str(s.getsockname()[1])); time.sleep(60)")
    child = runtime.windows.EngineProcess([sys._base_executable, "-c", code], tmp_path, dict(os.environ), True)
    try:
        for _ in range(100):
            if (tmp_path / "port").exists() and (tmp_path / "port").stat().st_size:
                break
            time.sleep(0.1)
        assert child.alive()
        assert runtime.owns_listener(child, int((tmp_path / "port").read_text()))
    finally:
        child.stop()
    assert not child.alive()


def test_lora_temporary_paths_for_existing_installation(manager):
    from pathlib import Path
    from velvet.ai_lab import loras

    folder = manager.storage.folder("models") / "LoRA"
    assert loras.catalog(manager.storage)["files"] == []
    assert folder.is_dir()
    with loras.paths(manager.storage) as args:
        assert args[0] == "--extra-model-paths-config"
        config = Path(args[1])
        assert json.loads(config.read_text()) == {"velvet_lora": {"loras": str(folder), "is_default": True}}
    assert not config.exists()
