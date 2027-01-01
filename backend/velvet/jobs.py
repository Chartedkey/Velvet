import asyncio
import json
import time
from datetime import datetime, timezone
from uuid import uuid4

from . import recall
from .chat_photos import RequestedPhoto
from .ai_lab.appearance import PhotoDraft
from .ai_lab.assistant import Draft
from .ai_lab.comparison import Comparison
from .ai_lab.comfy import ImageTest
from .ai_lab.performance import Benchmark, image_report, measurement, reason
from .ai_lab.ollama import MemoryLimit, StructuredRequest
from .ai_lab.persona_assistant import PersonaDraft
from .ai_lab.resource import ResourceManager
from .ai_lab.reactions import Session
from .engines import EngineError
from .db import active_id, get, put, records
from .providers import PROFILES, MockProvider
from .support import record


def stamp():
    return datetime.now(timezone.utc).isoformat()


def identifier():
    return f"{stamp()}-{uuid4().hex[:12]}"


ACTIVE = {"queued", "running"}


class Jobs:
    def __init__(self, engine, storage=None, manager=None):
        self.storage = storage
        self.engine = engine
        self.slot = asyncio.Lock()
        self.tasks = set()
        self.provider = MockProvider()
        self.resources = ResourceManager(manager) if manager else None
        # Test prompts are held only by the active coroutine. Results never enter the persona DB.
        self.tests = {}
        self.cancels = {}
        self.test_tasks = {}
        self.photo_retries = {}
        self.dialogues = {}

    def forget_test(self, key):
        self.tests.pop(key, None)
        self.photo_retries.pop(key, None)

    def submit_test(self, body, *, studio=False):
        if self.dialogues:
            raise EngineError("Дождитесь ответа персонажа или остановите его в чате.")
        if not self.resources:
            raise EngineError("Тест доступен в установленном Velvet для Windows.")
        if self.resources.state == "blocked":
            raise EngineError("Проверьте освобождение памяти в разделе «Обзор».")
        if ((isinstance(body, (Benchmark, Comparison, Session)) and self.cancels)
                or any(self.tests[k]["kind"] in ("benchmark", "comparison", "reaction") for k in self.cancels)):
            raise EngineError("Для серии нужна свободная очередь. Дождитесь окончания теста.")
        if len(self.cancels) >= 4:
            raise EngineError("Очередь заполнена. Дождитесь завершения теста.")
        if isinstance(body, Session) and body.retry:
            body.resume(self.photo_retries.get(body.retry))
            self.forget_test(body.retry)
        for key in list(self.tests):
            if key not in self.cancels and len(self.tests) >= 12:
                self.forget_test(key)
        key = uuid4().hex
        kinds = {ImageTest: "image", Draft: "prompt", PhotoDraft: "appearance", PersonaDraft: "persona",
                 Benchmark: "benchmark",
                 Comparison: "comparison", Session: "reaction"}
        job = self.tests[key] = {
            "id": key, "kind": kinds.get(type(body), "text"),
            "status": "queued", "phase": "queued", "text": "",
            "error": None, "metrics": {}, "created": time.monotonic(),
        }
        if studio:
            job["studio"] = True
        cancel = self.cancels[key] = asyncio.Event()
        task = asyncio.create_task(self.run_test(job, body, cancel))
        self.test_tasks[key] = task
        task.add_done_callback(lambda _: self.test_tasks.pop(key, None))
        return key

    def cancel_test(self, key):
        signal = self.cancels.get(key)
        if not signal:
            return False
        signal.set()
        if self.tests[key]["phase"] == "queued":
            self.test_tasks[key].cancel()
            self.tests[key].update(phase="cancelled", status="cancelled")
            self.cancels.pop(key, None)
        return True

    async def run_test(self, job, body, cancel):
        try:
            if isinstance(body, ImageTest):
                job["report"] = image_report(body)
            if isinstance(body, (Benchmark, Comparison)):
                await body.run(self.resources, job, cancel)
            else:
                await self.resources.execute(job, body, cancel)
            job["status"] = "cancelled" if cancel.is_set() and not job.get("image") else "completed"
        except Exception as error:
            job.setdefault("reason", reason(error))
            if isinstance(error, MemoryLimit):
                record(self.storage, "resources", job["reason"], "error")
            engine = "ComfyUI" if job["kind"] == "image" else "Ollama"
            if isinstance(body, Benchmark):
                engine = "движка"
            job.update(status="failed", error=str(error) if isinstance(error, EngineError)
                       else f"Нет корректного ответа {engine}. Проверьте локальный API и модель.")
        finally:
            job["metrics"]["total_ms"] = round((time.monotonic() - job.get("started", job["created"])) * 1000)
            if isinstance(body, StructuredRequest) and job["status"] != "completed":
                for field in ("appearance", "draft", "proposal"):
                    job.pop(field, None)
            if isinstance(body, Session) and job["status"] != "completed":
                job.pop("answers", None)
                if job["status"] == "failed" and body._checkpoint and job.get("stage"):
                    self.photo_retries[job["id"]] = body._checkpoint
                    job["retry"] = job["id"]
            if isinstance(body, Draft):
                job["text"] = ""
            job["phase"] = job["status"]
            if isinstance(body, ImageTest) and "report" in job:
                job["report"]["runs"].append(measurement(job))
            self.cancels.pop(job["id"], None)
            result = {"failed": "error", "cancelled": "cancelled"}.get(job["status"], "ok")
            record(self.storage, "resources", job["kind"], result)

    async def test_events(self, key):
        previous = None
        while key in self.tests:
            job = self.tests[key]
            # Sending a frame yields to the job. Stop only after sending its terminal snapshot.
            terminal = job["status"] not in ACTIVE
            data = json.dumps(job, ensure_ascii=False)
            if data != previous:
                yield f"data: {data}\n\n"
                previous = data
            if terminal:
                return
            await asyncio.sleep(0.08)

    def create(self, connection, kind, params, profile):
        return put(connection, "jobs", {
            "id": identifier(), "kind": kind, "params": params, "profile": profile,
            "status": "queued", "text": "", "result": None, "error": None,
        })

    def schedule(self, job, dialogue=None):
        if dialogue:
            self.dialogues[job["id"]] = dialogue
        task = asyncio.create_task(self.run(job))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def update(self, job_id, **changes):
        with self.engine.begin() as connection:
            current = get(connection, "jobs", job_id)
            if current and current["status"] in ACTIVE:
                return put(connection, "jobs", {**current, **changes})
        return None

    def cancel(self, key):
        if chat := self.dialogues.get(key):
            chat.cancel.set()
            return True
        return bool(self.update(key, status="cancelled"))

    async def close(self):
        for chat in self.dialogues.values():
            chat.cancel.set()
        for event in self.cancels.values():
            event.set()
        if not self.dialogues:
            for task in self.tasks:
                task.cancel()
        await asyncio.gather(*self.tasks, *self.test_tasks.values(), return_exceptions=True)
        if self.resources:
            await self.resources.close()

    async def local_reply(self, key, params, chat):
        try:
            if isinstance(chat, RequestedPhoto):
                output = await chat.run(self.resources, self.resources.engines.storage)
                if chat.cancel.is_set():
                    self.update(key, status="cancelled")
                    return
                photo, result = output
                result.update(role="assistant", provider="ollama", source=params["source"],
                              supersedes=params.get("supersedes"))
                self.finish(key, "messages", result, photo=photo, owner=chat.owner)
                return
            runtime = dict(id=key, created=time.monotonic(), kind="chat", metrics={})
            await self.resources.execute(runtime, chat, chat.cancel)
            if chat.cancel.is_set() and chat.stage != "review":
                self.update(key, status="cancelled")
                return
            result = {"role": "assistant", "provider": "ollama", "source": params["source"],
                      "supersedes": params.get("supersedes"), "content": chat.step["text"],
                      "limited": bool(chat.step["metrics"].get("limited"))}
            result.update(usage=chat.usage, reviewable=chat.reviewable and not result["limited"],
                          review_failed=chat.review_failed)
            if chat.description:
                result["description"] = chat.description
            self.finish(key, "messages", result, chat)
        except Exception as error:
            if chat.cancel.is_set() and self.resources.state != "blocked":
                self.update(key, status="cancelled")
                return
            fallback = "Проверьте локальную модель Ollama и повторите запрос."
            if chat.stage in ("photo_render", "photo_face"):
                fallback = "Проверьте ComfyUI, модель Студии и место на диске."
            message = str(error) if isinstance(error, EngineError) else fallback
            self.update(key, status="failed", error={"code": "local_chat", "message": message})

    async def run(self, job):
        job_id = job["id"]
        params = job["params"]
        try:
            async with self.slot:
                if not self.update(job_id, status="running"):
                    return
                if job_id in self.dialogues:
                    await self.local_reply(job_id, params, self.dialogues[job_id])
                elif job["kind"] == "chat":
                    words = list(self.provider.reply(params["character"], params["message"], params["memory"]))
                    output = []
                    delay = 0.9 / min(len(words), PROFILES[job["profile"]]["chunks"])
                    for word in words:
                        await asyncio.sleep(delay)
                        output.append(word)
                        if not self.update(job_id, text=" ".join(output)):
                            return
                    await asyncio.sleep(0.08)
                    self.finish(job_id, "messages", {
                        "role": "assistant", "content": " ".join(output), "source": params["source"],
                        "supersedes": params.get("supersedes"), "provider": "mock",
                    })
                else:
                    await asyncio.sleep(1.0)
                    if params["simulate_oom"]:
                        record(self.storage, "resources", "mock_oom", "error")
                        self.update(job_id, status="failed", error={
                            "code": "out_of_memory", "message": "Демо: недостаточно VRAM. Уменьшите размер или выберите экономный профиль.",
                        })
                        return
                    self.finish(job_id, "media", {
                        "url": self.provider.illustration(params["prompt"]), "favorite": False,
                        "parameters": {key: value for key, value in params.items() if key != "configuration"}, "provider": "mock",
                    })
        except Exception:
            record(self.storage, "resources", "mock_job", "error")
            self.update(job_id, status="failed", error={"code": "job_failed", "message": "Демо-задача завершилась ошибкой. Повторите попытку."})

        finally:
            self.dialogues.pop(job_id, None)

    def finish(self, job_id, collection, result, chat=None, *, photo=None, owner=None):
        with self.engine.begin() as connection:
            current = get(connection, "jobs", job_id)
            if not current or current["status"] != "running":
                return
            if photo:
                if active_id(connection) != owner:
                    raise EngineError("Персонаж изменился. Откройте исходный чат.")
                result["photo_id"] = identifier()
                put(connection, "media", {"id": result["photo_id"], "kind": "chat_photo", "data": photo})
            result = put(connection, collection, {**result, "id": identifier(), "created_at": stamp()})
            if chat and chat.episode:
                recall.store(connection, chat.episode, chat.drafts, records(connection, "memories"), identifier, stamp)
            if collection == "media" and current["params"]["in_chat"]:
                put(connection, "messages", {
                    "id": identifier(), "role": "assistant", "content": "Демо-иллюстрация",
                    "media_id": result["id"], "provider": "mock", "created_at": stamp(),
                })
            put(connection, "jobs", {**current, "status": "completed", "result": result["id"]})

    async def events(self, job_id):
        previous = None
        while True:
            with self.engine.connect() as connection:
                job = get(connection, "jobs", job_id)
                if job and job["status"] == "completed" and job["params"].get("local"):
                    reply = get(connection, "messages", job["result"])
                    if reply:
                        job["text"] = reply["content"]
            if job is None:
                return
            public = public_job(job)
            chat = self.dialogues.get(job_id)
            if chat and job["status"] in ACTIVE:
                public["stage"] = "stopping" if chat.cancel.is_set() else chat.stage
                if isinstance(chat, RequestedPhoto) and public["stage"] == "photo_render":
                    if chat.step.get("original"):
                        public["stage"] = "photo_face"
                    if chat.step.get("steps"):
                        public["steps"] = chat.step["steps"]
                if chat.stage in ("reply", "review"):
                    public["text"] = chat.step.get("text", "")
            if public != previous:
                yield f"data: {json.dumps(public, ensure_ascii=False)}\n\n"
                previous = public
            if job["status"] not in ACTIVE:
                return
            await asyncio.sleep(0.08)

def public_job(job):
    result = {key: value for key, value in job.items() if key not in {"params", "_persona"}}
    if job.get("params", {}).get("local"):
        result["local"] = True
    return result
