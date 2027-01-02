"""Loopback HTTP contract, independent of CUDA, ComfyUI installation and real weights."""
import base64
import io
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Event, Thread
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from velvet import engines
from velvet.ai_lab import comfy, detail, face, resource
from velvet.ai_lab.reference import Crop
from velvet.app import create_app
from velvet.engine_runtime import EngineManager
from velvet.storage import Storage

LAB = "/api/v1/lab"
URL = LAB + "/images"
STUDIO = "/api/v1/studio/images"
FILES = {"checkpoints": "fixture.safetensors", "diffusion_models": "body.safetensors",
         "text_encoders": "te.safetensors", "vae": "vae.safetensors"}
SPLIT = {"diffusion_model": FILES["diffusion_models"], "text_encoder": FILES["text_encoders"], "vae": FILES["vae"]}
TEXT = "Нейтральное описание №924"
NODE_TYPES = {
    "CheckpointLoaderSimple": ({"ckpt_name": [FILES["checkpoints"]]}, ["MODEL", "CLIP", "VAE"]),
    "CLIPSetLastLayer": ({"clip": "CLIP", "stop_at_clip_layer": "INT"}, ["CLIP"]),
    "UNETLoader": ({"unet_name": [FILES["diffusion_models"]], "weight_dtype": ["default"]}, ["MODEL"]),
    "CLIPLoader": ({"clip_name": [FILES["text_encoders"]], "type": ["stable_diffusion", "moss_image", "krea2"],
                    "device": ["default", "cpu"]}, ["CLIP"]),
    "VAELoader": ({"vae_name": [FILES["vae"]]}, ["VAE"]),
    "CLIPTextEncode": ({"text": "STRING", "clip": "CLIP"}, ["CONDITIONING"]),
    "ConditioningZeroOut": ({"conditioning": "CONDITIONING"}, ["CONDITIONING"]),
    "KSampler": ({"model": "MODEL", "positive": "CONDITIONING", "negative": "CONDITIONING",
                  "latent_image": "LATENT", "steps": "INT", "cfg": "FLOAT", "seed": "INT",
                  "sampler_name": ["euler", "euler_ancestral", "er_sde"], "scheduler": ["simple"],
                  "denoise": "FLOAT"}, ["LATENT"]),
    "EmptyLatentImage": ({"width": "INT", "height": "INT", "batch_size": "INT"}, ["LATENT"]),
    "VAEEncode": ({"pixels": "IMAGE", "vae": "VAE"}, ["LATENT"]),
    "VAEDecodeTiled": ({"samples": "LATENT", "vae": "VAE", "tile_size": "INT", "overlap": "INT",
                       "temporal_size": "INT", "temporal_overlap": "INT"}, ["IMAGE"]),
    "SetLatentNoiseMask": ({"samples": "LATENT", "mask": "MASK"}, ["LATENT"]),
    "IPAdapterModelLoader": ({"ipadapter_file": [face.ADAPTER, face.PLUS_FACE]}, ["IPADAPTER"]),
    "CLIPVisionLoader": ({"clip_name": [face.VISION]}, ["CLIP_VISION"]),
    "IPAdapterAdvanced": ({"model": "MODEL", "clip_vision": "CLIP_VISION", "ipadapter": "IPADAPTER",
                           "image": "IMAGE", "weight": "FLOAT", "weight_type": ["linear"],
                           "combine_embeds": ["concat"], "embeds_scaling": ["V only"],
                           "start_at": "FLOAT", "end_at": "FLOAT"}, ["MODEL"]),
    "ModelComputeDtype": ({"model": "MODEL", "dtype": ["default", "bf16"]}, ["MODEL"]),
    "VAEDecode": ({"samples": "LATENT", "vae": "VAE"}, ["IMAGE"]),
    "PreviewImage": ({"images": "IMAGE"}, []),
}
NODE_TYPES["EmptyFlux2LatentImage"] = NODE_TYPES["EmptyLatentImage"]


def payload(profile="anima"):
    files = {"checkpoint": FILES["checkpoints"]} if profile == "illustrious" else SPLIT
    return {"binding": {"profile": profile, "components": files},
            "params": {"positive": TEXT, "width": 256, "height": 256, "seed": 12}}


@pytest.fixture
def lab(tmp_path, monkeypatch):
    s = SimpleNamespace(action="", graphs=[], body=None, cancelled=False, started=Event(), events=[], owned=True, free=10500)
    png = io.BytesIO()
    Image.new("RGB", (256, 256)).save(png, "PNG")
    foreign = [1, "foreign", {}, {"client_id": "someone_else"}]

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, data, status=200):
            self.send_response(status)
            self.end_headers()
            self.wfile.write(data if isinstance(data, bytes) else json.dumps(data).encode())

        def do_GET(self):
            path = urlsplit(self.path).path
            if path == "/ws":
                return self.send({}, 404)
            if path == "/system_stats":
                return self.send({"system": {"comfyui_version": "0.47.0"}})
            if path.startswith("/models/"):
                return self.send([] if s.action == "missing" else [FILES[path.split("/")[-1]]])
            if path.startswith("/object_info/"):
                kind = path.split("/")[-1]
                if kind == "IPAdapterAdvanced" and s.action == "missing_adapter":
                    return self.send({})
                if kind == "LoadImage":
                    refs = list((tmp_path / "Tests/ComfyInput").glob("*.png"))
                    assert len(refs) in (1, 2)
                    sizes = []
                    for path in refs:
                        with Image.open(path) as ref:
                            sizes.append(ref.size)
                    assert ((224, 224) if s.manager.comfy_face else (256, 256)) in sizes
                    if len(refs) == 2:
                        assert (getattr(s, "patch", 512),) * 2 in sizes
                    inputs, outputs = {"image": [p.name for p in refs]}, ["IMAGE", "MASK"]
                else:
                    inputs, outputs = NODE_TYPES[kind]
                required = {key: [value] for key, value in inputs.items()}
                return self.send({kind: {"input": {"required": required}, "output": outputs}})
            if path == "/queue":
                running = [foreign] if s.action == "foreign" else []
                pending = []
                if s.body and not s.cancelled:
                    if s.action == "running":
                        running = [s.row]
                    if s.action == "pending":
                        pending = [s.row]
                return self.send({"queue_running": running, "queue_pending": pending})
            if path.startswith("/history/"):
                if s.action in ("pending", "lost") or (s.action == "running" and not s.cancelled):
                    return self.send({})
                if s.action == "alignment":
                    event = {"node_id": "7", "exception_type": "ValueError", "prompt_id": s.row[1],
                             "exception_message": "Expected trailing dimension of mat1 to be divisible by 16 "
                             "but got mat1 shape: (69120x12). private"}
                    return self.send({s.row[1]: {"prompt": s.row, "status": {"status_str": "error", "completed": False,
                                      "messages": [["execution_error", event]]}}})
                ok = not s.cancelled and s.action != "fail"
                image = {"filename": "temp_test_00001_.png", "type": "temp", "subfolder": ""}
                if s.action == "path":
                    image["filename"] = "../bad.png"
                return self.send({s.body["prompt_id"]: {"prompt": s.row, "outputs": {"9": {"images": [image]}},
                                  "status": {"status_str": "success" if ok else "error", "completed": ok}}})
            if path == "/view":
                s.events.append("view")
                if "15" in s.body["prompt"]:
                    return self.send(detail.encode(Image.new("RGB", (getattr(s, "patch", 512),) * 2, "red")))
                return self.send(png.getvalue())
            self.send({}, 404)

        def do_POST(self):
            path = self.path
            s.events.append(path)
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if path == "/prompt":
                s.graphs.append(body)
                if len(s.graphs) == 2:
                    if s.action == "fail_detail":
                        s.action = "fail"
                    if s.action == "cancel_detail":
                        s.action = "running"
                        s.second_started.set()
                s.body = body
                s.row = [1, body["prompt_id"], body["prompt"], {"client_id": body["client_id"]}]
                s.started.set()
                return self.send({"prompt_id": body["prompt_id"]})
            if path == "/free":
                assert body == {"unload_models": True, "free_memory": True}
                return self.send(b"")
            if path == "/api/jobs/" + s.body["prompt_id"] + "/cancel":
                s.cancelled = True
                return self.send({"cancelled": True})
            self.send({}, 404)

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        storage = Storage(tmp_path.resolve())
        storage.folder("data").mkdir()
        for kind, directory in engines.MODEL_FOLDERS.items():
            dest = storage.folder("models") / directory
            dest.mkdir(parents=True)
            (dest / FILES[kind]).write_bytes(b"fixture")
        monkeypatch.setitem(engines.ENDPOINTS, "comfyui", f"http://127.0.0.1:{server.server_port}/system_stats")
        monkeypatch.setattr(comfy, "owns_listener", lambda *_: s.owned)
        monkeypatch.setattr(comfy, "POLL", 0.02)
        monkeypatch.setattr(resource, "SAMPLE_INTERVAL", 0.01)
        s.manager = EngineManager(storage)
        s.manager.children["comfyui"] = SimpleNamespace(alive=lambda: True, stop=lambda: None)
        app = create_app(tmp_path)
        app.state.engine_setup = s.manager
        try:
            with TestClient(app, base_url="http://127.0.0.1") as client:
                s.client = client
                s.rm = app.state.jobs.resources
                monkeypatch.setattr(s.rm.monitor, "snapshot", lambda: {
                    "gpu": {"source": "nvml", "total": 12288, "free": s.free},
                    "ram_total": 65536, "ram_free": 48000, "cpu": 7, "disk_free": 12345,
                })
                assert client.get(URL).status_code == 401
                assert client.post(STUDIO, json=payload()).status_code == 401
                client.post("/api/v1/session")
                yield s
        finally:
            server.shutdown()
            thread.join()


