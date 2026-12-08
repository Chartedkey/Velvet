import os
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event
from types import SimpleNamespace
from urllib.error import URLError

import pytest
from fastapi.testclient import TestClient
from py7zr import SevenZipFile
from ruamel.yaml import YAML

from velvet import engine_archive, engines
from velvet.app import create_app
from velvet.engine_archive import Cancelled, EngineError, member_path
from velvet.engines import EngineSetup
from velvet.storage import Storage


@pytest.fixture
def seven_zip(monkeypatch):
    command = os.getenv("VELVET_TEST_7ZIP") or shutil.which("7zz") or shutil.which("7z")
    assert command, "Install 7-Zip or set VELVET_TEST_7ZIP to run the archive tests."
    monkeypatch.setattr(engine_archive, "decoder", lambda: command)
    return command


@pytest.fixture
def manager(tmp_path, monkeypatch, seven_zip):
    root = tmp_path / "Папка Velvet"
    root.mkdir()
    layout = Storage(root.resolve())
    for key in ("data", "engines", "models", "backups"):
        layout.folder(key).mkdir()
    result = EngineSetup(layout)
    for kind in engines.NAMES:
        result.target(kind).mkdir()
    monkeypatch.setattr(engines.windows, "installed_ollama", lambda: {})
    monkeypatch.setattr(engines.shutil, "which", lambda _: None)
    monkeypatch.setattr(engines.windows, "ollama_version", lambda _: "0.9.4")
    return result


def make_portable(tmp_path, extras=None):
    package = tmp_path / "Архив ComfyUI.7z"
    with SevenZipFile(package, "w") as archive:
        for name, content in {
            "ComfyUI/main.py": "pass\n", "ComfyUI/comfyui_version.py": '__version__ = "0.4.0"\n',
            "python_embeded/python.exe": "fixture", "run_nvidia_gpu.bat": "fixture",
            "ComfyUI/extra_model_paths.yaml": "# Keep this comment\nowner:\n  base_path: 'D:/My models'\n  vae: vae\n",
            **(extras or {}),
        }.items():
            archive.writestr(content, "ComfyUI_windows_portable/" + name)
    return package


def scratch(manager):
    return list(manager.storage.folder("engines").glob(".velvet-comfyui-import-*"))


def test_ollama_installs_with_fixed_args_and_models(manager, tmp_path, monkeypatch):
    package = tmp_path / "Пакет Ollama" / "OllamaSetup.exe"
    package.parent.mkdir()
    package.touch()
    target = manager.target("ollama")
    monkeypatch.setattr(engines.windows, "choose", lambda mode: package if mode == "ollama" else None)
    monkeypatch.setattr(engines.windows, "powershell", lambda *args: "Ollama Inc.")
    monkeypatch.setattr(engines, "check_space", lambda *_: None)
    model_dirs = []
    monkeypatch.setattr(engines.windows, "set_ollama_models", model_dirs.append)

    def installer(args, *, cwd):
        assert args == [str(package), f"/DIR={target}", "/NORESTART"]
        assert cwd == target
        (target / "ollama.exe").touch()
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(engines.windows.subprocess, "run", installer)
    result = manager.run("ollama", "install")
    assert "запустите его снова" in result["message"]
    assert model_dirs == [manager.storage.folder("models") / "LLM"]
    assert manager.status()["engines"]["ollama"]["version"] == "0.9.4"
    assert package.exists()


def test_ollama_discovers_local_installation(manager, tmp_path, monkeypatch):
    external = tmp_path / "Программы" / "Ollama"
    external.mkdir(parents=True)
    (external / "ollama.exe").touch()
    monkeypatch.setattr(engines.windows, "installed_ollama", lambda: {external: "0.9.4"})
    monkeypatch.setattr(engines.windows, "set_ollama_models", lambda _: None)
    assert manager.status()["engines"]["ollama"]["status"] == "detected"
    manager.run("ollama", "discover")
    assert EngineSetup(manager.storage).status()["engines"]["ollama"]["path"] == str(external)
    assert not list(manager.target("ollama").iterdir())


