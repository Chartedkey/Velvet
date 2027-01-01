"""Bounded keyset reads for the active persona, including pre-0.1.28 records."""
import json

from .db import active_id

PAGE = 60
# Unary + removes TEXT affinity so SQLite can use both columns of the replacement index.
_VISIBLE = """
    json_extract(m.data,'$._persona') IS ?
    AND NOT EXISTS (
        SELECT 1 FROM messages r
        WHERE json_extract(r.data,'$._persona') IS ?
          AND json_extract(r.data,'$.supersedes') = +m.id
    )
"""


def page(connection, before=None, after=None, limit=PAGE):
    owner = active_id(connection)
    params = [owner, owner]
    where = _VISIBLE
    if before or after:
        where += " AND m.id < ?" if before else " AND m.id > ?"
        params.append(before or after)
    order = "ASC" if after else "DESC"
    rows = connection.exec_driver_sql(
        f"SELECT m.data FROM messages m WHERE {where} ORDER BY m.id {order} LIMIT ?",
        (*params, limit + 1)).scalars().all()
    more = len(rows) > limit
    items = [json.loads(row) for row in rows[:limit]]
    if not after:
        items.reverse()
    for item in items:
        if item.get("scene_from"):
            original = visible_message(connection, item["scene_from"])
            if original:
                text = original["content"]
                item["scene_excerpt"] = text[:160] + ("…" if len(text) > 160 else "")
        item.pop("description", None)
        item.pop("scene_prompt", None)
        if face := item.pop("face_run", None):
            item["comparison"] = {key: face[key] for key in (
                "original", "final", "crop", "portrait", "area", "adapter", "strength", "denoise", "seed", "other")}
        item.pop("reviewable", None)
    return {"messages": items, "older": bool(after) or more, "newer": bool(before) or bool(after and more)}


def recent_pairs(connection, before, limit, *, pending=False):
    if not limit:
        return []
    owner = active_id(connection)
    eligible = "AND json_extract(m.data,'$.reviewable')=1" if pending else ""
    rows = connection.exec_driver_sql(f"""
        SELECT q.data, m.data FROM messages m
        JOIN messages q ON q.id = json_extract(m.data,'$.source')
        WHERE {_VISIBLE} AND m.id < ? {eligible}
          AND json_extract(m.data,'$.provider')='ollama'
          AND json_extract(m.data,'$.role')='assistant'
          AND json_extract(q.data,'$._persona') IS ?
          AND json_extract(q.data,'$.role')='user'
          AND json_extract(q.data,'$.photo_deleted') IS NOT 1
          AND json_extract(m.data,'$.photo_deleted') IS NOT 1
        ORDER BY m.id DESC LIMIT ?
    """, (owner, owner, before, owner, limit))
    return [(json.loads(q), json.loads(r)) for q, r in rows][::-1]


def replies(connection, source):
    rows = connection.exec_driver_sql("""
        SELECT data FROM messages WHERE json_extract(data,'$._persona') IS ?
        AND json_extract(data,'$.source')=?
    """, (active_id(connection), source))
    return [json.loads(row) for row in rows.scalars()]


def active_jobs(connection, *, all_personas=False):
    sql = "SELECT data FROM jobs WHERE json_extract(data,'$.status') IN ('queued','running')"
    args = ()
    if not all_personas:
        sql += " AND json_extract(data,'$._persona') IS ?"
        args = (active_id(connection),)
    return [json.loads(row) for row in connection.exec_driver_sql(sql + " ORDER BY id", args).scalars()]


def prior_request(connection, request_id):
    raw = connection.exec_driver_sql("""
        SELECT data FROM jobs WHERE json_extract(data,'$._persona') IS ?
        AND json_extract(data,'$.params.request_id')=? LIMIT 1
    """, (active_id(connection), request_id)).scalar()
    return json.loads(raw) if raw else None


def gallery(connection):
    rows = connection.exec_driver_sql("""
        SELECT data FROM media WHERE json_extract(data,'$._persona') IS ?
        AND json_extract(data,'$.kind') IS NOT 'chat_photo' ORDER BY id
    """, (active_id(connection),))
    return [json.loads(row) for row in rows.scalars()]

def last_scene(connection, before):
    owner = active_id(connection)
    row = connection.exec_driver_sql(f"""
        SELECT m.data FROM messages m WHERE {_VISIBLE} AND m.id < ?
        AND json_extract(m.data,'$.scene_prompt') IS NOT NULL
        ORDER BY m.id DESC LIMIT 1
    """, (owner, owner, before)).scalar()
    return json.loads(row) if row else None


def discussions(connection, message_id):
    rows = connection.exec_driver_sql("""
        SELECT data FROM messages WHERE json_extract(data,'$._persona') IS ?
        AND json_extract(data,'$.discuss') = ?
    """, (active_id(connection), message_id)).scalars()
    return [json.loads(row) for row in rows]


def visible_message(connection, key):
    """Match the same persona and replacement rules as paging, even on older pages."""
    owner = active_id(connection)
    row = connection.exec_driver_sql(
        f"SELECT m.data FROM messages m WHERE m.id = ? AND {_VISIBLE}", (key, owner, owner)).scalar()
    return json.loads(row) if row else None
