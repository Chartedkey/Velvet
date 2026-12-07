import base64
import hashlib
import io
import os
import secrets
import sqlite3
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.staticfiles import StaticFiles

from .db import COLLECTIONS, data_path, get, open_database, put, records, remove
from .demo import DEMO
from .jobs import ACTIVE, Jobs, identifier, public_job, stamp
from .providers import PROFILES, diagnostics
from .schemas import Character, ImageRequest, Memory, Message, Settings

DEFAULTS = {"id": "local", **Settings().model_dump()}
MAX_PHOTO = 20 * 1024 * 1024
FORMATS = {"JPEG", "PNG", "WEBP"}
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


def fail(code, message, status=400):
    raise HTTPException(status, detail={"code": code, "message": message})


def required(connection, collection, record_id):
    item = get(connection, collection, record_id)
    if item is None:
        fail("not_found", "Запись не найдена.", 404)
    return item


def summarize(ref):
    return {key: value for key, value in ref.items() if key != "data"}


def create_app(folder=None, assets=None):
    folder = folder or data_path()
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).parents[2]))
    assets = Path(assets or os.getenv("VELVET_WEB_DIR", root / "frontend" / "dist"))
    token = secrets.token_urlsafe(32)

    @asynccontextmanager
    async def lifespan(app):
        app.state.engine = open_database(folder)
        app.state.jobs = Jobs(app.state.engine)
        with app.state.engine.begin() as connection:
            for job in records(connection, "jobs"):
                if job["status"] in ACTIVE:
                    put(connection, "jobs", {**job, "status": "cancelled"})
        yield
        await app.state.jobs.close()
        app.state.engine.dispose()

    app = FastAPI(title="Velvet Demo", version="0.1.0", lifespan=lifespan)
    prefix = "/api/v1"

    @app.exception_handler(HTTPException)
    async def http_error(request, error):
        detail = error.detail if isinstance(error.detail, dict) else {"message": str(error.detail)}
        return JSONResponse({**detail, "request_id": request.state.request_id, "retriable": error.status_code >= 500},
                            status_code=error.status_code)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, _):
        return JSONResponse({"code": "validation", "message": "Проверьте заполнение полей.",
                             "request_id": request.state.request_id, "retriable": False}, status_code=422)

    @app.middleware("http")
    async def session(request, call_next):
        request.state.request_id = secrets.token_hex(8)
        try:
            host = urlsplit("//" + request.headers.get("host", "")).hostname
        except ValueError:
            host = None
        origin = request.headers.get("origin")
        allowed_origins = {f"http://{request.headers.get('host')}"}
        if os.getenv("VELVET_DEV") == "1":
            allowed_origins.update({"http://127.0.0.1:5173", "http://localhost:5173"})
        if host not in LOOPBACK or (origin and origin not in allowed_origins):
            return JSONResponse({"code": "origin", "message": "Доступ разрешён только с локального интерфейса."}, 403)
        if request.url.path.startswith(prefix) and request.url.path not in {prefix + "/session", prefix + "/health"}:
            cookie = request.cookies.get("velvet_session", "")
            if not secrets.compare_digest(cookie, token):
                return JSONResponse({"code": "session", "message": "Обновите локальную сессию."}, 401)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        if request.url.path.startswith(prefix):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get(prefix + "/health")
    def health():
        return {"status": "ok", "mode": "mock"}

    @app.post(prefix + "/session")
    def start_session(response: Response):
        response.set_cookie("velvet_session", token, httponly=True, samesite="strict", path="/api")
        return {"mode": "mock"}

    @app.get(prefix + "/state")
    def state():
        with app.state.engine.connect() as connection:
            messages = records(connection, "messages")
            archived = {item.get("supersedes") for item in messages}
            return {
                "character": get(connection, "character", "active"),
                "messages": [item for item in messages if item["id"] not in archived],
                "memories": records(connection, "memories"),
                "media": records(connection, "media"),
                "references": [summarize(item) for item in records(connection, "references")],
                "settings": get(connection, "settings", "local") or DEFAULTS,
                "profiles": PROFILES,
                "jobs": [public_job(job) for job in records(connection, "jobs") if job["status"] in ACTIVE],
            }

    def save_character(connection, character, *, overwrite=False, demo=False):
        previous = get(connection, "character", "active")
        data = character.model_dump(exclude={"confirmed"})
        if len(set(character.references)) != len(character.references):
            fail("references", "Каждый референс можно выбрать только один раз.")
        for ref_id in character.references:
            required(connection, "references", ref_id)
        if previous and (overwrite or any(previous[key] != data[key] for key in ("name", "age", "appearance", "style", "references"))):
            if not character.confirmed:
                fail("confirm_profile", "Подтвердите изменение ключевых полей профиля.", 409)
        if overwrite:
            for collection in ("versions", "messages", "memories", "media", "jobs"):
                remove(connection, collection)
        if previous and not overwrite:
            put(connection, "versions", {**previous, "id": identifier()})
        item = put(connection, "character", {
            **data, "id": "active", "version": previous["version"] + 1 if previous and not overwrite else 1,
            "demo": demo if not previous or overwrite else previous["demo"],
        })
        if not previous or overwrite:
            put(connection, "messages", {
                "id": identifier(), "created_at": stamp(), "role": "assistant",
                "content": character.greeting, "provider": "mock",
            })
        return item

    @app.post(prefix + "/demo")
    async def demo():
        with app.state.engine.begin() as connection:
            if get(connection, "character", "active"):
                fail("existing_character", "Активный персонаж уже создан.", 409)
            result = save_character(connection, DEMO, demo=True)
            put(connection, "memories", {
                "id": identifier(), "content": "Алиса ведёт книжный клуб по четвергам",
                "category": "Факты", "pinned": False, "source": None, "status": "confirmed", "created_at": stamp(),
            })
            put(connection, "media", {
                "id": identifier(), "url": "/scenes/window.svg", "favorite": False, "provider": "mock",
                "created_at": stamp(), "parameters": ImageRequest(prompt="Кофе у окна").model_dump(),
            })
            return result

    @app.put(prefix + "/character")
    async def character(body: Character, replace: bool = False):
        with app.state.engine.begin() as connection:
            if replace and any(job["status"] in ACTIVE for job in records(connection, "jobs")):
                fail("busy", "Дождитесь завершения задач или отмените их.", 409)
            return save_character(connection, body, overwrite=replace)

    @app.get(prefix + "/character/versions")
    def versions():
        with app.state.engine.connect() as connection:
            return records(connection, "versions")

    @app.post(prefix + "/references")
    async def upload(photo: Annotated[UploadFile, File()], consent: Annotated[bool, Form()]):
        if not consent:
            fail("consent", "Подтвердите возраст и право использования.")
        raw = await photo.read(MAX_PHOTO + 1)
        if not raw or len(raw) > MAX_PHOTO:
            fail("photo_size", "Размер файла должен быть до 20 МБ.", 413)
        try:
            with Image.open(io.BytesIO(raw)) as image:
                if image.format not in FORMATS or image.width * image.height > 24_000_000:
                    fail("photo_format", "Выберите JPG, PNG или WebP до 24 мегапикселей.")
                converted = ImageOps.exif_transpose(image).convert("RGB")
                converted.thumbnail((1600, 1600))
                output = io.BytesIO()
                converted.save(output, "WEBP", quality=88, exif=b"", icc_profile=b"", xmp=b"")
        except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
            fail("photo_format", "Изображение не удалось прочитать.")
        with app.state.engine.begin() as connection:
            if len(records(connection, "references")) >= 10:
                fail("photo_count", "Можно хранить до 10 референсов.")
            item = put(connection, "references", {
                "id": identifier(), "sha256": hashlib.sha256(raw).hexdigest(),
                "data": base64.b64encode(output.getvalue()).decode("ascii"),
                "consent_confirmed_at": stamp(), "media_type": "image/webp",
            })
        return summarize(item)

    @app.get(prefix + "/references/{ref_id}")
    def reference(ref_id: str):
        with app.state.engine.connect() as connection:
            ref = required(connection, "references", ref_id)
            return Response(base64.b64decode(ref["data"]), media_type="image/webp")

    @app.delete(prefix + "/references/{ref_id}")
    async def delete_reference(ref_id: str):
        with app.state.engine.begin() as connection:
            required(connection, "references", ref_id)
            current = get(connection, "character", "active")
            if current and ref_id in current["references"]:
                put(connection, "character", {**current, "references": [ref for ref in current["references"] if ref != ref_id]})
            for version in records(connection, "versions"):
                if ref_id in version["references"]:
                    put(connection, "versions", {**version, "references": [ref for ref in version["references"] if ref != ref_id]})
            remove(connection, "references", ref_id)
        return {"deleted": True}

    def chat_params(connection, source, supersedes=None):
        current = required(connection, "character", "active")
        memory = [item for item in records(connection, "memories") if item["status"] == "confirmed"][-10:]
        return {"character": current, "message": source["content"], "memory": memory,
                "source": source["id"], "supersedes": supersedes}

    def new_job(connection, kind, params):
        profile = (get(connection, "settings", "local") or DEFAULTS)["profile"]
        return app.state.jobs.create(connection, kind, params, profile)

    @app.post(prefix + "/messages")
    async def send(body: Message):
        with app.state.engine.begin() as connection:
            existing = next((job for job in records(connection, "jobs")
                             if job["params"].get("request_id") == body.request_id), None)
            if existing:
                return public_job(existing)
            source = put(connection, "messages", {
                "id": identifier(), "content": body.content, "role": "user", "created_at": stamp(),
            })
            job = new_job(connection, "chat", {**chat_params(connection, source), "request_id": body.request_id})
        app.state.jobs.schedule(job)
        return public_job(job)

    @app.post(prefix + "/messages/{message_id}/retry")
    async def retry_message(message_id: str):
        with app.state.engine.begin() as connection:
            message = required(connection, "messages", message_id)
            source = required(connection, "messages", message["source"]) if message.get("source") else message
            if source["role"] != "user":
                fail("retry", "Для этого сообщения нет исходного запроса.")
            job = new_job(connection, "chat", chat_params(connection, source, message_id if message.get("source") else None))
        app.state.jobs.schedule(job)
        return public_job(job)

    @app.post(prefix + "/images/jobs")
    async def images(body: ImageRequest):
        with app.state.engine.begin() as connection:
            required(connection, "character", "active")
            job = new_job(connection, "image", body.model_dump())
        app.state.jobs.schedule(job)
        return public_job(job)

    @app.get(prefix + "/jobs/{job_id}")
    def job_status(job_id: str):
        with app.state.engine.connect() as connection:
            return public_job(required(connection, "jobs", job_id))

    @app.get(prefix + "/jobs/{job_id}/events")
    async def events(job_id: str):
        with app.state.engine.connect() as connection:
            required(connection, "jobs", job_id)
        return StreamingResponse(app.state.jobs.events(job_id), media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no"})

    @app.post(prefix + "/jobs/{job_id}/cancel")
    async def cancel(job_id: str):
        with app.state.engine.connect() as connection:
            required(connection, "jobs", job_id)
        return {"cancelled": bool(app.state.jobs.update(job_id, status="cancelled"))}

    @app.patch(prefix + "/media/{media_id}")
    async def favorite(media_id: str, favorite: bool):
        with app.state.engine.begin() as connection:
            media = required(connection, "media", media_id)
            return put(connection, "media", {**media, "favorite": favorite})

    @app.delete(prefix + "/media/{media_id}")
    async def delete_media(media_id: str):
        with app.state.engine.begin() as connection:
            required(connection, "media", media_id)
            remove(connection, "media", media_id)
        return {"deleted": True}

    @app.get(prefix + "/memories")
    def memories():
        with app.state.engine.connect() as connection:
            return records(connection, "memories")

    def save_memory(connection, body, previous=None):
        values = body.model_dump()
        if body.source:
            required(connection, "messages", body.source)
        return put(connection, "memories", {
            "id": previous["id"] if previous else identifier(),
            "created_at": previous["created_at"] if previous else stamp(),
            "status": "confirmed", **values,
        })

    @app.post(prefix + "/memories")
    async def create_memory(body: Memory):
        with app.state.engine.begin() as connection:
            required(connection, "character", "active")
            return save_memory(connection, body)

    @app.put(prefix + "/memories/{memory_id}")
    async def update_memory(memory_id: str, body: Memory):
        with app.state.engine.begin() as connection:
            return save_memory(connection, body, required(connection, "memories", memory_id))

    @app.delete(prefix + "/memories/{memory_id}")
    async def delete_memory(memory_id: str):
        with app.state.engine.begin() as connection:
            required(connection, "memories", memory_id)
            remove(connection, "memories", memory_id)
        return {"deleted": True}

    @app.delete(prefix + "/memories")
    async def clear_memories():
        with app.state.engine.begin() as connection:
            remove(connection, "memories")
        return {"deleted": True}

    @app.get(prefix + "/settings")
    def settings():
        with app.state.engine.connect() as connection:
            return get(connection, "settings", "local") or DEFAULTS

    @app.put(prefix + "/settings")
    async def update_settings(body: Settings):
        with app.state.engine.begin() as connection:
            return put(connection, "settings", {"id": "local", **body.model_dump()})

    @app.get(prefix + "/diagnostics")
    def diagnose():
        return diagnostics(folder)

    @app.get(prefix + "/usage")
    def usage():
        return {"enabled": False, "spent_usd": 0, "limit_usd": 15}

    @app.get(prefix + "/backup")
    def export_backup():
        with app.state.engine.connect() as connection:
            source = connection.connection.driver_connection
            target = sqlite3.connect(":memory:")
            try:
                source.backup(target)
                snapshot = target.serialize()
            finally:
                target.close()
        return Response(snapshot, media_type="application/vnd.sqlite3",
                        headers={"Content-Disposition": 'attachment; filename="velvet-backup.sqlite3"'})

    @app.delete(prefix + "/state")
    async def clear_state():
        with app.state.engine.begin() as connection:
            for collection in COLLECTIONS:
                remove(connection, collection)
        return {"deleted": True}

    if assets.is_dir():
        app.mount("/", StaticFiles(directory=assets, html=True), name="web")
    return app
