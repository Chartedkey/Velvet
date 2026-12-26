import copy
import hashlib
import json
import shutil

import pytest

from velvet.ai_lab.config import bundled_root
from velvet.ai_lab.image_graphs import (
    Binding, ImageLibrary, build, check_nodes, library, template, validate_links, verify_components,
)
from velvet.engines import EngineError

SPLIT = {"diffusion_model": "local.safetensors", "text_encoder": "folder/encoder.safetensors",
         "vae": "decoder.safetensors"}
SINGLE = {"checkpoint": "renamed.safetensors"}
PROMPT = '  Пример с кавычками "..." и {скобками}\n$seed  '


def binding(name="anima", files=None, **defaults):
    return Binding(profile=name, components=files or SPLIT, defaults=defaults)


@pytest.mark.parametrize("name,clip,latent", [
    ("illustrious", None, "EmptyLatentImage"),
    ("anima", "stable_diffusion", "EmptyLatentImage"),
    ("moss", "moss_image", "EmptyFlux2LatentImage"),
    ("krea2", "krea2", "EmptyLatentImage"),
    ("krea2_turbo", "krea2", "EmptyLatentImage"),
])
def test_local_files_are_independent_of_templates(name, clip, latent):
    files = SPLIT if clip else SINGLE
    model = binding(name, files, steps=17)
    assert build(model, {"positive": PROMPT})["7"]["inputs"]["steps"] == 17
    g = build(model, {"positive": PROMPT, "seed": 123, "steps": 20})
    assert g["4"]["inputs"]["text"] == PROMPT
    assert g["6"]["class_type"] == latent
    assert g["7"]["inputs"]["seed"] == 123 and g["7"]["inputs"]["steps"] == 20
    assert g["9"]["class_type"] == "PreviewImage"
    if clip:
        assert g["1"]["inputs"]["unet_name"] == files["diffusion_model"]
        assert g["2"]["inputs"]["type"] == clip and g["2"]["inputs"]["clip_name"] == files["text_encoder"]
        assert g["3"]["inputs"]["vae_name"] == files["vae"]
    else:
        assert g["1"]["inputs"]["ckpt_name"] == files["checkpoint"]
        assert g["2"]["inputs"]["stop_at_clip_layer"] == -2 and g["8"]["inputs"]["vae"] == ["1", 2]
    assert (g["5"]["class_type"] == "ConditioningZeroOut") == (name == "krea2_turbo")
    renamed = {k: "new_" + v for k, v in files.items()}
    new_graph = build(binding(name, renamed), {"positive": "test"})
    assert new_graph["1"]["inputs"] != g["1"]["inputs"]
    assert g["4"]["inputs"]["text"] == PROMPT


def test_seven_records_four_families_independent_overrides():
    models = {}
    for i, key in enumerate(["illustrious", "anima", "moss", "moss", "moss", "krea2", "krea2_turbo"]):
        files = SINGLE if i == 0 else dict(SPLIT, diffusion_model=f"test{i}.safetensors")
        models[str(i)] = binding(key, files, steps=i + 10)
    data = ImageLibrary.model_validate_json(ImageLibrary(models=models).model_dump_json())
    assert len({library().profiles[m.profile].family for m in data.models.values()}) == 4
    for i, model in enumerate(data.models.values()):
        assert build(model, {"positive": "hello"})["7"]["inputs"]["steps"] == i + 10


@pytest.mark.parametrize("params", [
    {"positive": "  "}, {"width": 513}, {"height": 9999}, {"steps": True}, {"cfg": float("nan")},
    {"seed": -2}, {"sampler": "unknown"}, {"scheduler": "bad"}, {"foo": "bar"}, {"clip_skip": -2},
    {"positive": ["1", 0]}, {"width": "1024"}, {"seed": 2**53}, {"class_type": "SaveImage"},
])
def test_invalid_parameters(params):
    with pytest.raises(EngineError):
        build(binding(), {"positive": "ok", **params})


def test_distilled_and_missing_components():
    for params in ({"negative": "bad"}, {"cfg": 2}):
        with pytest.raises(EngineError):
            build(binding("krea2_turbo"), {"positive": "test", **params})
    for model in (binding("unknown"), binding("illustrious"), binding(files=SINGLE),
                  binding(files={"diffusion_model": "only.safetensors"})):
        with pytest.raises(EngineError):
            build(model, {"positive": "text"})


@pytest.mark.parametrize("bad", ["../a.safetensors", "C:/file.safetensors", "x.bin", "test.ckpt", "//server/x.safetensors"])
def test_untrusted_files(bad):
    with pytest.raises(ValueError):
        binding(files=dict(SPLIT, vae=bad))


def test_hash_and_node_allowlist(tmp_path):
    root = tmp_path / "workflows"
    shutil.copytree(bundled_root() / "workflows", root)
    profile = library(root).profiles["anima"]
    path = root / profile.spec.path
    graph = template(profile, root)
    graph["9"]["class_type"] = "UploadToCloud"
    path.write_text(json.dumps(graph))
    with pytest.raises(ValueError, match="SHA-256"):
        template(profile, root)
    profile.spec.sha256 = hashlib.sha256(path.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="Unsupported"):
        template(profile, root)
    for link in (["9", 0], ["missing", 0], ["8", -1]):
        graph = template(library().profiles["moss"])
        graph["9"]["inputs"]["images"] = link
        with pytest.raises(ValueError):
            validate_links(graph, "9")


def test_catalog_and_comfy_node_contract():
    model = binding("illustrious", SINGLE)
    row = {"name": SINGLE["checkpoint"], "visible": True, "bytes": 42}
    catalog = {"groups": [{"directory": "Checkpoints", "checked": True, "incomplete": False, "files": [row]}]}
    assert verify_components(model, catalog) == {"checkpoint": 42}
    row["visible"] = False
    with pytest.raises(EngineError):
        verify_components(model, catalog)

    g = build(model, {"positive": "test"})
    outputs = {"CheckpointLoaderSimple": ["MODEL", "CLIP", "VAE"], "CLIPSetLastLayer": ["CLIP"],
               "CLIPTextEncode": ["CONDITIONING"], "EmptyLatentImage": ["LATENT"], "KSampler": ["LATENT"],
               "VAEDecode": ["IMAGE"], "PreviewImage": []}
    info = {}
    for node in g.values():
        required = {}
        for key, v in node["inputs"].items():
            if isinstance(v, list):
                required[key] = [outputs[g[v[0]]["class_type"]][v[1]]]
            elif isinstance(v, str) and key != "text":
                required[key] = [[v]]
            else:
                required[key] = [{int: "INT", float: "FLOAT", str: "STRING"}[type(v)]]
        info[node["class_type"]] = {"input": {"required": required}, "output": outputs[node["class_type"]]}
    check_nodes(g, info)
    for change in ({"api_node": True}, {"input": {"required": {}}}, {"output": ["IMAGE"]}):
        wrong = copy.deepcopy(info)
        wrong["KSampler"].update(change)
        with pytest.raises(EngineError):
            check_nodes(g, wrong)
    info["KSampler"]["input"]["required"]["sampler_name"] = [["different"]]
    with pytest.raises(EngineError):
        check_nodes(g, info)
    del info["KSampler"]
    with pytest.raises(EngineError):
        check_nodes(g, info)
