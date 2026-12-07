import os
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import JSON, Column, MetaData, String, Table, create_engine, delete, event, select
from sqlalchemy.dialects.sqlite import insert

metadata = MetaData()
COLLECTIONS = ("character", "versions", "messages", "memories", "media", "references", "jobs", "settings")
tables = {
    name: Table(name, metadata, Column("id", String, primary_key=True),
                Column("data", JSON, nullable=False))
    for name in COLLECTIONS
}


def data_path():
    root = Path(os.getenv("LOCALAPPDATA", Path.home() / ".local" / "share"))
    return Path(os.getenv("VELVET_DATA_DIR", root / "Velvet" / "data")).resolve()


def open_database(folder):
    folder.mkdir(parents=True, exist_ok=True)
    engine = create_engine(f"sqlite:///{(folder / 'velvet.sqlite3').as_posix()}")

    @event.listens_for(engine, "connect")
    def sqlite_settings(connection, _):
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA busy_timeout=5000")

    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent.parent / "alembic"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
    return engine


def records(connection, collection):
    return list(connection.scalars(select(tables[collection].c.data).order_by(tables[collection].c.id)))


def get(connection, collection, record_id):
    table = tables[collection]
    return connection.scalar(select(table.c.data).where(table.c.id == record_id))


def put(connection, collection, data):
    table = tables[collection]
    statement = insert(table).values(id=data["id"], data=data)
    connection.execute(statement.on_conflict_do_update(index_elements=["id"], set_={"data": statement.excluded.data}))
    return data


def remove(connection, collection, record_id=None):
    table = tables[collection]
    statement = delete(table)
    connection.execute(statement if record_id is None else statement.where(table.c.id == record_id))