def test_untrusted_ollama_setup_is_not_run(tmp_path, monkeypatch):
    monkeypatch.setattr(engines.windows, "powershell", lambda *args: "Other Publisher")
    monkeypatch.setattr(engines.windows.subprocess, "run", lambda *args, **kwargs: pytest.fail("unexpected launch"))
    with pytest.raises(EngineError, match="Подлинность"):
        engines.windows.run_ollama_setup(tmp_path / "OllamaSetup.exe", tmp_path)


def test_comfyui_install_preserves_config_and_archive(manager, tmp_path, monkeypatch):
    package = make_portable(tmp_path)
    monkeypatch.setattr(engines.windows, "choose", lambda _: package)
    assert "подключён" in manager.run("comfyui", "install")["message"]
    status = manager.status()["engines"]["comfyui"]
    assert status["status"] == "connected" and status["version"] == "0.4.0"
    target = manager.target("comfyui")
    yaml_file = target / "ComfyUI/extra_model_paths.yaml"
    config = YAML(typ="safe").load(yaml_file)
    assert config["owner"]["base_path"] == "D:/My models"
    assert config["velvet_shared_models"] == {
        "base_path": str(manager.storage.folder("models")), **engines.MODEL_FOLDERS,
    }
    assert all((manager.storage.folder("models") / name).is_dir() for name in engines.MODEL_FOLDERS.values())
    assert "# Keep this comment" in yaml_file.read_text(encoding="utf-8")
    backups = list(manager.storage.folder("backups").glob("comfyui-*.yaml"))
    assert len(backups) == 1 and b"velvet_shared_models" not in backups[0].read_bytes()
    assert not scratch(manager) and package.is_file()
    with pytest.raises(EngineError, match="уже содержит"):
        manager.run("comfyui", "install")


def test_official_bcj2_filter_preserves_archive_member_order(manager, tmp_path, seven_zip, monkeypatch):
    source = tmp_path / "ComfyUI_windows_portable"
    fixture_files = {
        "ComfyUI/main.py": b"# fixture\n", "run_nvidia_gpu.bat": b"rem fixture\n",
        "python_embeded/python.exe": b"\xe8\x01\x00\x00\x00" * 1024,
        "ComfyUI/fixtures/Буква.txt": "порядок\n".encode(), "ComfyUI/fixtures/empty.txt": b"",
    }
    for relative, content in fixture_files.items():
        destination = source / relative
        destination.parent.mkdir(exist_ok=True, parents=True)
        destination.write_bytes(content)
    package = tmp_path / "Порядок файлов.7z"
    subprocess.run([seven_zip, "a", "-t7z", "-m0=lzma2", "-mf=BCJ2", "-ms=on", str(package), source.name],
                   cwd=tmp_path, check=True, capture_output=True)
    with SevenZipFile(package) as archive:
        assert any("BCJ2" in method for method in archive.archiveinfo().method_names)
    monkeypatch.setattr(engines.windows, "choose", lambda _: package)
    manager.run("comfyui", "install")
    assert {name: (manager.target("comfyui") / name).read_bytes() for name in fixture_files} == fixture_files


@pytest.mark.parametrize("name", ["../escape", "portable/../../escape", "portable\\..\\escape", "C:/escape", "/absolute",
                                  "//network/file", "PORTABLE/CON.txt", "portable/main:stream", "portable/AUX .txt",
                                  "portable/main.", "portable/PROGRA~1", "portable\x00/filename"])
def test_unsafe_windows_paths(name):
    with pytest.raises(EngineError, match="небезопасный путь"):
        member_path(name)


def test_case_collision_and_corrupted_archive(manager, tmp_path, monkeypatch):
    package = make_portable(tmp_path, {"comfyui/Main.py": "collision"})
    monkeypatch.setattr(engines.windows, "choose", lambda _: package)
    with pytest.raises(EngineError, match="конфликтующие"):
        manager.run("comfyui", "install")
    package.write_bytes(b"not a 7-Zip archive")
    with pytest.raises(EngineError, match="целостность"):
        manager.run("comfyui", "install")
    assert not scratch(manager) and not list(manager.target("comfyui").iterdir())


