import asyncio
import base64
import hashlib
import io
import os
import secrets
import sqlite3
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response, StreamingResponse
from PIL import Image, ImageOps, UnidentifiedImageError
from starlette.staticfiles import StaticFiles

from . import chat_photos, dialogue, history, ollama_import, recall
from .ai_lab import gallery, image_graphs, loras, model_inspector, model_notes, model_picks, projects, prompts, reactions
from .ai_lab.appearance import AppearanceRequest
from .ai_lab.assistant import PromptRequest
from .ai_lab.persona_assistant import PersonaRequest
from .ai_lab.comparison import Comparison
from .ai_lab.performance import Benchmark
from .ai_lab.comfy import ImageTest
from .ai_lab.gallery import picture_path
from .ai_lab.config import user_root, write_json
from .ai_lab.ollama import TextRequest
from .ai_lab.presets import Presets
from .ai_lab.registry import Identifier, ModelRegistry
from .db import COLLECTIONS, active_id, adopt_unowned, data_path, get, open_database, portrait_data, put, records, remove, select_persona
from .demo import DEMO
from .desktop_control import UpdateGate
from .engine_runtime import EngineManager, Preferences
from .engines import EngineBusy, EngineError, engine_issue
from .jobs import ACTIVE, Jobs, identifier, public_job, stamp
from .personas.configuration import catalog, resolve_settings
from .personas.models import Persona
from .personas.profiles import current, from_legacy, legacy_profile, local_copy, migrate_legacy
from .personas.store import PersonaStore
from .providers import PROFILES, diagnostics
from .schemas import Character, ImageRequest, Memory, Message, Settings
from .storage import DIRECTORIES, Storage, StorageError
from .support import manage_logs, record
from .version import app_version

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
    return {key: value for key, value in ref.items() if key not in {"data", "_persona"}}


