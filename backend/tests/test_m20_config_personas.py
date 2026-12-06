import pytest
from pydantic import ValidationError

from velvet.ai_lab.config import local_path, write_json
from velvet.ai_lab.presets import load_presets
from velvet.ai_lab.registry import ImageModel, ModelRegistry, load_registry
from velvet.extension.safety import ContentRequest, SafetyBaseline
from velvet.personas.models import Persona
from velvet.personas.store import PersonaStore


def test_registry_and_schema(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    registry = load_registry(user=tmp_path)
    assert registry.get_model("chat_default").enabled is False
    assert "properties" in ModelRegistry.model_json_schema()
    presets = load_presets(registry, user=tmp_path)
    with pytest.raises(ValueError, match="not enabled"):
        presets.resolve(registry)


def test_duplicate_ids():
    with pytest.raises(ValidationError, match="Duplicate"):
        ModelRegistry.model_validate({"llm_models": [{"id": "same"}, {"id": "same"}]})


def test_split_components():
    with pytest.raises(ValidationError):
        ImageModel.model_validate({
            "id": "test", "family": "test", "architecture": "split",
            "components": {"diffusion_model": "model"}
        })


@pytest.mark.parametrize("relative", ["../outside", r"C:\outside", "/outside", r"..\outside"])
def test_paths(tmp_path, relative):
    with pytest.raises(ValueError):
        local_path(tmp_path, relative)


def test_user_registry(tmp_path):
    path = tmp_path / "config" / "models_registry.user.json"
    write_json(path, {"llm_models": [{"id": "candidate"}]})
    assert load_registry(user=tmp_path).get_model("candidate").enabled is False
    write_json(path, {"llm_models": [{"id": "chat_default"}]})
    with pytest.raises(ValidationError, match="Duplicate"):
        load_registry(user=tmp_path)


def test_presets_merge(tmp_path):
    path = tmp_path / "config" / "presets.user.json"
    write_json(path, {"presets": {"default": {"reserve_vram_mib": 1024}}})
    registry = load_registry(user=tmp_path)
    assert load_presets(registry, user=tmp_path).presets["default"].reserve_vram_mib == 1024


def test_persona_persistence(tmp_path):
    store = PersonaStore(user=tmp_path)
    assert len(store.list()) >= 2
    persona = Persona(id="local", name="Тест", system_prompt="Обсуждение книг",
                      extra={"nested": {"value": [1, "тест"]}})
    store.save(persona)
    assert PersonaStore(user=tmp_path).get("local") == persona


@pytest.mark.parametrize("assessment", [
    "minor", "nonconsensual_real_person", "real_person_face_swap", "explicit", "unknown"
])
def test_safety_reject(assessment):
    assert not SafetyBaseline.check(ContentRequest(assessment=assessment)).allowed


def test_neutral_fixture():
    assert SafetyBaseline.check(ContentRequest(assessment="neutral")).allowed
