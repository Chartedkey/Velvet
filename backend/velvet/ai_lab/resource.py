"""One real GPU owner for the lifetime of the desktop process (see desktop_lease)."""
import asyncio
import time
from contextlib import suppress

import httpx

from ..dialogue import Dialogue
from ..engine_catalog import local_ollama_name, ollama_entries
from ..engine_runtime import owns_listener
from ..engines import EngineError
from ..support import record
from . import comfy, memory, ollama
from .appearance import PhotoDraft
from .reactions import PhotoTurn, Session
from .assistant import Draft
from .guard import SafetyStop, trace, validate_sample
from .ollama import number
from .telemetry import MIB, RAM_RESERVE, VRAM_RESERVE, Monitor

SAMPLE_INTERVAL = 0.25
RELEASE_TIMEOUT = 30
COMFY_MEMORY_WAIT = 12
INFERENCE_TIMEOUT = 600


def check_capacity(sample, needed=0, hint=None, reserve=VRAM_RESERVE):
    gpu = sample["gpu"]
    validate_sample(sample)
    if gpu["free"] < needed + reserve:
        raise SafetyStop(
            "preflight" if needed else "vram_strict",
            f"Свободно {gpu['free']} МиБ VRAM. Оценка с резервом — {needed + reserve} МиБ. "
            f"Не хватает {needed + reserve - gpu['free']} МиБ. "
            + (hint or "Уменьшите контекст или освободите видеопамять."),
            free_mib=gpu["free"],
        )


def block_count(info):
    metadata = info.get("model_info")
    if isinstance(metadata, dict):
        blocks = number(metadata, str(metadata.get("general.architecture")) + ".block_count")
        if blocks and 2 <= blocks <= 1024:
            return blocks
    raise EngineError("Ollama не сообщила число слоёв модели. Обновите Ollama или выберите «Только GPU».")