def create_app(folder=None, assets=None, *, storage: Storage | None = None):
    explicit_folder = folder is not None or "VELVET_DATA_DIR" in os.environ
    folder = storage.folder("data") if storage else (folder or data_path())
    config_root = folder if explicit_folder or storage else user_root()
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).parents[2]))
    assets = Path(assets or os.getenv("VELVET_WEB_DIR", root / "frontend" / "dist"))
    token = secrets.token_urlsafe(32)

    @asynccontextmanager
    async def lifespan(app):
        app.state.engine = open_database(folder)
        app.state.jobs = Jobs(app.state.engine, storage, app.state.engine_setup)
        record(storage, "backend", "startup")
        with app.state.engine.begin() as connection:
            migrate_legacy(connection)
            for job in history.active_jobs(connection, all_personas=True):
                if job["status"] in ACTIVE:
                    put(connection, "jobs", {**job, "status": "cancelled"})
        yield
        await app.state.jobs.close()
        if app.state.engine_setup:
            app.state.engine_setup.close()
        app.state.engine.dispose()
        record(storage, "backend", "shutdown")
        app.state.update_gate.closed = True

    app = FastAPI(title="Velvet Demo", version=app_version(), lifespan=lifespan)
    app.state.update_gate = UpdateGate()
    app.state.storage = storage
    app.state.engine_setup = EngineManager(storage) if storage is not None and os.name == "nt" else None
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
        if request.method == "POST" and request.url.path in (prefix + "/lab/appearance", prefix + "/lab/reactions", prefix + "/messages"):
            length = request.headers.get("content-length", "")
            if not length.isascii() or not length.isdigit() or len(length) > 9 or int(length) > 11 * 1024**2:
                return JSONResponse({"code": "size", "message": "Выберите одно фото до 8 МиБ."}, 413)
        if request.method == "POST" and request.url.path in (prefix + "/lab/images", prefix + "/studio/images"):
            length = request.headers.get("content-length", "")
            if not length.isascii() or not length.isdigit() or len(length) > 9 or int(length) > 23 * 1024**2:
                return JSONResponse({"code": "size", "message": "Слишком большой запрос. Референс и сцена до 8 МиБ каждый."}, 413)
        gate = app.state.update_gate
        mutation = request.method in {"POST", "PUT", "PATCH", "DELETE"}
        if gate.draining:
            return JSONResponse({"code": "updating", "message": "Velvet завершает работу для обновления."}, 503)
        gate.mutations += mutation
        try:
            response = await call_next(request)
            if response.status_code >= 400:
                record(storage, "backend", "validation" if response.status_code == 422 else "request", "error")
        except Exception:
            record(storage, "backend", "request", "error")
            raise
        finally:
            gate.mutations -= mutation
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
            connection.exec_driver_sql("BEGIN")
            recent = history.page(connection)
            return {
                "image_workspace": storage is not None,
                "character": legacy_profile(current(connection)),
                "chat": dialogue.settings(connection),
                **recent,
                "memories": records(connection, "memories"),
                "media": history.gallery(connection),
                "references": [summarize(item) for item in records(connection, "references")],
                "settings": get(connection, "settings", "local") or DEFAULTS,
                "profiles": PROFILES,
                "jobs": [public_job(job) for job in history.active_jobs(connection)],
            }

    def save_character(connection, character, *, overwrite=False, demo=False):
        previous = legacy_profile(current(connection))
        data = character.model_dump(exclude={"confirmed"})
        if len(set(character.references)) != len(character.references):
            fail("references", "Каждый референс можно выбрать только один раз.")
        for ref_id in character.references:
            required(connection, "references", ref_id)
        if previous and (overwrite or any(previous[key] != data[key] for key in ("name", "age", "appearance", "style", "references"))):
            if not character.confirmed:
                fail("confirm_profile", "Подтвердите изменение ключевых полей профиля.", 409)
        if overwrite:
            if active_id(connection):
                remove(connection, "settings", "chat:" + active_id(connection))
            for collection in ("versions", "messages", "memories", "media", "jobs"):
                remove(connection, collection)
        if previous and not overwrite:
            put(connection, "versions", {**previous, "id": identifier()})
        previous_persona = current(connection)
        persona = from_legacy(character, previous_persona if not overwrite else None,
                              version=previous["version"] + 1 if previous and not overwrite else 1,
                              demo=demo if not previous or overwrite else previous["demo"])
        if not previous:
            adopt_unowned(connection, persona.id)
            select_persona(connection, persona.id)
        elif overwrite:
            # Preserve the legacy replace endpoint's active-slot semantics.
            persona.id = previous_persona.id
        if persona.avatar_reference_id not in persona.reference_ids:
            persona.avatar_reference_id = None
        if persona.portrait_reference_id not in persona.reference_ids:
            persona.portrait_reference_id = None
        PersonaStore(connection=connection).save(persona)
        if not previous or overwrite:
            seed_chat(connection, persona)
        item = legacy_profile(persona)
        return item

    def seed_chat(connection, persona):
        if persona.greeting and persona.greeting.strip():
            put(connection, "messages", {
                "id": identifier(), "created_at": stamp(), "role": "assistant",
                "content": persona.greeting, "provider": "mock",
            })

    def ensure_idle(connection):
        if history.active_jobs(connection):
            fail("busy", "Дождитесь завершения задач или отмените их.", 409)

    def model_catalog():
        try:
            paths = {"workflow_root": storage.folder("workflows"), "model_root": storage.folder("models")} if storage else {}
            return catalog(config_root, **paths)
        except (ValueError, KeyError, OSError):
            fail("model_configuration", "Проверьте локальный реестр моделей и пресет.", 409)

    def persona_settings(persona):
        return resolve_settings(persona, *model_catalog())

    def stored_persona(connection, persona_id):
        try:
            return PersonaStore(connection=connection).get(persona_id)
        except KeyError:
            fail("not_found", "Персонаж не найден.", 404)

    @app.get(prefix + "/persona-schema")
    def persona_schema():
        return {model.__name__: model.model_json_schema() for model in (Persona, ModelRegistry, Presets)}

    @app.get(prefix + "/personas")
    def personas():
        with app.state.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            store = PersonaStore(connection=connection)
            return {"active_id": active_id(connection),
                    "items": [{"id": item.id, "name": item.name} for item in store.list()]}

    @app.get(prefix + "/persona-catalog")
    def persona_catalog():
        registry, preset = model_catalog()
        return {"registry": registry, "defaults": preset}

    @app.get(prefix + "/personas/{persona_id}")
    def persona_detail(persona_id: Identifier):
        with app.state.engine.connect() as connection:
            persona = stored_persona(connection, persona_id)
        try:
            effective, errors = persona_settings(persona)
        except HTTPException as error:
            return {"persona": persona, "effective": {}, "errors": {}, "configuration_error": error.detail["message"]}
        return {"persona": persona, "effective": effective, "errors": errors}

    @app.post(prefix + "/personas")
    async def create_persona(body: Persona):
        return add_persona(local_copy(body))

    @app.post(prefix + "/personas/import")
    async def import_persona(body: Persona):
        return add_persona(local_copy(body))

    def add_persona(persona, *, copies=()):
        with app.state.engine.begin() as connection:
            ensure_idle(connection)
            PersonaStore(connection=connection).save(persona)
            select_persona(connection, persona.id)
            for reference in copies:
                put(connection, "references", reference)
            seed_chat(connection, persona)
        return persona

    @app.post(prefix + "/personas/{persona_id}/activate")
    async def activate_persona(persona_id: Identifier):
        with app.state.engine.begin() as connection:
            ensure_idle(connection)
            stored_persona(connection, persona_id)
            select_persona(connection, persona_id)
        return {"active_id": persona_id}

    @app.post(prefix + "/personas/{persona_id}/duplicate")
    async def duplicate_persona(persona_id: Identifier):
        with app.state.engine.connect() as connection:
            original = stored_persona(connection, persona_id)
            if active_id(connection) != persona_id:
                fail("inactive_persona", "Сначала выберите персонажа для дублирования.", 409)
            name = original.name[:72].rstrip() + " (копия)"
            persona = local_copy(original, name=name)
            mapping = {old: identifier() for old in original.reference_ids}
            copies = [{**required(connection, "references", old), "id": new, "_persona": persona.id}
                      for old, new in mapping.items()]
            persona.reference_ids = list(mapping.values())
            persona.avatar_reference_id = mapping.get(original.avatar_reference_id)
            persona.portrait_reference_id = mapping.get(original.portrait_reference_id)
        return add_persona(persona, copies=copies)

    @app.get(prefix + "/personas/{persona_id}/export")
    def export_persona(persona_id: Identifier):
        with app.state.engine.connect() as connection:
            persona = stored_persona(connection, persona_id)
        return JSONResponse(persona.model_dump(mode="json", exclude={"reference_ids", "avatar_reference_id", "portrait_reference_id", "version", "demo"}),
                            headers={"Content-Disposition": 'attachment; filename="velvet-persona.json"'})

    @app.put(prefix + "/personas/{persona_id}")
    async def update_persona(persona_id: Identifier, body: Persona, confirmed: bool = False):
        with app.state.engine.begin() as connection:
            if active_id(connection) != persona_id or body.id != persona_id:
                fail("inactive_persona", "Выберите персонажа перед редактированием.", 409)
            previous = stored_persona(connection, persona_id)
            if previous.version != body.version:
                fail("profile_version", "Профиль изменился. Откройте его заново.", 409)
            if any(getattr(body, field) != getattr(previous, field) for field in (
                "name", "age", "appearance_prompt", "visual_style_prompt", "reference_ids",
                "reference_images", "avatar_path", "avatar_reference_id", "portrait_reference_id",
            )) and not confirmed:
                fail("confirm_profile", "Подтвердите изменение ключевых полей профиля.", 409)
            if len(set(body.reference_ids)) != len(body.reference_ids):
                fail("references", "Каждый референс можно выбрать только один раз.")
            for ref in body.reference_ids:
                required(connection, "references", ref)
            if body.portrait_reference_id is not None and body.portrait_reference_id not in body.reference_ids:
                fail("portrait", "Выберите основной портрет из референсов персонажа.")
            if body.avatar_reference_id and body.avatar_reference_id not in body.reference_ids:
                fail("avatar", "Выберите аватар из референсов персонажа.")
            if body.memory_config != previous.memory_config:
                ensure_idle(connection)
                if (not body.memory_config.enabled or not body.memory_config.suggest
                        or body.memory_config.max_messages < 2 * recall.BATCH):
                    recall.forget_pending(connection)
            put(connection, "versions", {**legacy_profile(previous), "id": identifier()})
            body.version = previous.version + 1
            body.demo = previous.demo
            PersonaStore(connection=connection).save(body)
        return body

    @app.post(prefix + "/demo")
    async def demo():
        with app.state.engine.begin() as connection:
            if legacy_profile(current(connection)):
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
            if replace:
                ensure_idle(connection)
            return save_character(connection, body, overwrite=replace)

    @app.get(prefix + "/character/versions")
    def versions():
        with app.state.engine.connect() as connection:
            return records(connection, "versions")

    def reference_pixels(raw):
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
        return base64.b64encode(output.getvalue()).decode("ascii")

    def add_reference(connection, raw, pixels):
        if len(records(connection, "references")) >= 10:
            fail("photo_count", "Можно хранить до 10 референсов.")
        return put(connection, "references", {
            "id": identifier(), "sha256": hashlib.sha256(raw).hexdigest(),
            "data": pixels,
            "consent_confirmed_at": stamp(), "media_type": "image/webp",
        })

    @app.post(prefix + "/references")
    async def upload(photo: Annotated[UploadFile, File()], consent: Annotated[bool, Form()], owner: str | None = None):
        if not consent:
            fail("consent", "Подтвердите возраст и право использования.")
        raw = await photo.read(MAX_PHOTO + 1)
        pixels = reference_pixels(raw)
        with app.state.engine.begin() as connection:
            if owner is not None and (active_id(connection) or "") != owner:
                fail("inactive_persona", "Активный персонаж изменился. Откройте профиль заново.", 409)
            item = add_reference(connection, raw, pixels)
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
            persona = current(connection)
            if persona and ref_id in persona.reference_ids:
                persona.reference_ids = [ref for ref in persona.reference_ids if ref != ref_id]
                if persona.portrait_reference_id == ref_id:
                    persona.portrait_reference_id = None
                if persona.avatar_reference_id == ref_id:
                    persona.avatar_reference_id = None
                PersonaStore(connection=connection).save(persona)
            for version in records(connection, "versions"):
                if ref_id in version["references"]:
                    put(connection, "versions", {**version, "references": [ref for ref in version["references"] if ref != ref_id]})
            remove(connection, "references", ref_id)
        return {"deleted": True}

    def chat_params(connection, source, supersedes=None):
        persona = require_persona(connection)
        options, errors = persona_settings(persona)
        if "chat_model_id" in errors:
            fail("model_unavailable", errors["chat_model_id"], 409)
        memory = []
        limit = persona.memory_config.max_messages
        if persona.memory_config.enabled and limit:
            memory = [item for item in records(connection, "memories") if item["status"] == "confirmed"][-limit:]
        return {"character": legacy_profile(persona), "message": source["content"], "memory": memory,
                "configuration": {"chat_model_id": options["chat_model_id"], "temperature": options["temperature"],
                                  "context_length": options["context_length"], "system_prompt": persona.system_prompt},
                "source": source["id"], "supersedes": supersedes}

    def require_persona(connection):
        persona = current(connection)
        if persona is None:
            fail("not_found", "Сначала создайте персонажа.", 404)
        return persona

    def new_job(connection, kind, params):
        profile = (get(connection, "settings", "local") or DEFAULTS)["profile"]
        return app.state.jobs.create(connection, kind, params, profile)

    @app.put(prefix + "/chat/settings")
    async def chat_settings(body: dialogue.ChatSettings):
        with app.state.engine.begin() as connection:
            ensure_idle(connection)
            if active_id(connection) != body.persona_id:
                fail("persona", "Откройте настройки текущего персонажа.", 409)
            key = "chat:" + body.persona_id
            if body.model:
                if not app.state.jobs.resources:
                    fail("desktop", "Для локального чата нужен Velvet для Windows.", 409)
                put(connection, "settings", {"id": key, **body.model_dump()})
            else:
                remove(connection, "settings", key)
            return dialogue.settings(connection)

    def queue_chat(connection, source, config, photo, supersedes=None, request_id=None):
        prepared = None
        if config:
            jobs = app.state.jobs
            if not jobs.resources or jobs.resources.state == "blocked":
                fail("resources", "Проверьте доступность движка и выгрузку памяти в «Тестирование ИИ».", 409)
            if jobs.cancels or jobs.dialogues:
                fail("busy", "Дождитесь завершения задачи ИИ или остановите её.", 409)
            persona = require_persona(connection)
            options, _ = persona_settings(persona)
            try:
                if source.get("picture"):
                    prepared = chat_photos.prepare(jobs.resources.engines.storage, connection, persona, source, config)
                else:
                    if source.get("discuss"):
                        target = required(connection, "messages", source["discuss"])
                        if not target.get("generated") or not target.get("photo_id"):
                            fail("photo", "Снимок персонажа недоступен.", 409)
                        photo = required(connection, "media", target["photo_id"])["data"]
                    prepared = dialogue.prepare(connection, persona, options, source, config, photo)
            except EngineError as error:
                fail("chat", str(error), 409)
            params = {"local": True, "source": source["id"], "supersedes": supersedes}
        else:
            params = chat_params(connection, source, supersedes)
        if request_id:
            params["request_id"] = request_id
        return new_job(connection, "chat", params), prepared

    @app.get(prefix + "/messages")
    def message_page(persona: str, before: str | None = None, after: str | None = None):
        with app.state.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            if persona != active_id(connection) or (before and after):
                fail("changed", "Обновите переписку персонажа.", 409)
            return history.page(connection, before, after)

    @app.post(prefix + "/messages")
    async def send(body: Message):
        photo = None
        if body.frame:
            try:
                raw = await asyncio.to_thread(gallery.portrait_source, image_manager().storage, body.frame)
                photo = await asyncio.to_thread(reactions.normalize_photo, raw, limit=gallery.IMAGE_LIMIT)
            except (EngineError, ValueError, OSError, SyntaxError, Image.DecompressionBombError):
                fail("photo", "Не удалось открыть кадр Студии.")
        elif body.photo:
            try:
                raw = base64.b64decode(body.photo, validate=True)
                photo = await asyncio.to_thread(reactions.normalize_photo, raw)
            except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
                fail("photo", "Выберите статичный PNG, JPEG или WebP до 8 МиБ и 16 Мп.")
        with app.state.engine.begin() as connection:
            config = dialogue.settings(connection)
            if ((body.persona_id or config) and active_id(connection) != body.persona_id
                    or body.model != (config or {}).get("model") or photo and not config):
                fail("changed", "Персонаж или модель изменились. Обновите чат перед отправкой.", 409)
            existing = history.prior_request(connection, body.request_id)
            if existing:
                return public_job(existing)
            if config:
                ensure_idle(connection)
            item = {"id": identifier(), "content": body.content, "role": "user", "created_at": stamp()}
            if config:
                item["provider"] = "ollama"
            if (body.discuss or body.picture or body.scene_from or body.compare_face) and not config:
                fail("photo", "Включите локальную модель в «Модели чата».", 409)
            if body.scene_from or body.compare_face:
                if not config.get("pictures"):
                    return {"intent": "configure"}
                item["picture"] = "new"
                if body.scene_from:
                    item["scene_from"] = body.scene_from
                    item["content"] = body.content or "Увидеть эту сцену"
                else:
                    item["compare_face"] = body.compare_face
                    item["content"] = "Сравнить обработку лица на этом кадре"
            elif body.discuss:
                item["discuss"] = body.discuss
            elif config and not photo:
                intent = chat_photos.intent(body.content, body.picture)
                if intent == "edit":
                    previous = history.last_scene(connection, item["id"])
                    if previous:
                        item["base_photo"] = previous["id"]
                    else:
                        intent = "ask"
                if intent in ("ask", "describe"):
                    return {"intent": intent}
                if intent in ("new", "edit"):
                    if not config.get("pictures"):
                        return {"intent": "configure"}
                    item["picture"] = intent
            if photo:
                item["photo_id"] = identifier()
                put(connection, "media", {"id": item["photo_id"], "kind": "chat_photo", "data": photo})
            source = put(connection, "messages", item)
            job, prepared = queue_chat(connection, source, config, photo, request_id=body.request_id)
        app.state.jobs.schedule(job, prepared)
        return public_job(job)

    @app.get(prefix + "/messages/{message_id}/photo")
    def message_photo(message_id: str):
        with app.state.engine.connect() as connection:
            msg = required(connection, "messages", message_id)
            data = required(connection, "media", msg.get("photo_id", ""))
            return Response(base64.b64decode(data["data"]), media_type="image/png")

    @app.delete(prefix + "/messages/{message_id}/photo")
    async def delete_photo(message_id: str):
        with app.state.engine.begin() as connection:
            ensure_idle(connection)
            msg = required(connection, "messages", message_id)
            if not msg.get("photo_id"):
                fail("photo", "Фото не найдено.", 404)
            remove(connection, "media", msg.pop("photo_id"))
            msg.pop("scene_prompt", None)
            msg.pop("face_run", None)
            put(connection, "messages", {**msg, "photo_deleted": True})
            for source in [msg, *history.discussions(connection, message_id)]:
                for reply in history.replies(connection, source["id"]):
                    if "description" in reply:
                        reply.pop("description")
                        put(connection, "messages", reply)
        return {"deleted": True}

    @app.post(prefix + "/messages/{message_id}/retry")
    async def retry_message(message_id: str):
        with app.state.engine.begin() as connection:
            message = required(connection, "messages", message_id)
            source = required(connection, "messages", message["source"]) if message.get("source") else message
            config = dialogue.settings(connection)
            if source["role"] != "user" or source.get("photo_deleted") or message.get("photo_deleted"):
                fail("retry", "Для этого сообщения нет исходного запроса.")
            if config or source.get("provider") == "ollama":
                ensure_idle(connection)
                if not config or history.page(connection, limit=1)["messages"][-1]["id"] != message_id:
                    fail("retry", "Включите локальную модель и повторите только последнюю реплику.", 409)
            photo = required(connection, "media", source["photo_id"])["data"] if source.get("photo_id") else None
            job, prepared = queue_chat(connection, source, config, photo, message_id if message.get("source") else None)
        app.state.jobs.schedule(job, prepared)
        return public_job(job)

    @app.post(prefix + "/images/jobs")
    async def images(body: ImageRequest):
        with app.state.engine.begin() as connection:
            persona = require_persona(connection)
            options, errors = persona_settings(persona)
            for key in ("image_model_id", "workflow_id"):
                if key in errors:
                    fail("model_unavailable", errors[key], 409)
            job = new_job(connection, "image", {
                **body.model_dump(), "configuration": {
                    "image_model_id": options["image_model_id"], "workflow_id": options["workflow_id"],
                    "appearance_prompt": persona.appearance_prompt, "visual_style_prompt": persona.visual_style_prompt,
                },
            })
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
        return {"cancelled": app.state.jobs.cancel(job_id)}

    @app.patch(prefix + "/media/{media_id}")
    async def favorite(media_id: str, favorite: bool):
        with app.state.engine.begin() as connection:
            media = required(connection, "media", media_id)
            if media.get("kind") == "chat_photo":
                fail("photo", "Фотография доступна только в чате.", 404)
            return put(connection, "media", {**media, "favorite": favorite})

    @app.delete(prefix + "/media/{media_id}")
    async def delete_media(media_id: str):
        with app.state.engine.begin() as connection:
            if required(connection, "media", media_id).get("kind") == "chat_photo":
                fail("photo", "Удалите фотографию из чата.", 409)
            remove(connection, "media", media_id)
        return {"deleted": True}

    @app.get(prefix + "/memories")
    def memories(query: str = ""):
        with app.state.engine.connect() as connection:
            items = records(connection, "memories")
            if query.strip():
                return recall.rank(items, query.strip()[:300], len(items), matching=True)
            return items

    @app.get(prefix + "/memories/{memory_id}/sources")
    def memory_sources(memory_id: str):
        with app.state.engine.connect() as connection:
            item = required(connection, "memories", memory_id)
            keys = item.get("sources") or [item.get("source")]
            return [{"role": row["role"], "content": row["content"], "created_at": row["created_at"]}
                    for key in keys if key and (row := get(connection, "messages", key))]

    def save_memory(connection, body, previous=None):
        values = body.model_dump()
        if body.source:
            required(connection, "messages", body.source)
            if previous and previous.get("source") == body.source and previous.get("sources"):
                values["sources"] = previous["sources"]
        return put(connection, "memories", {
            "id": previous["id"] if previous else identifier(),
            "created_at": previous["created_at"] if previous else stamp(),
            "status": "confirmed", **values,
        })

    @app.post(prefix + "/memories")
    async def create_memory(body: Memory):
        with app.state.engine.begin() as connection:
            require_persona(connection)
            return save_memory(connection, body)

    @app.put(prefix + "/memories/{memory_id}")
    async def update_memory(memory_id: str, body: Memory):
        with app.state.engine.begin() as connection:
            return save_memory(connection, body, required(connection, "memories", memory_id))

    @app.delete(prefix + "/memories/{memory_id}")
    async def delete_memory(memory_id: str):
        with app.state.engine.begin() as connection:
            if required(connection, "memories", memory_id)["status"] == "confirmed":
                recall.forget_pending(connection)
            remove(connection, "memories", memory_id)
        return {"deleted": True}

    @app.delete(prefix + "/memories")
    async def clear_memories():
        with app.state.engine.begin() as connection:
            recall.forget_pending(connection)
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

    @app.get(prefix + "/storage")
    def storage_status():
        if storage:
            return storage.status()
        return {
            "root": str(folder.parent), "folders": {"data": str(folder)},
            "free_bytes": diagnostics(folder)["disk_free"], "can_open": False,
        }

    @app.post(prefix + "/storage/open/{key}")
    async def open_storage(key: str):
        if storage is None or key not in (DIRECTORIES.keys() | {"root"}):
            fail("storage_folder", "Каталог открывается только в установленном Velvet.", 404)
        try:
            storage.open(key)
        except (StorageError, OSError):
            fail("storage_folder", "Не удалось открыть каталог.", 409)
        return {"opened": True}

    @app.post(prefix + "/desktop/updates")
    async def open_updates():
        if storage is None or os.name != "nt":
            fail("desktop_required", "Обновления доступны в установленном Velvet для Windows.", 404)
        print("VELVET_OPEN_UPDATES", flush=True)
        return {"opened": True}

    @app.get(prefix + "/lab")
    async def lab_status():
        jobs = app.state.jobs
        if not jobs.resources:
            return {"enabled": False}
        state = await jobs.resources.status()
        if any(jobs.tests[k].get("blind") for k in jobs.cancels):
            state.update(resident=None, loaded=None)
        return {"enabled": True, **state,
                "preferences": app.state.engine_setup.preferences.model_dump(),
                "queue": [{"id": key, "phase": jobs.tests[key]["phase"]} for key in jobs.cancels]}

    @app.post(prefix + "/lab/recover")
    async def lab_recover():
        manager = app.state.jobs.resources
        if not manager:
            fail("desktop_required", "Проверка доступна в установленном Velvet.", 404)
        try:
            await manager.recover()
            return {"released": True}
        except EngineError as error:
            fail("release", str(error), 409)

    @app.post(prefix + "/lab/text")
    async def lab_text(body: TextRequest):
        try:
            return {"id": app.state.jobs.submit_test(body)}
        except EngineError as error:
            fail("test", str(error), 409)

    @app.post(prefix + "/lab/compare")
    async def compare_models(body: Comparison):
        try:
            return {"id": app.state.jobs.submit_test(body)}
        except EngineError as error:
            fail("comparison", str(error), 409)

    @app.post(prefix + "/lab/photo-models")
    async def photo_models(body: reactions.Models):
        image_manager()
        try:
            return await reactions.capabilities(body)
        except EngineError as error:
            fail("photo_models", str(error), 409)

    @app.post(prefix + "/lab/reactions")
    async def photo_reaction(body: reactions.Session):
        try:
            prepared = await asyncio.to_thread(body.prepare, image_manager().storage)
            return {"id": app.state.jobs.submit_test(prepared)}
        except EngineError as error:
            fail("reaction", str(error), 409)

    def photo_presets(**changes):
        try:
            return reactions.presets(image_manager().storage, **changes)
        except EngineError as error:
            fail("photo_presets", str(error), 409)

    @app.get(prefix + "/lab/photo-presets")
    def list_photo_presets():
        return photo_presets()

    @app.put(prefix + "/lab/photo-presets")
    def save_photo_preset(body: reactions.Preset):
        return photo_presets(save=body)

    @app.delete(prefix + "/lab/photo-presets")
    def delete_photo_preset(title: reactions.Name):
        return photo_presets(delete=title)

    @app.get(prefix + "/lab/appearances")
    def list_appearances():
        with app.state.engine.connect() as connection:
            return {"items": [{"id": item.id, "name": item.name, "appearance": item.appearance_prompt,
                               **({"outfits": item.outfits} if item.outfits else {}),
                               **({"portrait": item.portrait_reference_id} if item.portrait_reference_id else {})}
                              for item in PersonaStore(connection=connection).list()]}

    @app.get(prefix + "/lab/appearances/{persona_id}/portrait")
    def portrait(persona_id: Identifier, ref: str):
        with app.state.engine.connect() as connection:
            person = stored_persona(connection, persona_id)
            data = portrait_data(connection, person) if person.portrait_reference_id == ref else None
            if not data:
                fail("portrait", "Портрет изменился или удалён. Откройте библиотеку заново.", 404)
            return Response(base64.b64decode(data), media_type="image/webp")

    @app.post(prefix + "/lab/appearance")
    async def lab_appearance(body: AppearanceRequest):
        image_manager()
        try:
            prepared = await asyncio.to_thread(body.prepare)
            return {"id": app.state.jobs.submit_test(prepared)}
        except EngineError as error:
            fail("appearance", str(error), 409)
        except ValueError:
            fail("appearance", "Проверьте название локальной модели и выделенную область.", 422)

    @app.post(prefix + "/lab/persona")
    async def lab_persona(body: PersonaRequest):
        try:
            return {"id": app.state.jobs.submit_test(body.prepare())}
        except EngineError as error:
            fail("persona", str(error), 409)
        except ValueError:
            fail("persona", "Проверьте название локальной модели и текст анкеты.", 422)

    @app.post(prefix + "/lab/prompt")
    async def lab_prompt(body: PromptRequest):
        try:
            return {"id": app.state.jobs.submit_test(body.prepare())}
        except EngineError as error:
            fail("prompt", str(error), 409)
        except (ValueError, KeyError, OSError):
            fail("prompt", "Проверьте модель и профиль графа.", 422)

    @app.post(prefix + "/lab/benchmark")
    async def lab_benchmark(body: Benchmark):
        try:
            body.sequence()
            return {"id": app.state.jobs.submit_test(body)}
        except EngineError as error:
            fail("benchmark", str(error), 409)
        except (ValueError, KeyError, OSError):
            fail("benchmark", "Проверьте модель и профиль графа.", 422)

    def image_manager():
        manager = app.state.engine_setup
        if manager is None:
            fail("desktop_required", "Установите Velvet для Windows.", 409)
        return manager

    def scene_projects(**changes):
        try:
            return projects.projects(image_manager().storage, **changes)
        except projects.ProjectError as error:
            fail("scene_projects", str(error), 409)

    @app.get(prefix + "/lab/scene-projects")
    def list_projects():
        return scene_projects()

    @app.post(prefix + "/lab/scene-projects")
    def save_project(body: projects.Project):
        return scene_projects(save=body)

    @app.delete(prefix + "/lab/scene-projects/{key}")
    def delete_project(key: str):
        return scene_projects(delete=key)

    def prompt_library(**changes):
        try:
            return prompts.library(image_manager().storage, **changes)
        except prompts.LibraryError as error:
            fail("prompt_library", str(error), 409)

    @app.get(prefix + "/lab/prompts")
    def list_prompts():
        return prompt_library()

    @app.post(prefix + "/lab/prompts")
    def save_prompt(body: prompts.Bookmark):
        return prompt_library(add=body)

    @app.delete(prefix + "/lab/prompts/{key}")
    def delete_prompt(key: str):
        return prompt_library(delete=key)

    def prompt_history(**changes):
        try:
            return prompts.history(image_manager().storage, **changes)
        except prompts.LibraryError as error:
            fail("prompt_history", str(error), 409)

    @app.get(prefix + "/lab/prompt-history")
    def recent_prompts():
        return prompt_history()

    @app.post(prefix + "/lab/prompt-history")
    def record_prompt(body: prompts.HistoryText):
        return prompt_history(add=body)

    @app.put(prefix + "/lab/prompt-history")
    def configure_history(body: prompts.HistorySetting):
        return prompt_history(enabled=body.enabled)

    @app.delete(prefix + "/lab/prompt-history")
    def clear_history():
        return prompt_history(clear=True)

    @app.post(prefix + "/lab/loras/inspect")
    def inspect_adapters(body: loras.Selection):
        try:
            return loras.inspect(image_manager().storage, body)
        except EngineError as error:
            fail("lora_header", str(error), 409)

    @app.post(prefix + "/lab/models/inspect")
    def inspect_image_model(body: model_inspector.Selection):
        manager = image_manager()
        try:
            sample = app.state.jobs.resources.monitor.snapshot()
            return model_inspector.inspect(manager.storage, body, sample, manager.preferences.protection.limit)
        except EngineError as error:
            fail("model_header", str(error), 409)
        except (ValueError, OSError, RuntimeError):
            fail("model_header", "Не удалось проверить заголовок Safetensors. Проверьте формат и полноту файла.", 422)

    @app.put(prefix + "/lab/models/notes")
    def update_model_note(body: model_notes.Edit):
        try:
            return model_notes.library(image_manager().storage, body)
        except EngineError as error:
            fail("model_notes", str(error), 409)

    @app.get(prefix + "/lab/ollama/notes")
    def list_text_notes():
        try:
            return model_notes.library(image_manager().storage, text_models=True)
        except EngineError as error:
            fail("model_notes", str(error), 409)

    @app.put(prefix + "/lab/ollama/notes")
    def update_text_note(body: model_notes.TextEdit):
        try:
            return model_notes.library(image_manager().storage, body, text_models=True)
        except EngineError as error:
            fail("model_notes", str(error), 409)

    def gallery_call(operation, *args, **kwargs):
        try:
            return operation(image_manager().storage, *args, **kwargs)
        except EngineError as error:
            fail("gallery", str(error), 409)
        except (OSError, ValueError, Image.DecompressionBombError):
            fail("gallery", "Проверьте PNG, доступ к папке Галереи и место на диске.", 409)

    @app.post(prefix + "/gallery/{key}/portrait")
    def save_portrait(key: str, owner: Identifier, version: int, consent: bool = False):
        if not consent:
            fail("consent", "Подтвердите возраст и право использования.")
        raw = gallery_call(gallery.portrait_source, key)
        pixels = reference_pixels(raw)
        digest = hashlib.sha256(raw).hexdigest()
        with app.state.engine.begin() as connection:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            person = require_persona(connection)
            if owner != person.id or version != person.version:
                fail("profile_version", "Активная анкета изменилась. Откройте Галерею заново.", 409)
            match = next((r for r in records(connection, "references") if r["sha256"] == digest), None)
            ref = match or add_reference(connection, raw, pixels)
            if person.portrait_reference_id != ref["id"]:
                put(connection, "versions", {**legacy_profile(person), "id": identifier()})
                if not person.portrait_reference_id and not person.avatar_reference_id and person.reference_ids:
                    person.avatar_reference_id = person.reference_ids[0]
                if ref["id"] not in person.reference_ids:
                    person.reference_ids.append(ref["id"])
                person.portrait_reference_id = ref["id"]
                person.version += 1
                PersonaStore(connection=connection).save(person)
        return {"saved": True}

    @app.get(prefix + "/gallery")
    def gallery_list(tests: bool = False, trash: bool = False):
        return gallery_call(gallery.listing, tests, trash)

    @app.post(prefix + "/gallery/batch")
    def gallery_batch(body: gallery.Batch):
        return gallery_call(gallery.batch, body)

    @app.post(prefix + "/gallery/{key}/reveal")
    def gallery_reveal(key: gallery.Key, tests: bool = False):
        path = gallery_call(picture_path, key, studio=not tests)
        if os.name != "nt" or not path.is_file():
            fail("gallery", "Файл недоступен в Проводнике.", 409)
        try:
            subprocess.Popen([str(Path(os.environ["SystemRoot"]) / "explorer.exe"), "/select,", str(path)])
        except (OSError, KeyError):
            fail("gallery", "Не удалось открыть Проводник.", 409)
        return {"opened": True}

    @app.get(prefix + "/gallery/{key}/thumbnail")
    def gallery_thumbnail(key: str, tests: bool = False, trash: bool = False):
        path = gallery_call(picture_path, key, studio=not tests, trash=trash)
        try:
            return Response(gallery.image_bytes(path, thumbnail=True), media_type="image/jpeg")
        except (EngineError, OSError, ValueError, Image.DecompressionBombError):
            fail("gallery", "Предпросмотр недоступен.", 404)

    @app.post(prefix + "/gallery/import/{key}")
    def import_test_image(key: str):
        return gallery_call(gallery.import_test, key)

    @app.get(prefix + "/gallery/{key}")
    def gallery_detail(key: str, tests: bool = False):
        return gallery_call(gallery.item, key, tests=tests)

    @app.patch(prefix + "/gallery/{key}")
    def gallery_edit(key: str, body: gallery.Edit):
        return gallery_call(gallery.item, key, edit=body)

    @app.delete(prefix + "/gallery/{key}")
    def gallery_delete(key: str):
        return gallery_call(gallery.item, key, delete=True)

    @app.put(prefix + "/lab/models/picks")
    def update_model_pick(body: model_picks.Edit):
        try:
            return model_picks.preferences(image_manager().storage, body)
        except EngineError as error:
            fail("model_picks", str(error), 409)

    @app.get(prefix + "/lab/images")
    def image_settings():
        manager = image_manager()
        try:
            result = image_graphs.describe(manager.storage)
            try:
                result["picks"] = model_picks.preferences(manager.storage)
            except EngineError as error:
                result["picks_error"] = str(error)
            try:
                result["notes"] = model_notes.library(manager.storage)
            except EngineError as error:
                result["notes_error"] = str(error)
            return result
        except (EngineError, OSError, ValueError, KeyError, TypeError):
            fail("image_library", "Проверьте Data/image-models.json и комплектные графы Velvet.", 409)

    @app.put(prefix + "/lab/images")
    def save_image_settings(body: image_graphs.ImageLibrary):
        manager = image_manager()
        try:
            with manager.operation("comfyui", "preferences"):
                image_graphs.validate_library(body)
                write_json(image_graphs.settings_path(manager.storage), body.model_dump(exclude_none=True))
            return {"saved": True}
        except EngineError as error:
            fail("image_library", str(error), 409)
        except (OSError, ValueError, KeyError, TypeError):
            fail("image_library", "Не удалось записать профили. Проверьте компоненты и параметры.", 409)

    @app.post(prefix + "/lab/images")
    async def lab_image(body: ImageTest):
        return submit_image(body, studio=False)

    @app.post(prefix + "/studio/images")
    async def studio_image(body: ImageTest):
        return submit_image(body, studio=True)

    def submit_image(body, *, studio):
        image_manager()
        try:
            image_graphs.build(body.binding, body.params)
            return {"id": app.state.jobs.submit_test(body, studio=studio)}
        except EngineError as error:
            fail("image", str(error), 409)
        except (OSError, ValueError, KeyError, TypeError):
            fail("image", "Не удалось проверить целостность графа.", 409)

    @app.get(prefix + "/lab/images/{key}")
    def lab_picture(key: str):
        return picture(key, studio=False)

    @app.get(prefix + "/studio/images/{key}")
    def studio_picture(key: str):
        return picture(key, studio=True)

    def picture(key, *, studio):
        manager = image_manager()
        try:
            path = picture_path(manager.storage, key, studio=studio)
            if path.stat().st_size <= 16 * 1024 * 1024:
                return Response(path.read_bytes(), media_type="image/png")
        except (EngineError, OSError):
            pass
        fail("image_missing", "Изображение недоступно.", 404)

    @app.get(prefix + "/lab/jobs/{key}")
    async def lab_job(key: str):
        job = app.state.jobs.tests.get(key)
        if not job:
            fail("unknown_test", "Тест завершён или не найден.", 404)
        return job

    @app.get(prefix + "/lab/jobs/{key}/events")
    async def lab_events(key: str):
        await lab_job(key)
        return StreamingResponse(app.state.jobs.test_events(key), media_type="text/event-stream",
                                 headers={"X-Accel-Buffering": "no"})

    @app.post(prefix + "/lab/jobs/{key}/cancel")
    async def lab_cancel(key: str):
        await lab_job(key)
        return {"requested": app.state.jobs.cancel_test(key)}

    @app.delete(prefix + "/lab/jobs/{key}")
    async def lab_forget(key: str):
        if key in app.state.jobs.cancels:
            fail("busy", "Сначала остановите тест.", 409)
        app.state.jobs.forget_test(key)
        return {"deleted": True}

    @app.get(prefix + "/engines")
    def engine_status():
        manager = app.state.engine_setup
        try:
            return manager.status() if manager else {"enabled": False}
        except (EngineError, OSError) as error:
            fail("engine_setup", engine_issue(error), 409)

    def import_operation(operation, *args):
        try:
            return operation(image_manager(), *args)
        except EngineError as error:
            fail("ollama_import", str(error), 409)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            fail("ollama_import", "Проверьте папки, свободное место и доступ к файлам. Повторите поиск.", 409)

    @app.post(prefix + "/engines/ollama/find")
    def find_ollama(browse: bool = False):
        return import_operation(ollama_import.scan, browse)

    @app.post(prefix + "/engines/ollama/import")
    def import_ollama(body: ollama_import.Selection):
        return import_operation(ollama_import.transfer, body)

    @app.post(prefix + "/engines/cancel")
    def cancel_engine_import():
        manager = app.state.engine_setup
        if manager is None:
            fail("desktop_required", "Управление движками доступно в установленном Velvet для Windows.", 404)
        try:
            kind = manager.request_cancel()
            record(storage, kind, "cancel")
            return {"message": "Отменяем импорт…"}
        except EngineError as error:
            fail("engine_setup", engine_issue(error), 409)

    @app.post(prefix + "/engines/preferences")
    def engine_preferences(body: Preferences):
        manager = app.state.engine_setup
        if manager is None:
            fail("desktop_required", "Управление движками доступно в установленном Velvet для Windows.", 404)
        try:
            return manager.save(body)
        except (EngineError, OSError) as error:
            fail("engine_setup", engine_issue(error), 409)

    @app.post(prefix + "/engines/{kind}/{action}")
    def engine_setup(kind: Literal["ollama", "comfyui"],
                     action: Literal["install", "attach", "discover", "open", "probe",
                                     "start", "stop", "restart", "models", "scan"]):
        manager = app.state.engine_setup
        if manager is None:
            fail("desktop_required", "Управление движками доступно в установленном Velvet для Windows.", 404)
        try:
            result = manager.run(kind, action)
            record(storage, kind, action, "cancelled" if result.get("message") == "Выбор отменён." else "ok")
            return result
        except EngineBusy as error:
            fail("engine_busy", str(error), 409)
        except (EngineError, OSError, subprocess.SubprocessError) as error:
            record(storage, kind, action, "timeout" if isinstance(error, subprocess.TimeoutExpired) else "error")
            fail("engine_setup", engine_issue(error), 409)

    @app.post(prefix + "/desktop/logs/{action}")
    def logs(action: Literal["collect", "open", "clear"], confirmed: bool = False):
        if storage is None or os.name != "nt":
            fail("desktop_required", "Журналы доступны в установленном Velvet.", 404)
        if action == "clear" and not confirmed:
            fail("confirm_required", "Подтвердите очистку журналов.", 409)
        try:
            return {"message": manage_logs(storage, action)}
        except (OSError, RuntimeError, subprocess.SubprocessError):
            fail("logs", "Проверьте доступ к папке журналов и свободное место.", 409)

    @app.post(prefix + "/desktop/frontend/{kind}")
    def frontend_error(kind: Literal["exception", "rejection"]):
        record(storage, "frontend", kind, "error")
        return {"recorded": storage is not None}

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
        if app.state.jobs.dialogues:
            fail("busy", "Сначала остановите ответ персонажа.", 409)
        with app.state.engine.begin() as connection:
            for collection in COLLECTIONS:
                remove(connection, collection, all_personas=True)
        return {"deleted": True}

    if assets.is_dir():
        app.mount("/", StaticFiles(directory=assets, html=True), name="web")
    return app