def submit(s, body=None, url=URL):
    res = s.client.post(url, json=body or payload())
    assert res.status_code == 200
    return LAB + "/jobs/" + res.json()["id"]


def finish(s, job):
    rows = s.client.get(job + "/events").text.splitlines()
    result = json.loads([row[6:] for row in rows if row.startswith("data: ")][-1])
    assert result["status"] not in ("queued", "running")
    return result


@pytest.mark.parametrize("profile", ["illustrious", "anima", "moss", "krea2", "krea2_turbo"])
def test_full_image_protocol(lab, profile, tmp_path):
    body = payload(profile)
    assert lab.client.put(URL, json={"models": {"fixture": body["binding"]}}).is_success
    assert lab.client.get(URL).json()["models"]["fixture"]["profile"] == profile
    res = finish(lab, submit(lab, body))
    assert res["status"] == "completed", res
    assert lab.body["prompt"]["4"]["inputs"]["text"] == TEXT
    assert lab.events == ["/prompt", "view", "/free"]
    file = tmp_path / "Tests" / "Images" / res["image"]
    assert lab.client.get(URL + "/" + res["id"]).content == file.read_bytes()
    assert lab.client.get(URL + "/other").status_code == 404
    assert lab.client.get("/api/v1/state").json()["messages"] == []
    assert TEXT.encode() not in file.read_bytes()
    assert TEXT not in (tmp_path / "Data" / "image-models.json").read_text()
    assert lab.rm.pending_image is None and lab.rm.state == "idle"


def test_studio_separate_clean_output(lab, tmp_path):
    assert lab.client.post(STUDIO, json={**payload(), "studio": True}).status_code == 422
    assert lab.client.post(STUDIO, json={**payload(), "cpu_encoder": True}).status_code == 422
    job = finish(lab, submit(lab, url=STUDIO))
    assert job["status"] == "completed" and job["studio"]
    path = tmp_path / "Media/Studio" / job["image"]
    assert lab.client.get(STUDIO + "/" + job["id"]).content == path.read_bytes()
    assert lab.client.get(URL + "/" + job["id"]).status_code == 404
    assert lab.client.get(STUDIO + "/" + job["image"]).status_code == 404
    assert lab.body["prompt"]["4"]["inputs"]["text"] == TEXT
    assert TEXT.encode() not in path.read_bytes() and TEXT not in json.dumps(job, ensure_ascii=False)
    assert lab.client.get("/api/v1/state").json()["media"] == []
    other = finish(lab, submit(lab))
    assert lab.client.get(STUDIO + "/" + other["id"]).status_code == 404


def test_studio_queue_and_cancel(lab):
    lab.action = "running"
    job = submit(lab, url=STUDIO)
    assert lab.started.wait(10)
    second = submit(lab)
    assert lab.client.get(second).json()["status"] == "queued"
    assert lab.client.post(second + "/cancel").is_success
    assert lab.client.post(job + "/cancel").is_success
    assert finish(lab, job)["status"] == "cancelled"
    assert lab.cancelled and lab.rm.state == "idle" and len(lab.graphs) == 1


@pytest.mark.parametrize("reason", ["missing", "foreign", "external", "low", "path", "fail"])
def test_fail_safe(lab, reason):
    lab.action = reason
    lab.owned = reason != "external"
    if reason == "low":
        lab.free = 1100
    res = finish(lab, submit(lab))
    assert res["status"] == "failed" and TEXT not in res["error"] and "image" not in res
    assert lab.events == (["/prompt", "/free"] if reason in ("path", "fail") else [])


@pytest.mark.parametrize("phase", ["running", "pending"])
def test_only_cancel_owned_job(lab, phase):
    lab.action = phase
    job = submit(lab)
    assert lab.started.wait(10)
    second = submit(lab)
    assert lab.client.get(second).json()["status"] == "queued"
    assert lab.client.post(second + "/cancel").is_success
    assert lab.client.post(job + "/cancel").is_success
    assert finish(lab, job)["status"] == "cancelled"
    assert lab.events == ["/prompt", "/api/jobs/" + lab.body["prompt_id"] + "/cancel", "/free"]
    assert lab.rm.state == "idle"


def test_lost_history_blocks_future_jobs(lab, monkeypatch):
    monkeypatch.setattr(comfy, "DEADLINE", 0.25)
    monkeypatch.setattr(comfy, "RELEASE", 0.25)
    lab.action = "lost"
    assert finish(lab, submit(lab))["status"] == "failed"
    assert lab.rm.state == "blocked" and "/free" not in lab.events
    assert lab.client.post(URL, json=payload()).status_code == 409
    lab.action = ""
    assert lab.client.post(LAB + "/recover").is_success and lab.rm.state == "idle"


def test_invalid_config_and_manual_ram(lab, monkeypatch):
    assert lab.client.put(URL, json={"models": {"bad": {"profile": "missing", "components": SPLIT}}}).status_code == 409
    assert lab.client.post(URL, json={**payload(), "allow_ram": "yes"}).status_code == 422
    assert lab.client.post(URL, json={**payload(), "params": {"positive": TEXT, "extra": 0}}).status_code == 409
    monkeypatch.setattr(comfy, "verify_components", lambda *_: {"diffusion_model": 12 * 1024**3})
    assert finish(lab, submit(lab))["status"] == "failed" and not lab.events
    lab.manager.comfy_ram = True
    assert finish(lab, submit(lab, {**payload(), "allow_ram": True}))["status"] == "completed"