def plan_split(sample, weights, scratch, blocks):
    # Approximation only. Layers vary in size, especially for MoE and vision models.
    validate_sample(sample)
    budget = sample["gpu"]["free"] - VRAM_RESERVE - scratch - 512
    layers = max(1, min(blocks * 4 // 5, budget * blocks // weights))
    return layers, (weights * layers + blocks - 1) // blocks + scratch + 512


def installed(name):
    items = ollama_entries("/api/tags")
    # Keep the spelling reported by the running server for show, load, chat and release.
    matches = [item for item in items if local_ollama_name(item) == name]
    if not matches:
        matches = [item for item in items
                   if (item_name := local_ollama_name(item)) and item_name.casefold() == name.casefold()]
    if not matches:
        raise EngineError("Выбранной модели нет в текущем списке локальных моделей Ollama. "
                          "Обновите список. Если модель исчезла, проверьте, где Ollama хранит модели. "
                          "Velvet запускает Ollama с папкой Models/LLM.")
    if len(matches) != 1:
        raise EngineError("Ollama вернула несколько совпадений. Обновите список и выберите точное имя модели.")
    item = matches[0]
    size = number(item, "size")
    if not size:
        raise EngineError("Модель найдена, но Ollama не сообщила её размер или вернула 0 байт. "
                          "Проверьте завершение загрузки в ollama list и обновите список.")
    digest = item.get("digest")
    if not isinstance(digest, str) or not digest:
        raise EngineError("Не удалось подтвердить локальную модель.")
    return local_ollama_name(item), digest, size


class ResourceManager:
    def __init__(self, engines):
        self.engines = engines
        self.storage = engines.storage
        self.active_profile = None
        self.ollama_version = None
        self.monitor = Monitor(self.storage.root)
        self.lock = asyncio.Lock()
        self.state = "idle"
        self.resident = None
        self.owner = None
        self.pending_image = None
        self.current = None
        self.waiting = 0
        self.active_id = None

    def blocked(self):
        self.state = "blocked"
        record(self.storage, "resources", "blocked", "error")

    def controlled(self):
        child = self.engines.children.get("ollama")
        return child if child and child.alive() and owns_listener(child, 11434) else None

    async def require_owner(self):
        if self.owner is None or await asyncio.to_thread(self.controlled) is not self.owner:
            raise EngineError("Для теста закройте внешнюю Ollama через значок в трее и запустите её из Velvet.")

    async def status(self):
        data = await asyncio.to_thread(self.monitor.snapshot)
        resident = self.resident
        loaded = None
        if resident and self.state == "idle":
            try:
                await self.require_owner()
                rows = await asyncio.to_thread(ollama_entries, "/api/ps")
                loaded = any(row.get("digest") == resident[1] for row in rows)
            except (EngineError, OSError):
                pass
        return {**data, "state": self.state, "waiting": self.waiting, "active_id": self.active_id,
                "resident": resident[0] if resident and loaded is not False else None, "loaded": loaded,
                "vram_reserve": VRAM_RESERVE, "ram_reserve": RAM_RESERVE,
                "owned": {kind: self.engines.owned(kind) for kind in ("ollama", "comfyui")}}

    async def sample(self, metrics):
        sample = await asyncio.to_thread(self.monitor.snapshot)
        gpu = sample["gpu"]
        if self.current is not None:
            trace(self.current, sample)
        if gpu["source"] == "nvml" and type(gpu.get("free")) is int:
            if "before_free" in metrics:
                metrics["used_mib"] = max(metrics.get("used_mib", 0), metrics["before_free"] - gpu["free"])
            metrics["peak_vram"] = max(metrics.get("peak_vram", 0), gpu["total"] - gpu["free"])
        metrics["peak_ram"] = max(metrics.get("peak_ram", 0), sample["ram_total"] - sample["ram_free"])
        return sample

    async def watch(self, metrics, guard=None):
        while True:
            sample = await self.sample(metrics)
            if guard:
                guard.observe(sample, time.monotonic())
            else:
                check_capacity(sample)
            await asyncio.sleep(SAMPLE_INTERVAL)

    async def stable(self, needed=0, metrics=None, hint=None, reserve=VRAM_RESERVE, ram_needed=0):
        for i in range(3):
            if i:
                await asyncio.sleep(SAMPLE_INTERVAL)
            sample = await self.sample(metrics if metrics is not None else {})
            check_capacity(sample, needed, hint, reserve)
            if sample["ram_free"] < RAM_RESERVE + ram_needed:
                raise SafetyStop("ram_limit", f"Свободно {sample['ram_free']} МиБ RAM. Для смешанной загрузки "
                                 f"с резервом нужно около {RAM_RESERVE + ram_needed} МиБ. Закройте лишние приложения.")

        return sample

    async def wait_capacity(self, job, cancel, needed, hint, reserve, ram):
        deadline = time.monotonic() + COMFY_MEMORY_WAIT
        metrics = job["metrics"]
        try:
            while not cancel.is_set():
                try:
                    return await self.stable(needed, metrics, hint, reserve, ram)
                except SafetyStop as error:
                    if error.reason != "preflight":
                        raise
                    metrics["shortage_mib"] = needed + reserve - error.free_mib
                    if metrics["shortage_mib"] > 512 or time.monotonic() >= deadline:
                        raise
                    job["phase"] = "waiting_vram"
                    metrics["memory_rechecks"] = metrics.get("memory_rechecks", 0) + 1
                    await asyncio.sleep(SAMPLE_INTERVAL)
        finally:
            if job["phase"] == "waiting_vram":
                job["phase"] = "checking"

    async def release(self, api):
        self.state = "releasing"
        record(self.storage, "resources", "release")
        try:
            async with asyncio.timeout(RELEASE_TIMEOUT):
                if self.resident and self.owner and self.owner.alive():
                    name, digest = self.resident[:2]
                    await self.require_owner()
                    if any(row["digest"] == digest for row in await ollama.loaded(api)):
                        result = await ollama.call(api, "/api/generate", {
                            "model": name, "keep_alive": 0, "stream": False,
                        })
                        if result.get("done") is not True:
                            raise ValueError
                    while any(row["digest"] == digest for row in await ollama.loaded(api)):
                        await asyncio.sleep(SAMPLE_INTERVAL)
                while True:
                    try:
                        released = await self.stable(metrics=self.current["metrics"] if self.current else None)
                        if self.current:
                            self.current["metrics"]["after_free"] = released["gpu"]["free"]
                        break
                    except SafetyStop as error:
                        if error.reason == "telemetry":
                            raise
                        await asyncio.sleep(SAMPLE_INTERVAL)
        except Exception as error:
            self.blocked()
            raise EngineError("Освобождение памяти не подтверждено. Проверьте Ollama и нажмите «Проверить заново».") from error
        self.resident = None
        self.state = "idle"

    async def recover(self):
        if self.lock.locked() or self.waiting:
            raise EngineError("Сначала завершите текущую задачу.")
        async with self.lock:
            with self.engines.operation("ollama", "release"):
                if self.pending_image:
                    await self.pending_image.recover()
                async with ollama.client() as api:
                    await self.release(api)
                    record(self.storage, "resources", "recover")

    async def resolve_model(self, api, body, job):
        job["phase"] = "checking"
        await self.require_owner()
        name, digest, size = await asyncio.to_thread(installed, body.model)
        body.model = name
        info = await ollama.call(api, "/api/show", {"model": name})
        if info.get("remote_host") or info.get("remote_model"):
            raise EngineError("Для теста доступны только локальные модели.")
        caps = info.get("capabilities")
        if (isinstance(body, PhotoDraft) or isinstance(body, PhotoTurn) and body.image) and (
                not isinstance(caps, list) or "vision" not in caps):
            raise EngineError("Ollama не подтвердила поддержку изображений (vision). Выберите другую локальную модель.")
        if isinstance(caps, list) and "completion" not in caps:
            raise EngineError("Выберите текстовую модель с поддержкой диалога.")
        if body.think is not None and isinstance(caps, list) and "thinking" not in caps:
            raise EngineError("Эта модель не поддерживает выбор размышления. Используйте «Авто».")
        if isinstance(body, PhotoTurn):
            if body.thinking != "auto" and isinstance(caps, list) and "thinking" in caps:
                body.think = body.thinking == "on"
            elif body.thinking == "on":
                raise EngineError("Модель не подтвердила поддержку размышления. Выберите «Авто».")
        elif (isinstance(body, (Draft, PhotoDraft)) or job.get("benchmark") or job.get("comparison") or job.get("conversation")) and isinstance(caps, list) and "thinking" in caps:
            body.think = False
        return digest, size, block_count(info) if self.engines.preferences.ollama_ram else None

    async def prepare_prompt(self, api, body, job, cancel):
        # Wait for the worker under the GPU lock, even if cancellation arrives
        # while Windows is stopping the process. Do not stop for invalid models.
        model = await self.resolve_model(api, body, job)
        settings = self.engines.preferences
        if (settings.auto_start and settings.stop_comfy_for_prompt
                and self.engines.owned("comfyui") and not cancel.is_set()):
            job["phase"] = "comfy_stop"
            await asyncio.to_thread(self.engines.stop, "comfyui", prompt_cancel=cancel)
            if not self.engines.owned("comfyui"):
                record(self.storage, "comfyui", "stop")
                job["comfy_stopped"] = True
                job["phase"] = "waiting_vram"
        return model

    async def generate(self, api, body, job, cancel, model=None):
        self.state = "running"
        digest, size, blocks = model or await self.resolve_model(api, body, job)
        name, metrics = body.model, job["metrics"]
        requested = (name, digest, body.options.num_ctx)
        if self.resident and (job.get("calibrate") or self.resident[:3] != requested or (self.resident[3] is None) != (blocks is None)):
            job["phase"] = "releasing"
            await self.release(api)
            self.state = "running"
        rows = await ollama.loaded(api)
        if rows and (not self.resident or any(row["digest"] != digest for row in rows)):
            raise EngineError("В Ollama уже загружена сторонняя модель. Завершите её работу перед тестом.")
        # Preliminary headroom for weights, context and scratch. Verify actual placement before sending text.
        weights = (size + MIB - 1) // MIB
        layers = self.resident[3] if rows else None
        scratch = 512 + body.options.num_ctx // 8
        image = isinstance(body, PhotoDraft) or isinstance(body, PhotoTurn) and body.image
        visual = 512 if image else 0  # Headroom for the image projector and visual tokens.
        scratch += visual
        needed = visual if rows else weights + scratch
        key = None
        if not rows and not blocks and not visual:
            gpu_info = (await self.sample(metrics))["gpu"]
            key = memory.profile_key(gpu_info, digest, size, body.options.num_ctx, self.ollama_version)
            if key:
                measured = await asyncio.to_thread(memory.profiles, self.storage, key)
                needed = memory.forecast(needed, measured, job.get("calibrate"))
                if measured:
                    metrics["observed_mib"] = measured
        metrics["warm"] = bool(rows)
        metrics["estimated_mib"] = needed
        # VRAM counters can lag behind process exit. Never lower the reserve.
        deadline = time.monotonic() + COMFY_MEMORY_WAIT
        hint = "Освободите видеопамять или выберите меньшую модель помощника." if isinstance(body, (Draft, PhotoDraft)) else None
        if isinstance(body, PhotoTurn):
            hint = "Освободите VRAM или выберите меньшую модель. Резерв сохранён."
        retry_memory = not rows and (isinstance(body, (PhotoTurn, Draft, PhotoDraft))
                                     or job.get("benchmark") or job.get("comparison") or job.get("conversation")
                                     or job.get("phase") == "releasing")
        while True:
            try:
                if blocks and not rows:
                    layers, needed = plan_split(await self.sample(metrics), weights, scratch, blocks)
                    metrics.update(estimated_mib=needed, gpu_layers=layers)
                baseline = await self.stable(needed, metrics, hint, ram_needed=weights + scratch if blocks and not rows else 0)
                if not rows:
                    metrics["before_free"] = baseline["gpu"]["free"]
                    metrics.pop("after_free", None)
                    metrics.pop("shortage_mib", None)
                break
            except SafetyStop as error:
                if error.reason == "preflight" and error.free_mib is not None:
                    metrics["shortage_mib"] = needed + VRAM_RESERVE - error.free_mib
                if not retry_memory or error.reason != "preflight":
                    raise
                if time.monotonic() >= deadline:
                    if not blocks and isinstance(body, Draft) and not metrics.get("observed_mib") and error.free_mib is not None:
                        overhead = needed - weights + VRAM_RESERVE
                        job["max_model_mib"] = max(0, error.free_mib - overhead)
                    raise
                self.current.update(phase="waiting_vram", preflight={
                    "free": error.free_mib, "required": needed + VRAM_RESERVE,
                    "seconds": max(1, round(deadline - time.monotonic())),
                })
                metrics["memory_rechecks"] = metrics.get("memory_rechecks", 0) + 1
                await asyncio.sleep(SAMPLE_INTERVAL)
        if retry_memory:
            self.current.pop("preflight", None)
        if isinstance(body, PhotoTurn):
            self.current["phase"] = "reaction"
        await self.require_owner()
        if cancel.is_set():
            return
        self.active_profile = key
        job["phase"] = "loading"
        options = {"num_ctx": body.options.num_ctx}
        if layers is not None:
            options["num_gpu"] = metrics["gpu_layers"] = layers
        self.resident = (*requested, layers)
        record(self.storage, "resources", "load")
        start = time.monotonic()
        if not (rows and (isinstance(body, PhotoTurn) or job.get("conversation"))):
            result = await ollama.call(api, "/api/generate", {
                "model": name, "stream": False, "keep_alive": 120,
                "options": options,
            })
            if result.get("done") is not True:
                raise ValueError
        metrics["load_ms"] = round((time.monotonic() - start) * 1000)
        rows = await ollama.loaded(api)
        row = next((r for r in rows if r["digest"] == digest), {})
        total, gpu = number(row, "size"), number(row, "size_vram")
        if not total or not gpu or gpu > total:
            raise SafetyStop("placement", "Ollama не подтвердила загрузку на GPU. Проверьте драйвер и память.")
        if layers is None and gpu < total:
            raise SafetyStop("placement", "Полная загрузка в GPU не подтверждена. Уменьшите контекст или выберите меньшую модель.")
        metrics.update(model_mib=total // MIB, gpu_mib=gpu // MIB, ram_mib=(total - gpu) // MIB)
        check_capacity(await self.sample(metrics))
        await self.require_owner()
        if cancel.is_set():
            return
        if isinstance(body, PhotoTurn):
            job["ready"] = time.monotonic()
        job["phase"] = "generating"
        keep = (120 if job.get("reuse") else 0) if job.get("comparison") else self.engines.preferences.keep_alive

        if job.get("calibrate"):
            keep = 0

        async def before_retry():
            await self.require_owner()
            check_capacity(await self.sample(metrics))

        # Keep unvalidated model output out of the public job and event stream.
        structured = isinstance(body, (PhotoDraft, Draft))
        private = {"text": "", "metrics": metrics} if structured else job
        if isinstance(body, PhotoTurn) and body.brief:
            await body.describe(api, job, before_retry, cancel, layers)
        else:
            await ollama.complete(api, body, keep, private, job["started"], before_retry, cancel, layers)
        if cancel.is_set():
            return
        if isinstance(body, PhotoDraft):
            private["appearance"] = body.preview(private)
        elif isinstance(body, Draft):
            body.preview(private)
        check_capacity(await self.sample(metrics))
        if not keep:
            job["phase"] = "releasing"
            release_start = time.monotonic()
            await self.release(api)
            if isinstance(body, PhotoTurn):
                job["release_start"] = release_start
                metrics["release_ms"] = round((time.monotonic() - release_start) * 1000)

        if key and not cancel.is_set() and (job.get("calibrate") or metrics.get("observed_mib")):
            used = max((gpu + MIB - 1) // MIB, metrics["used_mib"])
            # Outside a dedicated test, new observations may only increase the estimate.
            if job.get("calibrate") or used > metrics["observed_mib"]:
                saved = await asyncio.to_thread(memory.profiles, self.storage, key, used)
                if saved:
                    metrics["profile_mib"] = memory.forecast(weights + scratch, saved, False)

        if isinstance(body, (PhotoDraft, Draft)) and not cancel.is_set():
            for key in ("appearance", "draft", "proposal"):
                if key in private:
                    job[key] = private[key]

    async def infer(self, api, job, body, cancel, model):
        self.active_profile = None
        task = asyncio.create_task(self.generate(api, body, job, cancel, model))
        watch = asyncio.create_task(self.watch(job["metrics"]))
        stop = asyncio.create_task(cancel.wait())
        tasks = (task, watch, stop)
        completed = False
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED, timeout=INFERENCE_TIMEOUT)
            if not done:
                raise TimeoutError
            if watch in done:
                watch.result()
            # A pending preload may finish after a disconnected request. Wait for
            # its acknowledgement before querying /api/ps and releasing the model.
            if stop in done and job["phase"] == "loading":
                await asyncio.wait_for(task, RELEASE_TIMEOUT)
            if task in done:
                task.result()
                completed = not cancel.is_set()
        except ollama.MemoryLimit:
            if self.active_profile and job["metrics"].get("observed_mib"):
                await asyncio.to_thread(memory.profiles, self.storage, self.active_profile, 0)
            raise
        finally:
            for item in tasks:
                item.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if not completed and self.resident and self.state != "blocked":
                job["phase"] = "releasing"
                await self.release(api)

    async def execute(self, job, body, cancel):
        """FIFO lock. Cancellation closes only this stream and waits for verified cleanup."""
        self.waiting += 1
        try:
            await self.lock.acquire()
        finally:
            self.waiting -= 1
        try:
            if cancel.is_set():
                return
            if self.state == "blocked":
                raise EngineError("Проверьте освобождение памяти перед следующим тестом.")
            image = isinstance(body, comfy.ImageTest)
            with self.engines.operation("comfyui" if image else "ollama", "image" if image else "text"):
                job.update(status="running", phase="starting", started=time.monotonic())
                job["metrics"]["queue_ms"] = round((job["started"] - job["created"]) * 1000)
                self.current = job
                self.active_id, self.state = job["id"], "running"
                if image:
                    if self.resident:
                        job["phase"] = "releasing"
                        async with ollama.client() as api:
                            await self.release(api)
                        self.state = "running"
                    if not cancel.is_set():
                        job["metrics"]["switch_ms"] = round((time.monotonic() - job["started"]) * 1000)
                        await comfy.ImageRun(self, job, body, cancel).run()
                    return
                self.ollama_version = await asyncio.to_thread(self.engines.start, "ollama", automatic=True)
                child = await asyncio.to_thread(self.controlled)
                if self.owner is not child:
                    self.owner, self.resident = child, None
                if cancel.is_set():
                    return
                async with ollama.client() as api:
                    if isinstance(body, Dialogue):
                        await body.run(self, api, job["id"])
                        return
                    model = None
                    if isinstance(body, (Draft, PhotoDraft)) or job.get("comparison") or job.get("calibrate"):
                        model = await self.prepare_prompt(api, body, job, cancel)
                        if cancel.is_set():
                            return
                    if isinstance(body, Session):
                        try:
                            if self.resident:
                                await self.release(api)
                            await body.run(self, api, job, cancel)
                        finally:
                            if self.resident and self.state != "blocked":
                                await self.release(api)
                    else:
                        await self.infer(api, job, body, cancel, model)
        except (TimeoutError, httpx.TimeoutException) as error:
            self.blocked()
            raise EngineError("Истекло время ожидания. Проверьте состояние движка и памяти.") from error
        finally:
            self.current = None
            self.active_id = None
            if self.state != "blocked":
                self.state = "idle"
            self.lock.release()

    async def close(self):
        if self.resident and not self.engines.preferences.stop_on_exit:
            with suppress(Exception):
                await self.recover()
        await asyncio.to_thread(self.monitor.close)
