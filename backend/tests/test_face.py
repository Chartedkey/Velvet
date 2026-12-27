import base64
import hashlib
import io
import json
from pathlib import Path
from zipfile import ZipFile

import pytest
from PIL import Image
from pydantic import ValidationError

from velvet.ai_lab import face
from velvet.ai_lab.comfy import ImageTest
from velvet.ai_lab.image_graphs import build, configure_run, validate_links
from velvet.ai_lab.performance import image_report
from velvet.ai_lab.reference import Reference, normalize
from velvet.engine_runtime import EngineError
from velvet.storage import Storage


def sample():
    img = Image.new("RGB", (240, 160), "red")
    img.paste("blue", (60, 40, 140, 120))
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return {"data": base64.b64encode(buf.getvalue()).decode(), "strength": 70, "mode": "face",
            "crop": {"x": 60, "y": 40, "side": 80}}


def test_only_square_reaches_clip_vision():
    data = sample()
    body = ImageTest(binding={"profile": "illustrious", "components": {"checkpoint": "sample.safetensors"}},
                     params={"positive": "a new setting", "width": 832, "height": 1216, "seed": 42}, reference=data)
    with Image.open(io.BytesIO(normalize(body.reference, (832, 1216)))) as square:
        assert square.size == (224, 224)
        assert square.getcolors() == [(224 * 224, (0, 0, 255))]
        assert not square.info
    graph = build(body.binding, body.params)
    original = build(body.binding, body.params)
    configure_run(graph, body, "reference.png")
    assert graph["6"] == original["6"] and graph["6"]["class_type"] == "EmptyLatentImage"
    assert graph["7"]["inputs"] == {**original["7"]["inputs"], "model": ["13", 0]}
    assert graph["4"] == original["4"] and graph["5"] == original["5"]
    assert graph["13"]["inputs"]["weight"] == .7
    assert graph["13"]["inputs"]["image"] == ["10", 0]
    assert graph["11"]["inputs"]["ipadapter_file"] == face.ADAPTER
    assert graph["12"]["inputs"]["clip_name"] == face.VISION
    with pytest.raises(ValueError):
        validate_links(graph, "9")
    report = image_report(body)
    assert report["parameters"]["reference_mode"] == "face"
    assert all(value not in json.dumps(report) for value in (data["data"], "sample.", "crop", "reference.png"))
    data["crop"]["x"] = 220
    with pytest.raises(EngineError):
        normalize(Reference(**data), (512, 512))


@pytest.mark.parametrize("patch", [
    {"mode": "frame"}, {"mode": "appearance"}, {"crop": None}, {"crop": {"x": 0, "y": 0, "side": 31}},
    {"crop": {"x": -1, "y": 0, "side": 100}}, {"crop": {"x": True, "y": 0, "side": 64}},
    {"archive": "../custom.py"}, {"strength": 101},
])
def test_bad_face(patch):
    with pytest.raises(ValidationError):
        Reference(**{**sample(), **patch})


def test_temporary_module_is_pinned_and_isolated(tmp_path, monkeypatch):
    storage = Storage(tmp_path.resolve())
    root = face.folder(storage)
    root.mkdir(parents=True)
    file = root / face.ARCHIVE
    monkeypatch.setattr(face, "SOURCES", {"__init__.py": hashlib.sha256(b"fixture").hexdigest()})
    with ZipFile(file, "w") as archive:
        archive.writestr(face.PACKAGE + "/__init__.py", b"fixture")
        archive.writestr(face.PACKAGE + "/prestartup_script.py", b"not allowed")
        archive.writestr("../outside", b"untrusted")
    with face.extension(storage) as args:
        assert args[0] == "--extra-model-paths-config" and args[2] == "--whitelist-custom-nodes"
        config = Path(args[1])
        paths = json.loads(config.read_text())["velvet_face"]
        assert paths["clip_vision"] == paths["ipadapter"] == str(root)
        assert paths["is_default"] is True
        node = Path(paths["custom_nodes"]) / args[3]
        assert [p.name for p in node.iterdir()] == ["__init__.py"]
        assert (node / "__init__.py").read_bytes() == b"fixture"
    assert not node.exists() and not config.exists()
    with ZipFile(file, "w") as archive:
        archive.writestr(face.PACKAGE + "/__init__.py", b"changed")
    with pytest.raises(EngineError):
        with face.extension(storage):
            pytest.fail("Unexpected unverified node")
    assert not any(row["ok"] for row in face.components(storage))


def test_weight_check_detects_substitution(tmp_path, monkeypatch):
    storage = Storage(tmp_path.resolve())
    root = face.folder(storage)
    root.mkdir(parents=True)
    monkeypatch.setattr(face, "WEIGHTS", {face.VISION: (4, hashlib.sha256(b"good").hexdigest())})
    with pytest.raises(EngineError):
        face.verify_weights(storage)
    model = root / face.VISION
    model.write_bytes(b"good")
    assert face.verify_weights(storage) == {face.VISION: 4}
    other = root / "new"
    other.write_bytes(b"fake")
    other.replace(model)
    with pytest.raises(EngineError):
        face.verify_weights(storage)