@pytest.mark.parametrize("url", [URL, STUDIO])
def test_ollama_release_before_image(lab, monkeypatch, url):
    async def release(api):
        lab.events.append("ollama_release")
        lab.rm.resident = None
    monkeypatch.setattr(lab.rm, "release", release)
    lab.rm.resident = ("model", "digest", 4096)
    assert finish(lab, submit(lab, url=url))["status"] == "completed"
    assert lab.events[0:2] == ["ollama_release", "/prompt"]


def test_saved_settings_and_legacy_guard(lab):
    binding = {**payload()["binding"], "display_name": "Лес", "memory_mode": "conserve", "prompt_style": "natural"}
    assert lab.client.put(URL, json={"models": {"fixture": binding}}).is_success
    saved = lab.client.get(URL).json()["models"]["fixture"]
    assert all(value == saved[k] for k, value in binding.items() if k != "components")
    assert SPLIT.items() <= saved["components"].items()
    path = lab.manager.preferences_path
    path.write_text('{"keep_alive":600}')
    old = EngineManager(lab.manager.storage)
    assert old.preferences.protection.mode == "strict" and old.preferences.keep_alive == 600
    old.preferences.protection.mode = "adaptive"
    old.save(old.preferences)
    assert EngineManager(lab.manager.storage).preferences.protection.mode == "adaptive"


@pytest.mark.parametrize("free,expected", [(825, "completed"), (511, "failed")])
def test_pressure_during_graph(lab, free, expected, monkeypatch):
    snapshot = lab.rm.monitor.snapshot
    count = 0

    def observe():
        nonlocal count
        if lab.started.is_set() and count < 3:
            count += 1
            lab.free = free
        else:
            lab.free = 10500
            if count == 3:
                lab.action = ""
        return snapshot()

    lab.action = "running"
    monkeypatch.setattr(lab.rm.monitor, "snapshot", observe)
    result = finish(lab, submit(lab))
    assert result["status"] == expected
    assert result["metrics"]["min_free"] == free
    report = result["report"]
    assert report["runs"][0]["status"] == expected and report["parameters"]["seed"] == 12
    encoded = json.dumps(report, ensure_ascii=False)
    assert all(value not in encoded for value in (TEXT, "safetensors", result["id"], "png"))
    assert "warning" not in result and lab.rm.state == "idle"
    if free < 512:
        assert lab.cancelled and result["reason"] == "critical_vram"
    else:
        assert not lab.cancelled and "image" in result


@pytest.mark.parametrize("action", ["complete", "fail", "running"])
def test_reference_end_to_end_and_cleanup(lab, action, tmp_path):
    lab.action = action
    jpeg = io.BytesIO()
    Image.new("RGB", (380, 244)).save(jpeg, format="JPEG")
    data = base64.b64encode(jpeg.getvalue()).decode()
    job = submit(lab, {**payload("illustrious"), "reference": {"strength": 60, "data": data}, "tiled_vae": True})
    if action == "running":
        assert lab.started.wait(10)
        assert lab.client.post(job + "/cancel").is_success
    result = finish(lab, job)
    assert result["status"] == {"complete": "completed", "fail": "failed", "running": "cancelled"}[action], result["error"]
    graph = lab.body["prompt"]
    assert graph["7"]["inputs"]["denoise"] == .4 and graph["6"]["class_type"] == "VAEEncode"
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())
    assert data not in json.dumps(result) and graph["10"]["inputs"]["image"] not in json.dumps(result)
    assert lab.events[-1] == "/free"


def test_recoverable_krea_matrix_error(lab):
    lab.action = "alignment"
    lab.manager.comfy_ram = True
    result = finish(lab, submit(lab, {**payload("krea2_turbo"), "allow_ram": True, "cpu_encoder": True}))
    assert lab.body["prompt"]["2"]["inputs"]["device"] == "cpu"
    assert result["reason"] == "matrix_alignment" and "BF16" in result["error"]
    assert "private" not in json.dumps(result)
    assert lab.rm.state == "idle"
    lab.action = "complete"
    result = finish(lab, submit(lab, {**payload("krea2_turbo"), "allow_ram": True, "bf16": True}))
    assert result["status"] == "completed"
    assert lab.body["prompt"]["10"]["inputs"]["dtype"] == "bf16"


def test_face_no_silent_fallback(lab, tmp_path, monkeypatch):
    buf = io.BytesIO()
    Image.new("RGB", (320, 240), "blue").save(buf, "PNG")
    data = base64.b64encode(buf.getvalue()).decode()
    request = {**payload("illustrious"), "reference": {"strength": 60, "mode": "face", "data": data,
                                                       "crop": {"x": 40, "y": 20, "side": 180}}}
    result = finish(lab, submit(lab, request))
    assert result["status"] == "failed" and "IP-Adapter" in result["error"]
    assert not lab.body and lab.manager.owned("comfyui")
    monkeypatch.setattr(face, "sources", lambda _: {})
    monkeypatch.setattr(face, "verify_weights", lambda _, adapter: {adapter: face.WEIGHTS[adapter][0], face.VISION: face.WEIGHTS[face.VISION][0]})
    lab.manager.comfy_face = True
    lab.action = "missing_adapter"
    result = finish(lab, submit(lab, request))
    assert result["status"] == "failed" and "IP-Adapter" in result["error"] and not lab.body
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())
    lab.action = "complete"
    result = finish(lab, submit(lab, request))
    assert result["status"] == "completed", result
    assert lab.body["prompt"]["13"]["class_type"] == "IPAdapterAdvanced"
    assert lab.body["prompt"]["7"]["inputs"]["denoise"] == 1
    assert result["metrics"]["estimated_mib"] > 3200
    assert data not in json.dumps(result) and "crop" not in json.dumps(result)
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())


def detail_request(lab, monkeypatch):
    monkeypatch.setattr(face, "sources", lambda _: {})
    monkeypatch.setattr(face, "verify_weights", lambda _, adapter: {adapter: face.WEIGHTS[adapter][0], face.VISION: face.WEIGHTS[face.VISION][0]})
    lab.manager.comfy_face = True
    photo = detail.encode(Image.new("RGB", (192, 192), "green"))
    return {**payload("illustrious"), "reference": {"strength":25, "mode":"face",
            "crop":{"x":0,"y":0,"side":120}, "data":base64.b64encode(photo).decode()},
            "detail":{"resolution":512, "prompt":"local test prompt"}}


