import sqlite3
from contextlib import closing

import pytest
from fastapi.testclient import TestClient

from velvet.app import create_app
from velvet.db import open_database, put
from velvet.demo import DEMO
from velvet.desktop_control import UpdateGate
from velvet.storage import (
    DATABASE, DIRECTORIES, StorageError, desktop_lease, load_pointer, prepare_desktop,
    verify_database,
)


def test_clean_layout_reopen_and_loss(tmp_path):
    home = tmp_path / "Локальные данные" / "Velvet"
    core = tmp_path / "Выбранная папка" / "Velvet" / "Core"
    core.mkdir(parents=True)
    layout = prepare_desktop(core, home)
    assert layout == load_pointer(home) == prepare_desktop(core, home)
    assert all(layout.folder(key).is_dir() for key in DIRECTORIES)
    assert (layout.folder("engines") / "Ollama").is_dir()
    assert (layout.folder("engines") / "ComfyUI").is_dir()
    database = layout.folder("data") / DATABASE
    verify_database(database)
    database.unlink()
    with pytest.raises(StorageError, match="база"):
        prepare_desktop(core, home)
    assert not database.exists()


def test_migration_wal_contents_config_and_personas(tmp_path):
    home = tmp_path / "old" / "Velvet"
    engine = open_database(home / "data")
    (home / "config").mkdir()
    (home / "config" / "presets.user.json").write_text('{"active":"default"}', encoding="utf-8")
    (home / "personas").mkdir()
    (home / "personas" / "local.json").write_text('{"name":"Мира"}', encoding="utf-8")
    (home / "workflows").mkdir()
    (home / "workflows" / "local.json").write_text('{"нейтральный":"граф"}', encoding="utf-8")
    core = tmp_path / "new root" / "Core"
    core.mkdir(parents=True)

    with engine.connect() as keep_wal_open:
        put(keep_wal_open, "character", {**DEMO.model_dump(exclude={"confirmed"}),
                                       "id": "active", "version": 1, "demo": True})
        put(keep_wal_open, "messages", {"id": "message", "role": "user", "content": "Мой текст"})
        put(keep_wal_open, "settings", {"id": "local", "panel": False, "profile": "balanced", "hardware": "auto"})
        keep_wal_open.commit()
        layout = prepare_desktop(core, home)

    engine.dispose()
    backup, = layout.folder("backups").glob("migration-*.sqlite3")
    verify_database(backup)
    assert (home / "data" / DATABASE).is_file()
    assert (layout.folder("data") / "personas" / "local.json").exists()
    assert (layout.folder("data") / "config" / "presets.user.json").exists()
    assert (layout.folder("workflows") / "local.json").exists()
    with TestClient(create_app(storage=layout), base_url="http://127.0.0.1") as client:
        client.post("/api/v1/session")
        data = client.get("/api/v1/state").json()
        assert data["character"]["name"] == DEMO.name
        assert data["messages"][0]["content"] == "Мой текст"
        assert not data["settings"]["panel"]
        assert client.get("/api/v1/storage").json()["folders"]["core"] == str(core)
        assert client.post("/api/v1/storage/open/not-a-folder").status_code == 404


def test_migration_rejects_bad_database_and_locked_writer(tmp_path):
    home = tmp_path / "Velvet"
    data = home / "data"
    data.mkdir(parents=True)
    old = data / DATABASE
    core = tmp_path / "custom" / "Core"
    core.mkdir(parents=True)
    old.write_bytes(b"not SQLite")
    with pytest.raises((StorageError, sqlite3.Error)):
        prepare_desktop(core, home)
    assert load_pointer(home) is None
    assert old.read_bytes() == b"not SQLite"
    assert not (core.parent / "Data" / DATABASE).exists()
    old.unlink()

    with closing(sqlite3.connect(old)) as writer:
        writer.execute("CREATE TABLE square (value INTEGER)")
        writer.commit()
        writer.execute("BEGIN IMMEDIATE")
        with pytest.raises(StorageError, match="Закройте"):
            prepare_desktop(core, home)
    assert load_pointer(home) is None
    assert not (core.parent / "Data" / DATABASE).exists()


def test_storage_lease_and_update_gate(tmp_path):
    with desktop_lease(tmp_path / "home"):
        with pytest.raises(StorageError):
            with desktop_lease(tmp_path / "home"):
                pytest.fail("second lease accepted")
    engine = open_database(tmp_path / "data")
    gate = UpdateGate()
    with engine.begin() as connection:
        put(connection, "jobs", {"id": "job", "status": "queued"})
    assert not gate.request_shutdown(engine)
    with engine.begin() as connection:
        put(connection, "jobs", {"id": "job", "status": "cancelled"})
    gate.mutations = 1
    assert not gate.request_shutdown(engine)
    gate.mutations = 0
    assert gate.request_shutdown(engine)
    assert gate.draining
    engine.dispose()


def test_development_override(tmp_path, monkeypatch):
    folder = tmp_path / "isolated"
    monkeypatch.setenv("VELVET_DATA_DIR", str(folder))
    with TestClient(create_app(), base_url="http://127.0.0.1") as client:
        assert client.get("/api/v1/health").is_success
        assert (folder / DATABASE).is_file()
        client.post("/api/v1/session")
        status = client.get("/api/v1/storage").json()
        assert status["folders"]["data"] == str(folder)
        assert not status["can_open"]


def test_update_backup_contains_latest_state_and_missing_folder_fails(tmp_path):
    from velvet.storage import backup_before_update

    core = tmp_path / "Velvet" / "Core"
    core.mkdir(parents=True)
    layout = prepare_desktop(core, tmp_path / "profile")
    engine = open_database(layout.folder("data"))
    with engine.begin() as writer:
        put(writer, "character", {"id": "active", "name": "Мира"})
        put(writer, "messages", {"id": "latest", "content": "Проверка резервной копии"})
        put(writer, "settings", {"id": "local", "panel": False})
    first = backup_before_update(layout)
    with closing(sqlite3.connect(first)) as backup:
        assert backup.execute("select json_extract(data, '$.name') from character").fetchone()[0] == "Мира"
        assert backup.execute("select json_extract(data, '$.content') from messages").fetchone()[0] == "Проверка резервной копии"
        assert backup.execute("select json_extract(data, '$.panel') from settings").fetchone()[0] == 0
    before = layout.folder("backups").rename(layout.root / "BackupsOffline")
    with pytest.raises(StorageError, match="резервных копий"):
        backup_before_update(layout)
    assert (before / first.name).exists()
    assert (layout.folder("data") / DATABASE).exists()
    engine.dispose()
