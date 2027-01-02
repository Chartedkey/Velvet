"""One local, owned ComfyUI job at a time. Never operate on a shared queue."""
import asyncio
import json
import re
import time
from contextlib import suppress
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from pydantic import Field, StrictBool, model_validator
from websockets.asyncio.client import connect

from ..engine_catalog import MAX_RESPONSE, comfy_catalog
from ..engine_runtime import owns_listener
from ..engines import ENDPOINTS, MODEL_FOLDERS, EngineError
from . import detail, face, face_search, memory
from .loras import Stack, verify as verify_loras
from .detail import Detail
from .config import StrictModel
from .diagnostics import execution_error
from .reference import Reference, normalize, temporary_input
from .gallery import IMAGE_LIMIT, Options, prepare_disk, store_png
from .guard import ImageGuard, SafetyStop, validate_sample
from .image_graphs import (
    SLOTS, Binding, address, build, check_nodes, configure_run, library, validate_links, verify_components,
)
from .ollama import MemoryLimit
from .telemetry import MIB, RAM_RESERVE, VRAM_RESERVE

POLL = 0.35
RELEASE = 30
DEADLINE = 900


class ImageTest(StrictModel):
    gallery: Options | None = None
    loras: Stack = Field(default_factory=list)
    binding: Binding
    params: dict[str, object]
    allow_ram: StrictBool = False
    reference: Reference | None = None
    detail: Detail | None = None
    tiled_vae: StrictBool = False
    cpu_encoder: StrictBool = False
    bf16: StrictBool = False

    @model_validator(mode="after")
    def options(self):
        profile = self.binding.profile
        if self.reference and profile != "illustrious":
            raise ValueError("Reference needs an SDXL checkpoint")
        if self.detail and (not self.reference or self.reference.mode != "face" or not self.detail.prompt.strip()):
            raise ValueError("Detail pass needs a face reference and a prompt")
        if self.cpu_encoder and (not self.allow_ram or profile not in ("moss", "krea2", "krea2_turbo", "anima")):
            raise ValueError("CPU encoder needs split components and RAM permission")
        if self.bf16 and (not self.allow_ram or profile not in ("krea2", "krea2_turbo")):
            raise ValueError("BF16 needs a Krea graph and RAM permission")
        return self


def endpoint():
    url = urlsplit(ENDPOINTS["comfyui"])
    if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port:
        raise EngineError("Требуется локальный ComfyUI.")
    return f"http://127.0.0.1:{url.port}"


async def request(api, route, payload=None, *, params=None):
    image = route == "/view"
    async with api.stream("POST" if payload is not None else "GET", route, params=params, json=payload) as res:
        if route == "/prompt" and res.status_code == 400:
            raise EngineError("ComfyUI отклонил граф. Проверьте тип модели, компоненты и параметры.")
        res.raise_for_status()
        data = bytearray()
        async for part in res.aiter_bytes():
            data.extend(part)
            if len(data) > (IMAGE_LIMIT if image else MAX_RESPONSE):
                raise ValueError
        if image:
            return bytes(data)
        if route == "/free":
            return {}
        obj = json.loads(data)
        if not isinstance(obj, dict):
            raise ValueError
        return obj


def update_progress(job, prompt_id, graph, event):
    data = event.get("data", {})
    if data.get("prompt_id") != prompt_id:
        return
    if event.get("type") in ("executing", "progress"):
        node = graph.get(str(data.get("node")))
        if node:
            # Only trust the bundled class, never a server-provided node or file name.
            name = node["class_type"]
            if job.get("node") != name:
                job["node"] = name
                job.setdefault("stages", []).append([round((time.monotonic() - job["started"]) * 1000), name])
    if event.get("type") == "progress":
        value, total = data.get("value"), data.get("max")
        if type(value) is int and type(total) is int and 0 <= value <= total <= 10000 and total:
            job["steps"] = [value, total]


async def progress(job, prompt_id, client_id, graph):
    # The websocket only supplies progress. History and queue determine completion.
    with suppress(Exception):
        async with connect(endpoint().replace("http:", "ws:") + "/ws?clientId=" + client_id,
                           proxy=None, open_timeout=3, close_timeout=1, max_size=MAX_RESPONSE) as ws:
            async for raw in ws:
                if isinstance(raw, bytes):
                    continue
                update_progress(job, prompt_id, graph, json.loads(raw))