def test_free_space_checked_before_writes(manager, tmp_path, monkeypatch):
    package = make_portable(tmp_path)
    monkeypatch.setattr(engines.windows, "choose", lambda _: package)
    mock_usage = SimpleNamespace(free=0)
    monkeypatch.setattr(engine_archive.shutil, "disk_usage", lambda _: mock_usage)
    with pytest.raises(EngineError, match="Недостаточно места"):
        manager.run("comfyui", "install")
    assert not scratch(manager) and not list(manager.target("comfyui").iterdir())


def test_cancel_during_comfyui_extraction_removes_stage(manager, tmp_path, monkeypatch):
    package = make_portable(tmp_path)
    monkeypatch.setattr(engines.windows, "choose", lambda _: package)
    writing = Event()
    proceed = Event()
    original = engine_archive.decoded_stream

    @contextmanager
    def pause(source, cancel):
        with original(source, cancel) as stream:
            class Delayed:
                def read(self, size):
                    writing.set()
                    assert proceed.wait(5)
                    return stream.read(size)

            yield Delayed()

    monkeypatch.setattr(engine_archive, "decoded_stream", pause)
    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(manager.run, "comfyui", "install")
        assert writing.wait(5)
        try:
            with pytest.raises(EngineError, match="текущей операции"):
                manager.run("ollama", "probe")
            assert manager.status()["operation"]["cancellable"]
            manager.request_cancel()
        finally:
            proceed.set()
        with pytest.raises(Cancelled, match="отменён"):
            future.result(timeout=5)
    assert not scratch(manager) and not list(manager.target("comfyui").iterdir())
    assert not manager.is_busy() and package.exists()


def test_existing_config_is_backed_up_before_update(manager, tmp_path, monkeypatch):
    external = tmp_path / "Моя установка"
    (external / "ComfyUI").mkdir(parents=True)
    (external / "python_embeded").mkdir()
    for relative in ("ComfyUI/main.py", "python_embeded/python.exe", "run_nvidia_gpu.bat"):
        (external / relative).write_bytes(b"test")
    yaml_file = external / "ComfyUI/extra_model_paths.yaml"
    initial = b"# Existing settings\r\nowner:\r\n  vae: ./vae\r\n"
    yaml_file.write_bytes(initial)
    monkeypatch.setattr(engines.windows, "choose", lambda _: external)
    manager.run("comfyui", "attach")
    manager.run("comfyui", "attach")
    assert YAML(typ="safe").load(yaml_file)["owner"] == {"vae": "./vae"}
    assert [path.read_bytes() for path in manager.storage.folder("backups").glob("*.yaml")] == [initial]
    assert (external / "python_embeded/python.exe").exists()


def test_probe_uses_fixed_loopback_and_handles_unavailability(monkeypatch):
    def no_server(url, *, timeout):
        assert url == "http://127.0.0.1:11434/api/version" and timeout == 2
        raise URLError("offline")

    def opener(proxy_handler, redirect_handler):
        assert proxy_handler.proxies == {}
        assert redirect_handler.redirect_request(None) is None
        return SimpleNamespace(open=no_server)

    monkeypatch.setattr(engines, "build_opener", opener)
    with pytest.raises(EngineError, match="Локальный API недоступен"):
        engines.probe_api("ollama")


def test_engine_routes_require_local_session_and_windows_install(tmp_path):
    app = create_app(tmp_path)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        assert client.get("/api/v1/engines").status_code == 401
        assert client.post("/api/v1/session").status_code == 200
        assert client.get("/api/v1/engines").json() == {"enabled": False}
        assert client.post("/api/v1/engines/ollama/install").status_code == 404
        assert client.post("/api/v1/engines/ollama/exec").status_code == 422