@pytest.mark.parametrize("mode", ["auto", "manual", "miss", "fail_detail"])
@pytest.mark.parametrize("url", [URL, STUDIO])
def test_detail_protocol(lab, tmp_path, monkeypatch, mode, url):
    body = detail_request(lab, monkeypatch)
    crop = Crop(x=50, y=50, side=80)
    body["params"]["negative"] = "scene exclusions"
    if mode == "auto":
        body["detail"]["negative"] = "face exclusions"
        body["detail"]["adapter"] = "plus_face"
    if mode == "manual":
        scene = detail.encode(Image.new("RGB", (320, 160), "blue"))
        body["detail"]["scene"] = {"data":base64.b64encode(scene).decode(), "crop":crop.model_dump()}
    elif mode != "miss":
        monkeypatch.setattr(comfy.face_search, "locate", AsyncMock(return_value=crop))
    lab.action = mode
    result = finish(lab, submit(lab, body, url))
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())
    expected = ["/prompt", "view", "/free"]
    if mode == "auto":
        expected *= 2
    if mode == "fail_detail":
        expected += ["/prompt", "/free"]
    assert lab.events == expected
    assert lab.rm.pending_image is None and lab.rm.state == "idle"
    report = json.dumps(result["report"])
    assert all(value not in report for value in ("local test prompt", "exclusions", "crop", "fixture", body["reference"]["data"]))
    if mode != "manual":
        original = lab.client.get(url + "/" + result["original"])
        assert original.status_code == 200 and result["original"] != result["id"]
        assert Image.open(io.BytesIO(original.content)).getpixel((90, 90)) == (0, 0, 0)
        first = lab.graphs[0]["prompt"]
        assert first["11"]["inputs"]["ipadapter_file"] == face.ADAPTER
        assert first["5"]["inputs"]["text"] == "scene exclusions"
        assert first["4"]["inputs"]["text"] == TEXT and first["13"]["inputs"]["weight"] == .25
    if mode in ("miss", "fail_detail"):
        assert result["status"] == "failed" and "image" not in result
        if mode == "miss":
            assert "вручную" in result["error"]
        return
    assert result["status"] == "completed", result
    assert len({g["prompt_id"] for g in lab.graphs}) == len(lab.graphs)
    graph = lab.body["prompt"]
    assert graph["11"]["inputs"]["ipadapter_file"] == (face.PLUS_FACE if mode == "auto" else face.ADAPTER)
    assert result["report"]["parameters"]["detail_adapter"] == ("plus_face" if mode == "auto" else "plus")
    assert graph["5"]["inputs"]["text"] == ("face exclusions" if mode == "auto" else "scene exclusions")
    assert graph["13"]["inputs"]["weight"] == .8 and graph["4"]["inputs"]["text"] == "local test prompt"
    assert graph["7"]["inputs"]["latent_image"] == ["15", 0] and graph["7"]["inputs"]["denoise"] == .4
    assert graph["15"]["inputs"]["mask"] == ["14", 1]
    assert graph["14"]["inputs"]["image"] != graph["10"]["inputs"]["image"]
    assert result["metrics"]["graph_ms"] == result["metrics"]["detail_ms"] + result["metrics"].get("scene_ms", 0)
    with Image.open(tmp_path / ("Media/Studio" if url == STUDIO else "Tests/Images") / result["image"]) as image:
        assert image.size == ((320, 160) if mode == "manual" else (256, 256))
        assert image.getpixel((90, 90)) == (255, 0, 0)
        assert image.getpixel((0, 0)) == ((0, 0, 255) if mode == "manual" else (0, 0, 0))


def test_invalid_scene_cannot_start_comfy(lab, monkeypatch):
    body = detail_request(lab, monkeypatch)
    body["detail"]["scene"] = {"data":body["reference"]["data"],"crop":{"x":170,"y":0,"side":100}}
    result = finish(lab, submit(lab, body))
    assert result["status"] == "failed" and "сцены" in result["error"] and not lab.events


def test_cancel_only_detail_keeps_scene(lab, monkeypatch, tmp_path):
    body = detail_request(lab, monkeypatch)
    monkeypatch.setattr(comfy.face_search, "locate", AsyncMock(return_value=Crop(x=50, y=50, side=80)))
    lab.action = "cancel_detail"
    lab.second_started = Event()
    job = submit(lab, body)
    assert lab.second_started.wait(10)
    assert lab.client.post(job + "/cancel").is_success
    result = finish(lab, job)
    assert result["status"] == "cancelled" and "image" not in result
    assert lab.client.get(URL + "/" + result["original"]).status_code == 200
    assert lab.events == ["/prompt", "view", "/free", "/prompt",
                          "/api/jobs/" + lab.graphs[1]["prompt_id"] + "/cancel", "/free"]
    assert lab.rm.pending_image is None and lab.rm.state == "idle"
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())


@pytest.mark.parametrize("cancel", [True, False])
def test_stalled_detector_keeps_scene_and_releases_queue(lab, monkeypatch, tmp_path, cancel):
    import sys

    body = detail_request(lab, monkeypatch)
    started = Event()

    def sleeper():
        started.set()
        return [sys.executable, "-c", "import time; time.sleep(60)"]

    monkeypatch.setattr(comfy.face_search, "command", sleeper)
    monkeypatch.setattr(comfy.face_search, "TIMEOUT", 5 if cancel else 0.3)
    job = submit(lab, body)
    assert started.wait(10)
    if cancel:
        current = lab.client.get(job).json()
        assert current["phase"] == "detecting" and "steps" not in current and "node" not in current
        assert lab.client.post(job + "/cancel").is_success
    result = finish(lab, job)
    assert result["status"] == ("cancelled" if cancel else "failed")
    if not cancel:
        assert "вручную" in result["error"]
    assert result["report"]["runs"][0]["metrics"]["detect_ms"] < 5000
    assert lab.client.get(URL + "/" + result["original"]).status_code == 200
    assert lab.events == ["/prompt", "view", "/free"] and lab.rm.state == "idle"
    assert not list((tmp_path / "Tests/ComfyInput").iterdir())
    body["detail"]["scene"] = {"data":body["reference"]["data"],"crop":{"x":10,"y":0,"side":100}}
    assert finish(lab, submit(lab, body))["status"] == "completed"


def test_terminal_state_during_event_delivery():
    from builtins import anext
    import asyncio

    from velvet.jobs import Jobs

    async def consume():
        jobs = Jobs(None)
        job = jobs.tests["case"] = {"status": "running", "phase": "detecting"}
        stream = jobs.test_events("case")
        assert "detecting" in await anext(stream)
        job.update(status="cancelled", phase="cancelled")
        assert "cancelled" in await anext(stream)
        assert await anext(stream, None) is None

    asyncio.run(consume())


def test_prompt_bookmarks(lab):
    url = LAB + "/prompts"
    client = lab.client
    assert client.get(url).json() == {"prompts": []}
    entry = {"title": "Утро", "positive": "  (golden light:1.2)\n" + TEXT, "negative": "fog",
             "face": {"prompt": "smile", "negative": ""}, "seed": 0}
    response = client.post(url, json={**entry, "title": " Утро "})
    assert response.headers["cache-control"] == "no-store"
    first = response.json()["prompts"][0]
    assert first == dict(entry, id=first["id"])
    assert client.post(url, json={**entry, "title": "утро"}).status_code == 409
    second = client.post(url, json={"title": "Лес", "positive": "trees"}).json()["prompts"][0]
    assert "seed" not in second and "face" not in second
    assert client.get(url).json()["prompts"] == [second, first]
    assert TEXT not in client.get(URL).text
    path = lab.manager.storage.folder("data") / "saved-prompts.json"
    assert json.loads(path.read_text(encoding="utf-8"))["prompts"] == [second, first]
    assert client.delete(url + "/" + first["id"]).json()["prompts"] == [second]
    assert client.delete(url + "/" + first["id"]).status_code == 409
    assert TEXT not in path.read_text(encoding="utf-8")
    client.cookies.clear()
    assert client.get(url).status_code == 401
    assert client.post(url, json=entry).status_code == 401
    assert client.delete(url + "/" + second["id"]).status_code == 401


