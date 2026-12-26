import json
import os
import sqlite3
import subprocess
import sys
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient

from velvet import engine_windows, maintenance, recovery, support
from velvet.app import create_app
from velvet.db import open_database, put
from velvet.engine_archive import EngineError
from velvet.storage import (
    DATABASE, MissingDatabase, StorageError, desktop_lease, prepare_desktop, verify_database,
)


@pytest.fixture
def layout(tmp_path, monkeypatch):
    core = tmp_path / "Новый Velvet" / "Core"
    core.mkdir(parents=True)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "Профиль"))
    monkeypatch.delenv("VELVET_DATA_DIR", raising=False)
    return prepare_desktop(core, support.control_home())


def test_private_bundle_partial_failures_and_clear(layout, monkeypatch):
    folder = layout.folder("logs")
    secret = "PRIVATE_FIXTURE"
    (folder / "server.log").write_text(secret)
    (folder / "velvet-20200101.log").write_text("expired")
    (folder / "other.zip").write_bytes(b"saved")
    monkeypatch.setenv("GH_TOKEN", secret)
    monkeypatch.setattr(support, "gpu_status", lambda: {"available": False, "reason": secret})

    def probe(kind):
        if kind == "ollama":
            raise EngineError(secret)
        return "0.47.0"

    monkeypatch.setattr(support, "probe_api", probe)
    with TestClient(create_app(storage=layout), base_url="http://127.0.0.1") as client:
        assert client.post("/api/v1/desktop/logs/collect").status_code == 401
        client.post("/api/v1/session")
        assert client.post("/api/v1/desktop/frontend/exception", json={"prompt": secret}).is_success
        assert client.post("/api/v1/desktop/frontend/" + secret).status_code == 422
        assert client.post("/api/v1/desktop/logs/collect", headers={"origin": "http://example.org"}).status_code == 403
    support.record(layout, "frontend", secret)
    log, = folder.glob("velvet-*.log")
    with log.open("ab") as output:
        output.write(f"2026-01-01T10:00:00Z frontend exception {secret}\n".encode())
        output.write(b"\xff\xfe\n")
    collected = support.collect(layout)
    with ZipFile(collected) as archive:
        assert archive.testzip() is None
        assert set(archive.namelist()) == {"summary.txt", "hardware.json", "system.json", "errors.log"} | {
            f"{k}.log" for k in support.EVENTS}
        for name in archive.namelist():
            content = archive.read(name).decode()
            assert secret not in content and "Профиль" not in content and "Новый Velvet" not in content
        assert "frontend exception error" in archive.read("errors.log").decode()
        assert "0.47.0" in archive.read("comfyui.log").decode()
        assert "недоступен" in archive.read("ollama.log").decode()
    support.manage_logs(layout, "clear")
    assert collected.exists() and not log.exists()
    assert (folder / "server.log").read_text() == secret and (folder / "other.zip").read_bytes() == b"saved"


def test_journal_limit_and_explorer(layout, monkeypatch):
    folder = layout.folder("logs")
    monkeypatch.setattr(support, "DAILY_LIMIT", 80)
    for _ in range(10):
        support.record(layout, "storage", "check")
    assert 0 < sum(p.stat().st_size for p in folder.iterdir()) <= 80
    monkeypatch.setenv("SystemRoot", str(layout.root))
    selected = []
    archive = folder / "example.zip"
    monkeypatch.setattr(support, "collect", lambda _: archive)
    monkeypatch.setattr(subprocess, "Popen", selected.append)
    assert archive.name in support.manage_logs(layout, "collect")
    assert selected[0][1:] == ["/select,", str(archive)]


@pytest.mark.skipif(os.name == "nt", reason="Windows symlinks require special privileges")
def test_linked_log_ignored(layout, tmp_path):
    other = tmp_path / "other"
    other.write_text("private")
    linked = layout.folder("logs") / datetime.now(timezone.utc).strftime("velvet-%Y%m%d.log")
    linked.symlink_to(other)
    support.record(layout, "storage", "check")
    support.manage_logs(layout, "clear")
    assert linked.is_symlink() and other.read_text() == "private"