def queue_rows(queue):
    running, pending = queue["queue_running"], queue["queue_pending"]
    if not isinstance(running, list) or not isinstance(pending, list):
        raise ValueError
    return running + pending


async def vacant(api):
    if queue_rows(await request(api, "/queue")):
        raise EngineError("Очередь ComfyUI занята. Завершите сторонние задания.")


def image_key(storage, gpu, binding, size):
    # Fingerprint metadata only. A replacement checkpoint must not inherit the previous target.
    files = []
    try:
        for slot, name in sorted(binding.files().items()):
            path = storage.folder("models") / MODEL_FOLDERS[SLOTS[slot][0]] / name
            if path.resolve() != path:
                return None
            stat = path.stat()
            files.append((slot, name, stat.st_size, stat.st_mtime_ns))
    except (OSError, RuntimeError):
        return None
    return memory.profile_key(gpu, files, size, binding.profile, "comfy-conserve")


def allocation_target(free):
    # Coarse steps avoid a process restart for every small desktop fluctuation.
    return 2560 if free < 7680 else 2048 if free < 9216 else 1536


def budget(sizes, width, height, allow_ram, target=1536):
    weights = (sum(sizes.values()) + MIB - 1) // MIB
    scratch = 512 + (width * height + 2047) // 2048
    return (min(weights, 5120 - (target - 1536)) if allow_ram else weights) + scratch, weights + 2048