def test_prompt_library_rejects_bad_input_without_overwriting(lab):
    url = LAB + "/prompts"
    entry = {"title": "Тест", "positive": TEXT}
    for change in ({"seed": True}, {"seed": -1}, {"seed": 2**53}, {"positive": "   "}, {"title": "  "},
                   {"negative": "a" * 4097}, {"reference": {}}, {"face": {"prompt": "a", "data": "private"}}):
        response = lab.client.post(url, json=entry | change)
        assert response.status_code == 422 and TEXT not in response.text
    path = lab.manager.storage.folder("data") / "saved-prompts.json"
    path.parent.mkdir(exist_ok=True)
    path.write_text("invalid", encoding="utf-8")
    assert lab.client.get(url).status_code == 409
    assert lab.client.post(url, json=entry).status_code == 409
    assert path.read_text(encoding="utf-8") == "invalid"


def test_missing_face_adapter_prevents_both_passes(lab, monkeypatch):
    body = detail_request(lab, monkeypatch)
    body["detail"]["adapter"] = "plus_face"

    def missing(storage, adapter):
        assert adapter == face.PLUS_FACE
        raise engines.EngineError("missing optional adapter")

    monkeypatch.setattr(face, "verify_weights", missing)
    result = finish(lab, submit(lab, body))
    assert result["status"] == "failed" and "missing optional adapter" in result["error"]
    assert not lab.graphs
    body["detail"]["adapter"] = "unknown"
    assert lab.client.post(URL, json=body).status_code == 422


def write_model(path, shapes, **metadata):
    import math
    header = {"__metadata__": {"note": "private fixture", **metadata}}
    cursor = 0
    for name, shape in shapes.items():
        end = cursor + math.prod(shape)
        header[name] = {"dtype": "U8", "shape": shape, "data_offsets": [cursor, end]}
        cursor = end
    data = json.dumps(header).encode()
    with path.open("wb") as stream:
        stream.write(len(data).to_bytes(8, "little") + data)
        stream.truncate(8 + len(data) + cursor)


INSPECT = LAB + "/models/inspect"


def test_inspect_checkpoint(lab):
    name = FILES["checkpoints"]
    path = lab.manager.storage.folder("models") / "Checkpoints" / name
    body = {"directory": "Checkpoints", "name": name}
    shapes = {"model.diffusion_model.input_blocks.0.0.weight": [320, 4, 3, 3],
              "model.diffusion_model.label_emb.0.0.weight": [1280, 2816],
              "conditioner.embedders.0.transformer.token_embedding.weight": [1],
              "conditioner.embedders.1.model.token_embedding.weight": [1]}
    write_model(path, shapes)
    result = lab.client.post(INSPECT, json=body).json()
    assert result["profile"] == "illustrious" and not result["ready"]
    assert [p["found"] for p in result["embedded"]] == [True, True, False]
    shapes.update({f"first_stage_model.{part}.conv_in.weight": [1] for part in ["decoder", "encoder"]})
    write_model(path, shapes)
    lab.free = 650
    response = lab.client.post(INSPECT, json=body)
    assert "private fixture" not in response.text
    result = response.json()
    assert result["ready"] and not result["confirm"] and result["types"] == ["U8"]
    assert result["capacity"]["free"] == 650 and "запас мал" in result["capacity"]["advice"]
    assert not lab.events and not lab.graphs


def test_inspect_split(lab):
    root = lab.manager.storage.folder("models")
    body = {"directory": "Diffusion_Models", "name": FILES["diffusion_models"]}
    main = root / body["directory"] / body["name"]
    write_model(main, {"txtfusion.projector.weight": [1], "first.weight": [1], "blocks.0.attn.wq.weight": [1]})
    result = lab.client.post(INSPECT, json=body).json()
    assert result["choices"] == ["krea2", "krea2_turbo"] and not result["profile"] and not result["ready"]
    assert lab.client.post(INSPECT, json=dict(body, profile="anima")).status_code == 409
    body["profile"] = "krea2_turbo"
    encoder, vae = lab.client.post(INSPECT, json=body).json()["parts"]
    assert encoder["status"] == vae["status"] == "missing"
    assert encoder["url"].endswith("/text_encoders/qwen3vl_4b_fp8_scaled.safetensors")
    assert vae["url"].endswith("/vae/qwen_image_vae.safetensors")
    body["text_encoder"] = FILES["text_encoders"]
    assert lab.client.post(INSPECT, json=body).json()["parts"][0]["status"] == "invalid"
    folder = root / vae["directory"] / "nested"
    folder.mkdir()
    write_model(folder / vae["expected"], {"conv2.weight": [16, 16, 1, 1, 1], "decoder.middle.0.residual.0.gamma": [1]})
    text = root / encoder["directory"] / body["text_encoder"]
    write_model(text, {"bn.running_var": [128], "decoder.conv_in.weight": [1, 32]})
    result = lab.client.post(INSPECT, json=body).json()
    assert not result["ready"] and result["parts"][0]["status"] == "mismatch"
    write_model(text, {"other": [1]})
    result = lab.client.post(INSPECT, json=body).json()
    assert result["ready"] and result["confirm"] and result["parts"][1]["status"] == "match"
    assert result["parts"][1]["selected"] == "nested/" + vae["expected"]
    assert not lab.events


def test_inspect_rejects_bad_files(lab):
    root = lab.manager.storage.folder("models")
    body = {"directory": "Checkpoints", "name": FILES["checkpoints"]}
    path = root / body["directory"] / body["name"]
    for raw in [b"\xff" * 20, b'{"a":1,"a":2}', b'{"x":{"shape":[],"dtype":"U8","data_offsets":[1,2]}}']:
        path.write_bytes(len(raw).to_bytes(8, "little") + raw + b"ab")
        assert lab.client.post(INSPECT, json=body).status_code == 422
    for name in ("../Text_Encoders/te.safetensors", str(path), "absent.safetensors"):
        assert lab.client.post(INSPECT, json=dict(body, name=name)).status_code == 409
    write_model(path, {"any.lora_down.weight": [1]})
    assert lab.client.post(INSPECT, json=body).status_code == 409
    write_model(path, {"shared_block_modulation.weight": [1], "layers.0.proj.ffn_up_gate.weight": [1]})
    assert lab.client.post(INSPECT, json=body).status_code == 409
    write_model(path, {"unknown": [1]})
    result = lab.client.post(INSPECT, json=body).json()
    assert result["confirm"] and not result["profile"] and not result["ready"]
    assert not lab.events


def test_private_notes_are_separate_from_presets_and_jobs(lab, tmp_path):
    url = LAB + "/models/notes"
    key = "Diffusion_Models/" + SPLIT["diffusion_model"]
    other = "Checkpoints/" + SPLIT["diffusion_model"]
    note = "Хорошо держит композицию.\nПутает цвета."
    assert lab.client.get(URL).json()["notes"] == {}
    assert lab.client.put(url, json={"key": key, "text": " " + note + " "}).json() == {key: note}
    assert lab.client.put(url, json={"key": other, "text": "Другая"}).is_success
    assert lab.client.put(URL, json={"models": {"fixture": payload()["binding"]}}).is_success
    assert lab.client.get(URL).json()["notes"] == {key: note, other: "Другая"}
    assert note not in (tmp_path / "Data" / "image-models.json").read_text(encoding="utf-8")
    assert finish(lab, submit(lab))["status"] == "completed"
    assert note.splitlines()[0] not in json.dumps(lab.body, ensure_ascii=False)
    assert lab.client.put(url, json={"key": key, "text": "Новое"}).json()[key] == "Новое"
    assert lab.client.put(url, json={"key": key, "text": ""}).json() == {other: "Другая"}
    for invalid in ("Checkpoints/../a.safetensors", "Text_Encoders/a.safetensors", "Checkpoints/a.json"):
        assert lab.client.put(url, json={"key": invalid, "text": note}).status_code == 422
    assert lab.client.put(url, json={"key": key, "text": "a" * 2001}).status_code == 422
    path = tmp_path / "Data" / "image-model-notes.json"
    path.write_text("invalid")
    result = lab.client.get(URL).json()
    assert result["notes_error"] and result["models"]["fixture"]
    assert lab.client.put(url, json={"key": key, "text": note}).status_code == 409
    assert path.read_text() == "invalid"