def test_missing_database_startup_protocol_and_new(layout):
    core = layout.folder("core")
    target = layout.folder("data") / DATABASE
    target.unlink()
    process = subprocess.run([sys.executable, "-m", "velvet", "--desktop-core", str(core)],
                             capture_output=True, timeout=30,
                             env={**os.environ, "PYTHONIOENCODING": "cp1251"})
    assert process.returncode == 1
    message = json.loads(process.stdout.decode("ascii").split("VELVET_STORAGE_ERROR=")[1])
    assert message["missing"] and "Сохранённая база" in message["message"]
    assert not target.exists()
    with desktop_lease(support.control_home()):
        assert "другом процессе" in maintenance.maintenance(core, "new")
    assert not target.exists()
    assert "подготовлена" in maintenance.maintenance(core, "new")
    verify_database(target)
    assert prepare_desktop(core, support.control_home()) == layout
    original = target.read_bytes()
    assert "уже есть" in maintenance.maintenance(core, "new")
    assert target.read_bytes() == original


@pytest.mark.parametrize("action", ["find", "restore"])
def test_restore_preserves_source_and_history(layout, action, tmp_path, monkeypatch):
    folder = tmp_path / "Прежний Velvet" / "Data"
    source = folder / DATABASE
    engine = open_database(folder)
    with engine.begin() as writer:
        put(writer, "messages", {"id": "test", "content": "Текст для проверки"})
    engine.dispose()
    before = source.read_bytes()
    monkeypatch.setattr(engine_windows, "choose", lambda mode: folder.parent if mode == "directory" else source)
    target = layout.folder("data") / DATABASE
    target.unlink()
    assert recovery.recover(layout.folder("core"), support.control_home(), action)
    assert before == source.read_bytes()
    with closing(sqlite3.connect(target)) as db:
        assert json.loads(db.execute("SELECT data FROM messages").fetchone()[0])["id"] == "test"


def test_refuse_foreign_database_cancel_and_conflicts(layout, tmp_path, monkeypatch):
    target = layout.folder("data") / DATABASE
    core = layout.folder("core")
    target.unlink()
    monkeypatch.setattr(engine_windows, "choose", lambda mode: None)
    assert "отменён" in maintenance.maintenance(core, "restore")
    foreign = tmp_path / "not-velvet.sqlite3"
    with closing(sqlite3.connect(foreign)) as db:
        db.execute("CREATE TABLE unrelated(a INTEGER)")
    monkeypatch.setattr(engine_windows, "choose", lambda mode: foreign)
    assert "совместимой" in maintenance.maintenance(core, "restore")
    foreign.write_bytes(b"damaged")
    assert "не выполнено" in maintenance.maintenance(core, "restore")
    assert not target.exists()
    with pytest.raises(MissingDatabase):
        prepare_desktop(core, support.control_home())
    target.with_name(DATABASE + "-wal").write_bytes(b"wal")
    with pytest.raises(StorageError, match="служебные"):
        recovery.recover(core, support.control_home(), "new")
    assert not target.exists()
    assert not list(layout.root.glob(".velvet-recovery-*"))


def test_ollama_file_version_fallback(tmp_path, monkeypatch):
    exe = Path(tmp_path) / "ollama.exe"
    monkeypatch.setattr(engine_windows, "installed_ollama", lambda: {tmp_path: None})
    monkeypatch.setattr(engine_windows, "powershell", lambda *_: "0.0.0.0\ninvalid\nv0.40.21")
    assert engine_windows.ollama_version(exe) == "0.40.21"
    monkeypatch.setattr(engine_windows, "powershell", lambda *_: "")
    assert engine_windows.ollama_version(exe) is None
