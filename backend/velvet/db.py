from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import JSON, Column, MetaData, String, Table, create_engine, delete, event, func, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import URL

from .storage import DATABASE, development_data

metadata = MetaData()
COLLECTIONS = ("character", "versions", "messages", "memories", "media", "references", "jobs", "settings")
tables = {
    name: Table(name, metadata, Column("id", String, primary_key=True),
                Column("data", JSON, nullable=False))
    for name in COLLECTIONS
}


def data_path():
    return development_data()


def open_database(folder):
    folder.mkdir(parents=True, exist_ok=True)
    engine = create_engine(URL.create("sqlite", database=str(folder / DATABASE)))

    @event.listens_for(engine, "connect")
    def sqlite_settings(connection, _):
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA busy_timeout=5000")

    config = Config()
    config.set_main_option("script_location", str(Path(__file__).parent.parent / "alembic"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
        # Additive indexes only. Keep the existing tables and backup format.
        for table, field, expression in (
            ("messages", "page", "id"),
            ("messages", "review", "json_extract(data,'$.reviewable'), id"),
            ("messages", "replacement", "json_extract(data,'$.supersedes')"),
            ("messages", "source", "json_extract(data,'$.source')"),
            ("jobs", "request", "json_extract(data,'$.params.request_id')"),
        ):
            connection.exec_driver_sql(f"CREATE INDEX IF NOT EXISTS ix_{table}_{field} "
                                       f"ON {table}(json_extract(data,'$._persona'), {expression})")
        # Skip chat attachments without reparsing every photo on each state refresh.
        connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_gallery ON media(json_extract(data,'$._persona'), id) "
                                   "WHERE json_extract(data,'$.kind') IS NOT 'chat_photo'")
        connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_jobs_status ON jobs(json_extract(data,'$.status'))")
    return engine


SCOPED = {"versions", "messages", "memories", "media", "references", "jobs"}


def active_id(connection):
    pointer = get(connection, "settings", "active_persona")
    return pointer["persona_id"] if pointer else None


def select_persona(connection, persona_id):
    put(connection, "settings", {"id": "active_persona", "persona_id": persona_id})


def scope(connection, collection, statement, *, all_personas=False):
    if collection in SCOPED and not all_personas:
        owner = tables[collection].c.data["_persona"].as_string()
        statement = statement.where(owner == active_id(connection))
    return statement


def records(connection, collection, *, all_personas=False):
    table = tables[collection]
    statement = scope(connection, collection, select(table.c.data), all_personas=all_personas)
    if collection == "media":
        statement = statement.where(table.c.data["kind"].as_string().is_distinct_from("chat_photo"))
    return list(connection.scalars(statement.order_by(table.c.id)))


def portrait_data(connection, persona):
    # The explicitly designated portrait can be reused without activating another chat.
    key = persona.portrait_reference_id
    if not key or key not in persona.reference_ids:
        return None
    table = tables["references"]
    return connection.scalar(select(table.c.data["data"].as_string()).where(
        table.c.id == key, table.c.data["_persona"].as_string() == persona.id))


def get(connection, collection, record_id):
    table = tables[collection]
    return connection.scalar(scope(connection, collection, select(table.c.data).where(table.c.id == record_id)))


def put(connection, collection, data):
    table = tables[collection]
    if collection in SCOPED:
        data = {"_persona": active_id(connection), **data}
    statement = insert(table).values(id=data["id"], data=data)
    connection.execute(statement.on_conflict_do_update(index_elements=["id"], set_={"data": statement.excluded.data}))
    return data


def remove(connection, collection, record_id=None, *, all_personas=False):
    table = tables[collection]
    statement = delete(table)
    if record_id is not None:
        statement = statement.where(table.c.id == record_id)
    connection.execute(scope(connection, collection, statement, all_personas=all_personas))


def adopt_unowned(connection, persona_id):
    for name in SCOPED:
        table = tables[name]
        connection.execute(table.update().where(table.c.data["_persona"].as_string().is_(None)).values(
            data=func.json_set(table.c.data, "$._persona", persona_id)
        ))