GALLERY = "/api/v1/gallery"


@pytest.mark.parametrize("profile", ["illustrious", "anima", "moss", "krea2", "krea2_turbo"])
def test_gallery_record_lifecycle(lab, profile, tmp_path):
    body = {**payload(profile), "gallery": {"characters": ["Лена"], "scene": "Чтение у окна"}}
    job = finish(lab, submit(lab, body, STUDIO))
    key = job["id"]
    url = GALLERY + "/" + key
    assert "gallery_warning" not in job and "Лена" not in json.dumps(job, ensure_ascii=False)
    row, = lab.client.get(GALLERY).json()["items"]
    assert row["id"] == key and row["characters"] == ["Лена"] and row["seed"] == 12
    assert row["model"] == FILES["checkpoints" if profile == "illustrious" else "diffusion_models"]
    recipe = lab.client.get(url).json()["recipe"]
    assert recipe["binding"]["profile"] == profile and recipe["params"]["positive"] == TEXT
    assert recipe["scene"] == "Чтение у окна" and recipe["params"]["steps"] > 0
    file = tmp_path / "Media/Studio" / job["image"]
    assert TEXT.encode() not in file.read_bytes()
    assert lab.client.get(url + "/thumbnail").headers["content-type"] == "image/jpeg"
    assert lab.client.patch(url, json={"favorite": True, "characters": ["Гость"]}).is_success
    assert lab.client.patch(url, json={"recipe": {}}).status_code == 422
    assert lab.client.get(url).json()["favorite"]
    assert lab.client.get(url).json()["characters"] == ["Гость"]
    assert lab.client.delete(url).is_success
    assert not file.exists() and (tmp_path / "Data/Gallery" / (key + ".json")).exists()
    assert lab.client.get(GALLERY).json()["items"] == []


def test_gallery_private_frames_and_test_import(lab, tmp_path):
    studio = finish(lab, submit(lab, url=STUDIO))
    assert lab.client.get(GALLERY + "/" + studio["id"]).json()["recipe"] is None
    old = tmp_path / "Media/Studio" / ("a"*32 + ".png")
    old.write_bytes((tmp_path / "Media/Studio" / studio["image"]).read_bytes())
    test = finish(lab, submit(lab))
    assert len(lab.client.get(GALLERY).json()["items"]) == 2
    assert lab.client.get(GALLERY + "?tests=true").json()["items"][0]["id"] == test["id"]
    url = GALLERY + "/import/" + test["id"]
    copy = lab.client.post(url).json()["id"]
    assert lab.client.post(url).json()["id"] == copy and copy != test["id"]
    assert lab.client.get(GALLERY + "?tests=true").json()["items"][0]["imported"]
    assert lab.client.get(GALLERY + "/" + copy).json()["recipe"] is None
    assert lab.client.delete(GALLERY + "/" + copy).is_success
    assert lab.client.get(URL + "/" + test["id"]).is_success and old.is_file()
    assert lab.client.post(GALLERY + "/import/" + studio["id"]).status_code == 409
    assert lab.client.delete(GALLERY + "/other").status_code == 409
    invalid = tmp_path / "Tests/Images" / ("b"*32 + ".png")
    invalid.write_bytes(b"bad")
    assert lab.client.post(GALLERY + "/import/" + invalid.stem).status_code == 409


def test_gallery_detail_keeps_settings_without_images(lab, monkeypatch, tmp_path):
    body = detail_request(lab, monkeypatch)
    body["gallery"] = {}
    monkeypatch.setattr(comfy.face_search, "locate", AsyncMock(return_value=Crop(x=50, y=50, side=80)))
    job = finish(lab, submit(lab, body, STUDIO))
    first = lab.client.get(GALLERY + "/" + job["original"]).json()
    last = lab.client.get(GALLERY + "/" + job["id"]).json()
    assert first["stage"] == "scene" and first["recipe"]["detail"] is None
    assert last["stage"] == "final" and last["original"] == job["original"]
    assert last["recipe"]["detail"]["strength"] == 80
    for path in (tmp_path / "Data/Gallery").glob("*.json"):
        text = path.read_text(encoding="utf-8")
        assert body["reference"]["data"] not in text and '"crop"' not in text


def test_gallery_blocks_redirected_files(lab, tmp_path):
    job = finish(lab, submit(lab, url=STUDIO))
    folder = tmp_path / "Media/Studio"
    outside = tmp_path / "private"
    outside.write_bytes(b"secret")
    link = folder / ("c"*32 + ".png")
    try:
        link.symlink_to(outside)
    except OSError:
        pytest.skip("Symlink creation unavailable")
    assert lab.client.delete(GALLERY + "/" + link.stem).status_code == 409
    assert lab.client.get(GALLERY + "/" + link.stem + "/thumbnail").status_code == 409
    record = tmp_path / "Data/Gallery" / (job["id"] + ".json")
    record.unlink()
    record.symlink_to(outside)
    assert lab.client.patch(GALLERY + "/" + job["id"], json={"favorite": True}).status_code == 409
    assert lab.client.get(GALLERY).json()["skipped"] == 1
    assert outside.read_bytes() == b"secret"


def test_gallery_portrait_owner_copy_and_deletion(lab):
    c = lab.client
    assert c.post("/api/v1/demo").is_success
    profile = c.get("/api/v1/state").json()["character"]
    owner = profile["persona_id"]
    path = "/api/v1/personas/" + owner
    job = finish(lab, submit(lab, url=STUDIO))
    frame = GALLERY + "/" + job["id"]
    save = frame + "/portrait"
    params = {"owner": owner, "version": profile["version"]}
    assert c.post(save, params=params).is_client_error
    params.update(consent=True)
    assert c.post(save, params=params | {"owner": "wrong"}).status_code == 409
    assert c.post(save, params=params).is_success
    assert c.post(save, params=params).status_code == 409
    person = c.get(path).json()["persona"]
    ref = person["portrait_reference_id"]
    assert person["reference_ids"] == [ref] and not person["avatar_reference_id"]
    assert c.post(save, params=params | {"version": person["version"]}).is_success
    assert c.get(path).json()["persona"] == person
    assert c.delete(frame).is_success
    portrait = LAB + "/appearances/" + owner + "/portrait"
    assert c.get(portrait, params={"ref": "wrong"}).status_code == 404
    response = c.get(portrait, params={"ref": ref})
    assert response.headers["content-type"] == "image/webp", (response.status_code, response.content[:200])
    assert c.get(LAB + "/appearances").json()["items"][0]["portrait"] == ref
    assert ref not in c.get(path + "/export").text
    copy = c.post(path + "/duplicate").json()
    other = copy["portrait_reference_id"]
    assert other != ref and copy["reference_ids"] == [other]
    assert c.get("/api/v1/references/" + ref).status_code == 404
    assert c.get(portrait, params={"ref": other}).status_code == 404
    assert c.get(portrait, params={"ref": ref}).content == c.get("/api/v1/references/" + other).content
    assert c.delete("/api/v1/references/" + other).is_success
    assert not c.get("/api/v1/personas/" + copy["id"]).json()["persona"]["portrait_reference_id"]
    assert c.post(path + "/activate").is_success
    assert c.put(path, json=person | {"portrait_reference_id": None}).status_code == 409
    assert c.put(path + "?confirmed=true", json=person | {"portrait_reference_id": "wrong"}).is_client_error
    assert c.put(path + "?confirmed=true", json=person | {"portrait_reference_id": None}).is_success
    assert c.get(portrait, params={"ref": ref}).status_code == 404


