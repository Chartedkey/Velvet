"""Translate errors from our own history entry into a bounded local diagnosis."""
import re

from ..engines import EngineError
from .ollama import MemoryLimit

KNOWN = {"ValueError", "TypeError", "RuntimeError", "AssertionError", "KeyError",
         "IndexError", "AttributeError", "OSError", "OutOfMemoryError", "NotImplementedError"}


def execution_error(status, prompt_id, graph, job):
    # Never echo exception messages, inputs, paths, or text supplied by a node.
    messages = status.get("messages")
    for event in reversed(messages if isinstance(messages, list) else []):
        if not isinstance(event, list) or len(event) != 2 or event[0] != "execution_error":
            continue
        data = event[1]
        if not isinstance(data, dict) or data.get("prompt_id", prompt_id) != prompt_id:
            continue
        key = str(data.get("node_id"))
        if key not in graph:
            continue
        node = graph[key]["class_type"]
        job["node"] = node
        kind = str(data.get("exception_type", "")).rsplit(".", 1)[-1]
        prefix = f"ComfyUI · {node} (узел {key})"
        if kind in KNOWN:
            prefix += " · " + kind
        message = str(data.get("exception_message", ""))[:4096].lower()
        if kind == "OutOfMemoryError" or "out of memory" in message:
            return MemoryLimit(prefix + ". Недостаточно памяти. Уменьшите разрешение или выберите меньшую модель.")
        if node == "KSampler" and "divisible by 16" in message and "mat1" in message:
            job["reason"] = "matrix_alignment"
            match = re.search(r"mat1 shape: *\(\d+x(\d{1,6})\)", message)
            detail = f"Размер {match[1]} не кратен 16." if match else "Размер матрицы должен быть кратен 16."
            hint = ""
            if graph["2"]["inputs"].get("type") == "krea2":
                hint = (" Попробуйте совместимые веса без FP8." if "10" in graph else
                        " Для Krea 2 с FP8 попробуйте режим BF16 с разрешением RAM.")
            return EngineError(f"{prefix}. {detail}{hint}")
        return EngineError(prefix + ". Ошибка выполнения узла. Проверьте совместимость компонентов графа.")
    if "out of memory" in str(status).lower():
        return MemoryLimit("Не хватает памяти. Уменьшите разрешение или выберите другую модель.")
    return EngineError("ComfyUI не завершил генерацию. В истории задания нет подробностей об ошибке.")
