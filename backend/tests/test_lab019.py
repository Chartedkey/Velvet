import base64
import io
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from PIL import Image, PngImagePlugin
from pydantic import ValidationError

from velvet.ai_lab.assistant import PromptRequest
from velvet.ai_lab.comfy import ImageTest
from velvet.ai_lab.diagnostics import execution_error
from velvet.ai_lab.guard import ImageGuard, Protection, SafetyStop, trace
from velvet.ai_lab.image_graphs import build, configure_run
from velvet.ai_lab.performance import image_report, measurement
from velvet.ai_lab.reference import Reference, normalize, temporary_input
from velvet.engines import EngineError
from velvet.storage import Storage, desktop_lease

SPLIT = {"diffusion_model": "d.safetensors", "text_encoder": "t.safetensors", "vae": "v.safetensors"}


def example(profile, **kwargs):
    files = {"checkpoint": "m.safetensors"} if profile == "illustrious" else SPLIT
    return ImageTest(binding={"profile": profile, "components": files},
                     params={"positive": "test", "seed": 42}, **kwargs)


def test_reference_scrub_crop_and_error_cleanup(tmp_path):
    data = io.BytesIO()
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("secret", "private text")
    Image.new("RGB", (43, 52)).save(data, format="PNG", pnginfo=metadata)
    ref = Reference(data=base64.b64encode(data.getvalue()).decode(), strength=65)
    body = example("illustrious", reference=ref, tiled_vae=True)
    canvas = normalize(ref, (256, 384))
    with pytest.raises(RuntimeError):
        with temporary_input(Storage(tmp_path), canvas) as file:
            path = tmp_path / "Tests/ComfyInput" / file
            with Image.open(path) as output:
                assert output.size == (256, 384) and not output.info
            graph = build(body.binding, body.params)
            configure_run(graph, body, file)
            assert graph["6"]["class_type"] == "VAEEncode"
            assert graph["7"]["inputs"]["denoise"] == .35
            assert graph["8"]["class_type"] == "VAEDecodeTiled"
            assert graph["10"]["inputs"]["image"] == file
            assert ref.data not in json.dumps(graph)
            report = image_report(body)
            assert ref.data not in json.dumps(report) and file not in json.dumps(report)
            assert report["parameters"]["reference_strength"] == 65
            raise RuntimeError
    assert not path.exists()
    assert build(body.binding, body.params)["6"]["class_type"] == "EmptyLatentImage"


@pytest.mark.parametrize("data", ["evil", "data:image/png;base64,abcd", "../../private"])
def test_reference_rejects_bad_image(data):
    with pytest.raises(EngineError):
        normalize(Reference(data=data), (256, 256))


@pytest.mark.parametrize("profile,options", [
    ("moss", {"reference": {"data": "abcd"}}),
    ("illustrious", {"reference": {"data": "abcd", "strength": 100}}),
    ("illustrious", {"cpu_encoder": True, "allow_ram": True}),
    ("moss", {"cpu_encoder": True}), ("krea2", {"bf16": True}),
    ("anima", {"bf16": True, "allow_ram": True}),
])
def test_bad_options(profile, options):
    with pytest.raises(ValidationError):
        example(profile, **options)


def test_krea_compatibility_and_error_sanitization():
    body = example("krea2_turbo", cpu_encoder=True, bf16=True, allow_ram=True)
    graph = build(body.binding, body.params)
    configure_run(graph, body, None)
    assert graph["2"]["inputs"]["device"] == "cpu"
    assert graph["7"]["inputs"]["model"] == ["10", 0]
    assert graph["10"]["inputs"] == {"model": ["1", 0], "dtype": "bf16"}
    job = {"metrics": {}, "kind": "image", "status": "failed"}
    event = {"node_id": "7", "node_type": "private", "prompt_id": "id", "exception_type": "ValueError",
             "exception_message": "Expected trailing dimension of mat1 to be divisible by 16 but got mat1 shape: (69120x12). private"}
    status = {"messages": [["execution_error", event]]}
    error = execution_error(status, "id", graph, job)
    assert all(value in str(error) for value in ("KSampler", "ValueError", "12", "16"))
    assert job["reason"] == "matrix_alignment"
    assert "private" not in str(error) + json.dumps(measurement(job))
    assert "KSampler" not in str(execution_error(status, "other", graph, {}))
    for key in ["unknown", "5"]:
        event.update(node_id=key, exception_type="private", exception_message="private")
        assert "private" not in str(execution_error(status, "id", graph, {}))


def test_critical_first_during_decode():
    job = {"metrics": {}, "phase": "rendering", "started": 0, "node": "VAEDecodeTiled"}
    guard = ImageGuard(Protection(), job, "")
    sample = {"gpu": {"source": "nvml", "free": 491, "total": 12288}, "ram_free": 18000, "ram_total": 65536}
    trace(job, sample)
    with pytest.raises(SafetyStop):
        guard.observe(sample, 2)
    assert job["metrics"]["critical_first"] and job["metrics"]["low_ms"] == 0
    assert job["metrics"]["peak_decode"] == 12288 - 491


def test_prompt_style_creativity_and_constraints():
    args = dict(scene="Сцена", profile="illustrious", model="local", negative=True)
    draft = PromptRequest(**args, mode="creative", art="custom", appearance="Черты", custom_art="Гуашь").prepare()
    assert "Гуашь" in draft.messages[0].content and "Черты" in draft.messages[0].content
    assert "Гуашь" not in draft.system and "clothes" in draft.system and "Never exclude" in draft.system
    strict = PromptRequest(**args, mode="translate", style="natural").prepare()
    assert "Add no details" in strict.system and "fluent" in strict.system
    assert strict.options.temperature < draft.options.temperature
    with pytest.raises(EngineError):
        PromptRequest(**args, art="custom", custom_art="  ").prepare()


def test_sidecar_update_and_reopen(tmp_path):
    # Exercise the actual stdin protocol, including an open writer during interpreter shutdown.
    core = tmp_path / "Проверка" / "Core"
    core.mkdir(parents=True)
    env = dict(os.environ, LOCALAPPDATA=str(tmp_path), PYTHONIOENCODING="utf-8",
               PYTHONPATH=str(Path(__file__).resolve().parents[1]))
    env.pop("VELVET_DATA_DIR", None)
    for _ in range(2):
        child = subprocess.Popen([sys.executable, "-m", "velvet", "--desktop-core", str(core)],
                                 stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
        try:
            child.stdin.write(b"prepare-update\n")
            child.stdin.flush()
            assert child.wait(timeout=20) == 0, child.stderr.read()
            assert child.stdout.read().splitlines()[-2:] == [b"VELVET_UPDATE=ready", b"VELVET_STOPPED"]
            with desktop_lease(tmp_path / "Velvet"):
                pass
        finally:
            if child.poll() is None:
                child.kill()
                child.wait()
            for pipe in (child.stdin, child.stdout, child.stderr):
                pipe.close()
    assert len(list((core.parent / "Backups").glob("update-*.sqlite3"))) == 2