def test_persona_outfits_are_named_and_portable(lab):
    c = lab.client
    c.post("/api/v1/demo")
    owner = c.get("/api/v1/state").json()["character"]["persona_id"]
    path = "/api/v1/personas/" + owner
    doc = c.get(path).json()["persona"]
    assert not doc["outfits"] and not doc["portrait_reference_id"]
    item = {"name": "Парк", "description": "Светлый пиджак"}
    for outfits in [[item, dict(item, name=" парк ")], [dict(item, description=" ")],
                    [dict(item, name=str(i)) for i in range(13)]]:
        assert c.put(path, json=doc | {"outfits": outfits}).status_code == 422
    assert c.put(path, json=doc | {"outfits": [item]}).is_success
    assert c.get(path + "/export").json()["outfits"] == [item]
    assert c.get(LAB + "/appearances").json()["items"][0]["outfits"] == [item]


LORA_URL = LAB + "/loras/inspect"
STYLE = "style.safetensors"
LIGHT = "set/light.safetensors"
ADAPTERS = [{"name": STYLE, "strength": .45}, {"name": LIGHT, "strength": 1.15}]
PAIRS = {"layer.lora_down.weight": [2, 5], "layer.lora_up.weight": [6, 2]}
MARKERS = {
    "illustrious": {"model.diffusion_model.input_blocks.0.0.weight": [320, 4, 3, 3],
                    "model.diffusion_model.label_emb.0.0.weight": [1280, 2816]},
    "moss": {"shared_block_modulation.weight": [1], "layers.0.proj.ffn_up_gate.weight": [1]},
    "anima": {"blocks.0.mlp.layer1.weight": [1], "llm_adapter.blocks.0.cross_attn.q_proj.weight": [1]},
    "krea2": {"txtfusion.projector.weight": [1], "first.weight": [1], "blocks.0.attn.wq.weight": [1]},
}


def lora_files(lab, profile, monkeypatch):
    folder = lab.manager.storage.folder("models")
    kind = "checkpoints" if profile == "illustrious" else "diffusion_models"
    model = FILES[kind]
    write_model(folder / engines.MODEL_FOLDERS[kind] / model,
                {**MARKERS[profile.removesuffix("_turbo")], "layer.weight": [6, 5]})
    root = folder / "LoRA"
    (root / "set").mkdir(parents=True)
    write_model(root / STYLE, PAIRS)
    write_model(root / LIGHT, {"layer.lora_A.weight": [3, 5], "layer.lora_B.weight": [6, 3]})
    monkeypatch.setitem(NODE_TYPES, "LoraLoader", ({"model": "MODEL", "clip": "CLIP",
                        "lora_name": [STYLE, LIGHT.replace("/", "\\")], "strength_model": "FLOAT",
                        "strength_clip": "FLOAT"}, ["MODEL", "CLIP"]))
    return root, {"profile": profile, "model": model, "names": [STYLE, LIGHT]}


@pytest.mark.parametrize("profile", [*MARKERS, "krea2_turbo"])
def test_adapter_chain(lab, profile, monkeypatch):
    root, selection = lora_files(lab, profile, monkeypatch)
    assert len(lab.client.get(URL).json()["loras"]["files"]) == 2
    checks = lab.client.post(LORA_URL, json=selection)
    assert [r["status"] for r in checks.json()] == ["match", "match"]
    assert "private fixture" not in checks.text and not lab.events
    body = {**payload(profile), "loras": ADAPTERS, "gallery": {}}
    result = finish(lab, submit(lab, body, STUDIO))
    assert result["status"] == "completed", result
    graph = lab.body["prompt"]
    assert graph["20"]["inputs"] == {"model": ["1", 0], "clip": ["2", 0], "lora_name": STYLE,
                                     "strength_model": .45, "strength_clip": .45}
    assert graph["21"]["inputs"] == {"model": ["20", 0], "clip": ["20", 1],
                                     "lora_name": LIGHT.replace("/", "\\"),
                                     "strength_model": 1.15, "strength_clip": 1.15}
    assert graph["7"]["inputs"]["model"] == ["21", 0]
    assert graph["4"]["inputs"] == {"text": TEXT, "clip": ["21", 1]}
    if graph["5"]["class_type"] == "CLIPTextEncode":
        assert graph["5"]["inputs"]["clip"] == ["21", 1]
    assert "style.safetensors" not in json.dumps(result)
    assert result["report"]["parameters"]["lora_count"] == 2
    base_bytes = sum((root.parent / engines.MODEL_FOLDERS[comfy.SLOTS[slot][0]] / name).stat().st_size
                     for slot, name in body["binding"]["components"].items())
    assert result["metrics"]["estimated_mib"] == 512 + 32 + (base_bytes + 1048575) // 1048576 + 1
    recipe = lab.client.get(GALLERY + "/" + result["id"]).json()["recipe"]
    assert recipe["loras"] == [dict(a, confirmed=False) for a in ADAPTERS]
    # The catalog has changed since the user checked it.
    write_model(root / LIGHT, {"layer.lora_A.weight": [3, 8], "layer.lora_B.weight": [6, 3]})
    rejected = finish(lab, submit(lab, body))
    assert rejected["status"] == "failed" and "слоёв" in rejected["error"] and len(lab.graphs) == 1


def test_lora_in_both_face_passes(lab, monkeypatch):
    lora_files(lab, "illustrious", monkeypatch)
    body = {**detail_request(lab, monkeypatch), "loras": ADAPTERS}
    monkeypatch.setattr(comfy.face_search, "locate", AsyncMock(return_value=Crop(x=50, y=50, side=80)))
    lab.action = "auto"
    result = finish(lab, submit(lab, body))
    assert result["status"] == "completed", result
    assert len(lab.graphs) == 2
    for request in lab.graphs:
        graph = request["prompt"]
        assert graph["13"]["inputs"]["model"] == ["21", 0]
        assert graph["7"]["inputs"]["model"] == ["13", 0]


def test_lora_unknown_requires_confirmation_and_mismatch_cannot_be_overridden(lab, monkeypatch):
    root, selection = lora_files(lab, "moss", monkeypatch)
    unknown = {"other.lora_A.weight": [4, 5], "other.lora_B.weight": [6, 4]}
    write_model(root / STYLE, unknown)
    assert lab.client.post(LORA_URL, json=selection).json()[0]["status"] == "unknown"
    body = {**payload("moss"), "loras": [dict(ADAPTERS[0])]}
    assert finish(lab, submit(lab, body))["status"] == "failed" and not lab.graphs
    body["loras"][0]["confirmed"] = True
    assert finish(lab, submit(lab, body))["status"] == "completed"
    write_model(root / STYLE, unknown, ss_base_model_version="sdxl_base_v1-0")
    assert finish(lab, submit(lab, body))["status"] == "failed" and len(lab.graphs) == 1
    write_model(root / STYLE, unknown, **{"modelspec.architecture": "moss-image/lora"})
    assert lab.client.post(LORA_URL, json=selection).json()[0]["status"] == "match"
    for shapes in ({"other": [1]}, {"other.lora_up.weight": [2, 3]}, {**PAIRS, "layer.lora_up.weight": [6, 3]}):
        write_model(root / STYLE, shapes)
        assert lab.client.post(LORA_URL, json=selection).json()[0]["status"] == "error"
    (root / STYLE).write_bytes(b"partial")
    assert lab.client.post(LORA_URL, json=selection).json()[0]["status"] == "error"
    (root / STYLE).unlink()
    assert lab.client.post(LORA_URL, json=selection).json()[0]["status"] == "error"


