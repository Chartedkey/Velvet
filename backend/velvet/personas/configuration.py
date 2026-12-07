"""Configuration resolution for current MockProvider and future engine consumers."""
from ..ai_lab.presets import load_presets
from ..ai_lab.registry import ImageModel, LLMModel, load_registry


def catalog(user, **paths):
    registry = load_registry(user=user, **paths)
    presets = load_presets(registry, user=user)
    return registry, presets.presets[presets.active]


def resolve_settings(persona, registry, preset):
    options = {
        field: getattr(persona, field) if getattr(persona, field) is not None else getattr(preset, field)
        for field in ("chat_model_id", "image_model_id", "workflow_id", "temperature", "context_length")
    }
    errors = {}
    for field, expected in (("chat_model_id", LLMModel), ("image_model_id", ImageModel)):
        identifier = options[field]
        try:
            model = registry.get_model(identifier)
        except KeyError:
            errors[field] = f"Модель «{identifier}» отсутствует в реестре."
            continue
        if not isinstance(model, expected):
            errors[field] = f"У модели «{identifier}» другой тип."
        elif not model.enabled or model.provider != "mock":
            errors[field] = f"Модель «{identifier}» недоступна на этом этапе."
    if options["workflow_id"]:
        workflow = registry.get_workflow(options["workflow_id"])
        if not workflow or not workflow.demo or workflow.spec:
            errors["workflow_id"] = f"Workflow «{options['workflow_id']}» недоступен."
    return options, errors