class ImageRun:
    def __init__(self, resources, job, body, cancel):
        self.rm, self.job, self.body, self.cancel = resources, job, body, cancel
        self.manager = resources.engines
        self.prompt_id, self.client_id = str(uuid4()), str(uuid4())
        self.owner = None
        self.terminal = False
        self.cancel_sent = False
        self.baseline = 0
        self.face_mode = bool(body.reference and body.reference.mode == "face")
        self.conserve = body.allow_ram and body.binding.memory_mode == "conserve"
        job["memory_mode"] = ("conserve" if self.conserve else "balanced") if body.allow_ram else "gpu"
        hint = "Попробуйте уменьшить разрешение или выбрать меньшую модель."
        if self.face_mode and not body.allow_ram:
            hint = "Для IP-Adapter попробуйте «Экономия VRAM · разрешить RAM»."
        elif not body.allow_ram:
            hint = "Разрешите частичную загрузку в RAM или выберите меньшую модель."
        elif not self.conserve:
            hint = "Попробуйте режим «Экономия VRAM»."
        self.guard = ImageGuard(self.manager.preferences.protection, job, hint)

    async def verify_owner(self):
        child = self.manager.children.get("comfyui")
        if (not child or child is not self.owner or not child.alive()
                or not await asyncio.to_thread(owns_listener, child, 8188)):
            raise EngineError("Закройте внешний ComfyUI. Для теста запустите ComfyUI из Velvet.")

    async def start(self, api, size):
        self.job["phase"] = "comfy_start"
        manager = self.manager
        self.profile = None
        self.target = 1536
        if self.conserve:
            sample = await self.rm.sample(self.job["metrics"])
            validate_sample(sample)
            self.target = allocation_target(sample["gpu"]["free"])
            if not (self.body.loras or self.body.reference or self.body.bf16
                    or self.body.cpu_encoder or self.body.tiled_vae):
                self.profile = await asyncio.to_thread(image_key, manager.storage, sample["gpu"], self.body.binding, size)
                learned = await asyncio.to_thread(memory.profiles, manager.storage, self.profile)
                if learned in (2048, 2560):
                    self.target = max(self.target, learned)
            if manager.owned("comfyui") and manager.comfy_conserve:
                # Keep the more cautious allocation until the process exits.
                self.target = max(self.target, manager.comfy_target)
            self.job["metrics"]["target_mib"] = self.target
        if self.face_mode and not manager.preferences.auto_start and not (
                manager.owned("comfyui") and manager.comfy_face):
            raise EngineError("Включите автозапуск ComfyUI для запуска режима «Лицо».")
        if manager.owned("comfyui") and (manager.comfy_ram != self.body.allow_ram
                                         or manager.comfy_face != self.face_mode
                                         or manager.comfy_conserve != self.conserve
                                         or self.conserve and manager.comfy_target != self.target):
            self.owner = manager.children["comfyui"]
            await self.verify_owner()
            await vacant(api)
            if not manager.preferences.auto_start:
                raise EngineError("Для смены режима включите автозапуск ComfyUI.")
            await asyncio.to_thread(manager.stop, "comfyui")
        version = await asyncio.to_thread(manager.start, "comfyui", automatic=True,
                                          allow_ram=self.body.allow_ram, conserve=self.conserve,
                                          face_mode=self.face_mode, target=self.target)
        self.owner = manager.children.get("comfyui")
        await self.verify_owner()
        if (manager.comfy_face != self.face_mode or manager.comfy_ram != self.body.allow_ram
                or manager.comfy_conserve != self.conserve or self.conserve and manager.comfy_target != self.target):
            raise EngineError("Не удалось подтвердить режим ComfyUI. Перезапустите движок через Velvet.")
        numbers = re.match(r"^(\d+)\.(\d+)\.(\d+)", version)
        if not numbers or tuple(map(int, numbers.groups())) < (0, 47, 0):
            raise EngineError("Для адресной отмены тестов нужен ComfyUI 0.47.0 или новее.")
        await vacant(api)

    def is_ours(self, row):
        return row[1] == self.prompt_id and row[3].get("client_id") == self.client_id

    async def state(self, api):
        history = (await request(api, "/history/" + self.prompt_id)).get(self.prompt_id)
        queue = await request(api, "/queue")
        rows = queue_rows(queue)
        if any(not self.is_ours(row) for row in rows):
            raise EngineError("В очереди ComfyUI появилось постороннее задание.")
        if history is not None:
            if not self.is_ours(history["prompt"]):
                raise ValueError
            if not rows and history["status"]["status_str"] in ("success", "error"):
                self.terminal = True
                return history
        return None

    async def stop(self, api):
        if self.terminal:
            return
        await self.verify_owner()
        if not self.cancel_sent:
            queue = await request(api, "/queue")
            rows = queue_rows(queue)
            if rows and all(self.is_ours(r) for r in rows):
                pending = not queue["queue_running"] and bool(queue["queue_pending"])
                result = await request(api, "/api/jobs/" + self.prompt_id + "/cancel", {})
                self.cancel_sent = True
                if pending and result.get("cancelled") is True:
                    # Only accept a dequeued item with no execution trace, even after a second poll.
                    for _ in range(2):
                        await asyncio.sleep(POLL)
                        if (queue_rows(await request(api, "/queue"))
                                or self.prompt_id in await request(api, "/history/" + self.prompt_id)):
                            break
                    else:
                        self.terminal = True
                        return
        while not await self.state(api):
            await asyncio.sleep(POLL)

    async def cleanup(self, api):
        self.body = None  # Recovery only needs job identifiers and the process handle.
        self.rm.state = self.job["phase"] = "releasing"
        try:
            async with asyncio.timeout(RELEASE):
                await self.stop(api)
                await self.verify_owner()
                await vacant(api)
                await request(api, "/free", {"unload_models": True, "free_memory": True})
                await asyncio.sleep(POLL)
                while True:
                    try:
                        reserve = max(VRAM_RESERVE, self.guard.policy.limit)
                        released = await self.rm.stable(max(0, self.baseline - reserve - 768),
                                                        self.job["metrics"], reserve=reserve)
                        self.job["metrics"]["after_free"] = released["gpu"]["free"]
                        break
                    except MemoryLimit:
                        await asyncio.sleep(POLL)
                await self.verify_owner()
                await vacant(api)
        except Exception as error:
            self.rm.blocked()
            self.job["release_blocked"] = True
            raise EngineError("Выгрузка ComfyUI не подтверждена. Проверьте очередь и повторите проверку в «Обзоре».") from error
        self.rm.pending_image = None

    async def recover(self):
        if self.owner is not None and not self.owner.alive():
            self.rm.pending_image = None
            return
        async with client() as api:
            await self.cleanup(api)

    async def wait_image(self, api, output, graph):
        while True:
            if self.cancel.is_set():
                return None
            history = await self.state(api)
            if history:
                break
            await asyncio.sleep(POLL)
        if history["status"]["status_str"] != "success" or history["status"]["completed"] is not True:
            raise execution_error(history["status"], self.prompt_id, graph, self.job)
        image = history["outputs"][output]["images"][0]
        if (image.get("type") != "temp" or image.get("subfolder") != ""
                or not re.fullmatch(r"[a-zA-Z0-9_-]{1,180}\.png", image["filename"])):
            raise EngineError("Непредвиденный результат ComfyUI.")
        self.job["phase"] = "saving"
        await self.verify_owner()
        return await request(api, "/view", params={"filename": image["filename"], "type": "temp"})

    def elapsed(self, key, start):
        metrics = self.job["metrics"]
        elapsed = round((time.monotonic() - start) * 1000)
        metrics[key] = metrics.get(key, 0) + elapsed
        return elapsed

    async def submit(self, api, graph, output):
        await self.verify_owner()
        await vacant(api)
        if self.cancel.is_set():
            return None
        self.job["phase"] = "rendering"
        self.rm.pending_image = self
        start = time.monotonic()
        tracking = asyncio.create_task(progress(self.job, self.prompt_id, self.client_id, graph))
        try:
            try:
                reply = await request(api, "/prompt", {
                    "prompt_id": self.prompt_id, "client_id": self.client_id, "prompt": graph,
                })
            except EngineError:
                self.rm.pending_image = None
                raise
            if reply.get("prompt_id") != self.prompt_id:
                raise ValueError
            task = asyncio.create_task(self.wait_image(api, output, graph))
            watch = asyncio.create_task(self.rm.watch(self.job["metrics"], self.guard))
            try:
                done, _ = await asyncio.wait((task, watch), timeout=DEADLINE, return_when=asyncio.FIRST_COMPLETED)
                if watch in done:
                    watch.result()
                if not done:
                    raise TimeoutError
                return task.result()
            finally:
                task.cancel()
                watch.cancel()
                await asyncio.gather(task, watch, return_exceptions=True)
        except MemoryLimit as error:
            self.job["reason"] = getattr(error, "reason", "engine_oom")
            raise
        finally:
            end = time.monotonic()
            ms = self.elapsed("graph_ms", start)
            if "pass_name" in self.job:
                self.job["metrics"][self.job["pass_name"] + "_ms"] = ms
            self.job.pop("warning", None)
            tracking.cancel()
            await asyncio.gather(tracking, return_exceptions=True)
            if self.rm.pending_image is self:
                try:
                    await self.cleanup(api)
                finally:
                    self.elapsed("release_ms", end)

    async def run(self):
        job, body, storage = self.job, self.body, self.manager.storage
        settings = body.detail

        # Respect the separate opt-in for saving a chat picture to the gallery with parameters.
        record = None if job.get("private_chat") else body

        def measurements():
            return {"elapsed_ms": round((time.monotonic() - job["started"]) * 1000),
                    "peak_vram": job["metrics"].get("peak_vram")}

        studio = job.get("studio", False)
        await asyncio.to_thread(prepare_disk, storage, job["id"], studio=studio)
        if settings and settings.scene:
            job["phase"] = "preparing_patch"
            patch = await asyncio.to_thread(detail.prepare, settings.scene.data, settings)
            job["report"]["parameters"].update(width=patch.scene.width, height=patch.scene.height)
        else:
            if settings:
                job["pass_name"] = "scene"
            data, size = await self.render()
            if not data or self.cancel.is_set():
                return
            key = uuid4().hex if settings else job["id"]
            if not await asyncio.to_thread(store_png, storage, key, data, size, studio=studio, body=record,
                                           **measurements()):
                job["gallery_warning"] = True
            if not settings:
                job["image"] = key + ".png"
                return
            job["original"] = key
            job.pop("steps", None)
            job.pop("node", None)
            job.pop("pass_name", None)
            job["phase"] = "detecting"
            self.rm.state = "running"
            start = time.monotonic()
            try:
                crop = await face_search.locate(data, self.cancel)
            finally:
                self.elapsed("detect_ms", start)
            if self.cancel.is_set() or crop is None:
                return
            job["phase"] = "preparing_patch"
            patch = await asyncio.to_thread(detail.prepare, data, settings, size, detected=crop)
            job["detected_crop"] = patch.crop.model_dump()
            await asyncio.to_thread(prepare_disk, storage, job["id"], studio=studio)
        if self.cancel.is_set():
            return
        # The next graph has its own queue identity, guard and confirmed unload.
        job["pass_name"] = "detail"
        job.pop("steps", None)
        job.pop("node", None)
        second = ImageRun(self.rm, job, body, self.cancel)
        data, _ = await second.render(patch)
        if data and not self.cancel.is_set():
            job["phase"] = "compositing"
            merged = await asyncio.to_thread(patch.composite, data)
            if not self.cancel.is_set():
                if not await asyncio.to_thread(store_png, storage, job["id"], merged, patch.scene.size,
                                               studio=studio, body=record, original=job.get("original"), **measurements()):
                    job["gallery_warning"] = True
                job["image"] = job["id"] + ".png"

    async def render(self, patch=None):
        job, body = self.job, self.body
        job["phase"] = "checking"
        graph = build(body.binding, body.params)
        profile = library().profiles[body.binding.profile]
        dimensions = (address(graph, profile.allowed_params[key]) for key in ("width", "height"))
        size = tuple(node["inputs"][field] for node, field in dimensions)
        if patch:
            size = patch.size
        reference = await asyncio.to_thread(normalize, body.reference, size) if body.reference else None
        extra = {}
        lora_bytes = await asyncio.to_thread(verify_loras, self.manager.storage, body.binding, body.loras)
        if self.face_mode:
            job["phase"] = "face_check"
            await asyncio.to_thread(face.sources, self.manager.storage)
            adapter = body.detail.adapter_file if patch else face.ADAPTER
            # Verify the optional second adapter before spending time on the first pass.
            if not patch and body.detail and body.detail.adapter_file != adapter:
                await asyncio.to_thread(face.verify_weights, self.manager.storage, body.detail.adapter_file)
            extra = await asyncio.to_thread(face.verify_weights, self.manager.storage, adapter)
        if self.cancel.is_set():
            return None, size
        async with client() as api:
            before = time.monotonic()
            await self.start(api, size)
            self.elapsed("engine_ms", before)
            if self.cancel.is_set():
                return None, size
            job["phase"] = "checking"
            catalog = await asyncio.to_thread(comfy_catalog, self.manager.storage, True)
            sizes = verify_components(body.binding, catalog)
            needed, ram = budget({**sizes, **extra}, *size, body.allow_ram, self.target)
            # Keep adapter memory outside the offload cap in both placement modes.
            adapter_mib = (lora_bytes + MIB - 1) // MIB
            needed += adapter_mib
            ram += adapter_mib
            if self.face_mode and body.allow_ram:
                # The adapter's attention tensors remain resident during sampling.
                needed += (extra[adapter] + MIB - 1) // MIB
            if body.bf16:
                ram += (sizes["diffusion_model"] + MIB - 1) // MIB
            job["metrics"]["estimated_mib"] = max(needed, job["metrics"].get("estimated_mib", 0))
            sample = await self.rm.sample(job["metrics"])
            if sample["ram_free"] < ram + RAM_RESERVE:
                raise SafetyStop("ram_limit", "Недостаточно RAM для загрузки комплекта с резервом 8 ГиБ.")
            ready = await self.rm.wait_capacity(job, self.cancel, needed, self.guard.hint, self.guard.policy.limit, ram)
            if self.cancel.is_set():
                return None, size
            self.baseline = ready["gpu"]["free"]
            job["metrics"].setdefault("before_free", self.baseline)
            job["metrics"].pop("shortage_mib", None)
            start = time.monotonic()
            with (temporary_input(self.manager.storage, reference) as filename,
                  temporary_input(self.manager.storage, patch.png if patch else None) as fragment):
                configure_run(graph, body, filename)
                if patch:
                    detail.configure(graph, body.detail, fragment)
                    validate_links(graph, profile.output, runtime=True)
                nodes = {}
                for kind in sorted({node["class_type"] for node in graph.values()}):
                    if self.cancel.is_set():
                        return None, size
                    nodes.update(await request(api, "/object_info/" + kind))
                    if kind.startswith("IPAdapter") and kind not in nodes:
                        raise EngineError("ComfyUI не загрузил IP-Adapter Plus. Проверьте совместимость расширения.")
                check_nodes(graph, nodes)
                try:
                    data = await self.submit(api, graph, profile.output)
                finally:
                    metrics = job["metrics"]
                    if (self.profile and not self.cancel.is_set() and self.target < 2560
                            and not job.get("release_blocked") and (job.get("reason") in {
                                "critical_vram", "vram_duration", "vram_strict", "engine_oom"
                            } or job.get("calibrate") and metrics.get("min_free", 99999) < self.guard.policy.limit + 256)):
                        saved = await asyncio.to_thread(memory.profiles, self.manager.storage,
                                                        self.profile, self.target + 512)
                        if saved:
                            metrics["next_target_mib"] = saved
            self.elapsed("render_ms", start)
            return data, size


def client():
    return httpx.AsyncClient(base_url=endpoint(), trust_env=False, follow_redirects=False,
                             timeout=httpx.Timeout(10, connect=3))