def test_reject_unsafe_loras(lab):
    item = ADAPTERS[0]
    invalid = [[dict(item, name=name)] for name in ("../x.safetensors", "file.pt", "x:foo.safetensors",
                                                    "/file.safetensors", "NUL.safetensors")]
    invalid += [[dict(item, strength=n)] for n in (False, 0, -1, 2.01, "1")]
    invalid += [[item, dict(item, name=STYLE.upper())], [dict(item, name=f"{i}.safetensors") for i in range(5)]]
    for adapters in invalid:
        assert lab.client.post(URL, json={**payload(), "loras": adapters}).status_code == 422
    assert not lab.graphs


def test_saved_model_picks(lab, tmp_path):
    url = LAB + "/models/picks"
    library = {"models": {key: payload()["binding"] for key in ("first", "second")}}
    assert lab.client.put(URL, json=library).is_success
    assert lab.client.get(URL).json()["picks"] == {"favorites": [], "last": {}}
    for change in ({"favorite": True}, {"favorite": True}, {"view": "studio"}):
        assert lab.client.put(url, json=dict(change, id="first")).is_success
    assert lab.client.put(url, json={"id": "second", "view": "lab"}).is_success
    picks = lab.client.get(URL).json()["picks"]
    assert picks == {"favorites": ["first"], "last": {"lab": "second", "studio": "first"}}
    assert lab.client.put(url, json={"id": "first", "favorite": False}).json()["favorites"] == []
    assert lab.client.put(url, json={"id": "unknown", "favorite": True}).status_code == 409
    for invalid in ({}, {"id": "../"}, {"favorite": "true"}, {"favorite": True, "view": "studio"}):
        assert lab.client.put(url, json={"id": "first", **invalid}).status_code == 422
    path = tmp_path / "Data" / "image-preferences.json"
    path.write_text("invalid")
    data = lab.client.get(URL).json()
    assert data["picks_error"] and data["models"]["first"]
    assert lab.client.put(url, json={"id": "first", "favorite": True}).status_code == 409
    assert path.read_text() == "invalid"


def test_gallery_technical_only_and_trash(lab, tmp_path):
    job = finish(lab, submit(lab, url=STUDIO))
    key = job["id"]
    row, = lab.client.get(GALLERY).json()["items"]
    assert row["seed"] == 12 and row["width"] == row["height"] == 256
    assert row["steps"] and row["bytes"] and row["elapsed_ms"] >= 0 and row["peak_vram"] > 0
    data = lab.client.get(GALLERY + "/" + key).json()
    assert data["recipe"] is None and data["technical"]["params"]["seed"] == 12
    assert {"positive", "negative"}.isdisjoint(data["technical"]["params"])
    assert not row["search_text"] and TEXT not in json.dumps(data, ensure_ascii=False)

    def batch(action, *ids):
        return lab.client.post(GALLERY + "/batch", json={"action": action, "ids": ids})

    assert batch("trash", "../other").status_code == 422
    assert batch("purge", key).json()["changed"] == 0
    assert batch("trash", key, key, "0"*32).json() == {"changed": 1, "failed": ["0"*32]}
    assert lab.client.get(GALLERY + "?trash=true").json()["items"] == [row]
    assert lab.client.get(GALLERY + "/" + key + "/thumbnail?trash=true").is_success
    assert lab.client.get(GALLERY + "?trash=true&tests=true").status_code == 409
    active = tmp_path / "Media/Studio" / job["image"]
    active.write_bytes(b"occupied")
    assert batch("restore", key).json()["changed"] == batch("purge", key).json()["changed"] == 0
    assert active.read_bytes() == b"occupied"
    active.unlink()
    assert batch("restore", key).json()["changed"] == 1
    assert lab.client.get(GALLERY + "/" + key).json() == data
    assert batch("trash", key).json()["changed"] == batch("purge", key).json()["changed"] == 1
    assert not (tmp_path / "Media/Trash" / job["image"]).exists()
    assert not (tmp_path / "Data/Gallery" / (key + ".json")).exists()


def test_import_preserves_saved_text_and_test_original(lab):
    body = {**payload(), "gallery": {"idea": "Лес осенью", "scene": "Осенний лес вечером"}}
    test = finish(lab, submit(lab, body))
    key = test["id"]
    source = lab.client.get(GALLERY + "/" + key + "?tests=true").json()["recipe"]
    assert source["idea"] == body["gallery"]["idea"] and source["params"]["positive"] == TEXT
    copy = lab.client.post(GALLERY + "/import/" + key).json()["id"]
    assert lab.client.get(GALLERY + "/" + copy).json()["recipe"] == source
    row, = lab.client.get(GALLERY).json()["items"]
    assert source["idea"] in row["search_text"]
    for action in ["trash", "purge"]:
        assert lab.client.post(GALLERY + "/batch", json={"action": action, "ids": [copy]}).json()["changed"] == 1
    assert lab.client.get(URL + "/" + key).is_success


def test_gallery_legacy_header(lab, tmp_path):
    from PIL.PngImagePlugin import PngInfo

    folder = tmp_path / "Media/Studio"
    folder.mkdir(parents=True, exist_ok=True)
    graph = {"1": {"class_type": "KSampler", "inputs": {"seed": 0, "steps": 15}},
             "2": {"class_type": "UNETLoader", "inputs": {"unet_name": "sub/file.safetensors"}}}
    for key, text in [("a", "secret\nSteps: 30, Seed: 42, Model: abc"), ("b", json.dumps(graph)),
                      ("c", json.dumps({**graph, "3": graph["1"]})), ("d", "{invalid")]:
        info = PngInfo()
        info.add_text("parameters" if key == "a" else "prompt", text)
        Image.new("RGB", (37, 45)).save(folder / (key*32 + ".png"), pnginfo=info)
    rows = {r["id"][0]: r for r in lab.client.get(GALLERY).json()["items"]}
    assert "secret" not in str(rows) and rows["a"]["model"] == "abc" and rows["a"]["seed"] == 42
    assert rows["b"]["model"] == "file.safetensors" and rows["b"]["seed"] == 0
    assert rows["c"]["seed"] is rows["d"]["seed"] is None and rows["d"]["height"] == 45


def test_gallery_private_face_parameters(lab, monkeypatch, tmp_path):
    body = detail_request(lab, monkeypatch)
    body["detail"]["negative"] = "private negative"
    monkeypatch.setattr(comfy.face_search, "locate", AsyncMock(return_value=Crop(x=50, y=50, side=80)))
    job = finish(lab, submit(lab, body, STUDIO))
    assert job["image"] and job["original"]
    for key in (job["original"], job["id"]):
        data = (tmp_path / "Data/Gallery" / (key + ".json")).read_text(encoding="utf-8")
        assert "technical" in data and TEXT not in data and body["reference"]["data"] not in data
        assert body["detail"]["prompt"] not in data and body["detail"]["negative"] not in data
