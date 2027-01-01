"""Bounded local Ollama protocol. Never forward an upstream error or reasoning trace."""
import json
import time
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import Field, StrictBool, model_validator

from ..engine_catalog import MAX_RESPONSE, model_name
from ..engines import ENDPOINTS, EngineError
from .config import StrictModel


class Turn(StrictModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=32768)


class Options(StrictModel):
    temperature: float = Field(0.7, ge=0, le=2, strict=True)
    top_p: float = Field(0.9, gt=0, le=1, strict=True)
    top_k: int = Field(40, ge=1, le=200, strict=True)
    repeat_penalty: float = Field(1.1, ge=0.1, le=2, strict=True)
    num_ctx: int = Field(4096, ge=512, le=16384, strict=True)
    num_predict: int = Field(512, ge=1, le=4096, strict=True)
    seed: int | None = Field(None, ge=0, le=2147483647, strict=True)


class TextRequest(StrictModel):
    model: str = Field(min_length=1, max_length=256)
    system: str = Field("", max_length=4096)
    messages: list[Turn] = Field(min_length=1, max_length=101)
    options: Options = Field(default_factory=Options)
    think: StrictBool | None = None
    auto_continue: StrictBool = False

    @model_validator(mode="after")
    def check(self):
        if not model_name(self.model) or self.options.num_predict >= self.options.num_ctx:
            raise ValueError
        if len(self.messages) % 2 == 0 or sum(len(m.content) for m in self.messages) > 65536:
            raise ValueError
        for i, message in enumerate(self.messages):
            if not message.content.strip() or message.role != ("assistant" if i % 2 else "user"):
                raise ValueError
        return self

    def payload(self, keep_alive):
        messages = [{"role": "system", "content": self.system}] if self.system else []
        result = {"model": self.model, "messages": messages + [m.model_dump() for m in self.messages],
                  "stream": True, "keep_alive": keep_alive, "options": self.options.model_dump(exclude_none=True)}
        if self.think is not None:
            result["think"] = self.think
        return result


class StructuredRequest(TextRequest):
    """Assistant jobs expose only the validated result to the UI."""

    def preview(self, job):
        raise NotImplementedError


class EmptyAnswer(EngineError):
    """No visible content. Keep only the stop category, never reasoning text."""


class MemoryLimit(EngineError):
    pass


def number(data, key):
    value = data.get(key)
    return value if type(value) is int and 0 <= value < 2**60 else None


def parse(raw, *, path="", status=None):
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
    if "error" in data:
        error = str(data["error"]).lower()
        if any(x in error for x in ("out of memory", "requires more", "allocate", "cuda malloc", "oom")):
            raise MemoryLimit("Не хватает памяти. Уменьшите контекст или освободите память.")
        # Do not echo server text, which can include prompts, paths or model internals.
        step = {"/api/generate": "загрузка модели", "/api/chat": "ответ модели",
                "/api/show": "проверка модели", "/api/ps": "проверка памяти"}.get(path, "запрос")
        label = f"Ollama · {step}" + (f" · HTTP {status}" if status and status >= 400 else "")
        if "think" in error:
            hint = "Модель не поддерживает выбранный режим размышления. Проверьте его в текстовом тесте."
        elif any(x in error for x in ("template", "alternate", "system role", "system message", "message role")):
            hint = "Шаблон чата не принял формат сообщений. Проверьте сборку модели в «Тестирование ИИ → Текст»."
        elif "context" in error or "too many tokens" in error:
            hint = "Превышен допустимый контекст. Сократите сообщение или проверьте длину контекста в профиле."
        elif "not found" in error or "no such file" in error:
            hint = "Не найдены модель или её файлы. Обновите список Ollama и проверьте папку Models/LLM."
        elif "architecture" in error or "gguf" in error or "model format" in error:
            hint = "Проверьте совместимость сборки модели с установленной версией Ollama."
        elif "runner" in error or "loading model" in error or "load model" in error:
            hint = "Сбой запуска или работы модели. Проверьте её коротким запросом в «Тестирование ИИ → Текст»."
        else:
            hint = "Запрос отклонён. Проверьте модель и параметры в «Тестирование ИИ → Текст»."
        raise EngineError(f"{label}. {hint}")
    return data


def client():
    url = urlsplit(ENDPOINTS["ollama"])
    if url.scheme != "http" or url.hostname != "127.0.0.1":
        raise EngineError("Допустим только локальный сервер Ollama.")
    return httpx.AsyncClient(base_url=f"http://127.0.0.1:{url.port}", trust_env=False,
                             follow_redirects=False, timeout=httpx.Timeout(120, connect=3))


async def call(api, path, body=None):
    async with api.stream("POST" if body else "GET", path, json=body) as response:
        buf = bytearray()
        async for part in response.aiter_bytes():
            buf.extend(part)
            if len(buf) > MAX_RESPONSE:
                raise ValueError
        data = parse(buf, path=path, status=response.status_code)
        response.raise_for_status()
        return data


async def loaded(api):
    rows = (await call(api, "/api/ps")).get("models")
    if not isinstance(rows, list) or not all(isinstance(x, dict) and x.get("digest") for x in rows):
        raise ValueError
    return rows


async def chat(api, body, job, start):
    metrics = job["metrics"]
    size = 0
    async with api.stream("POST", "/api/chat", json=body) as response:
        buf = bytearray()
        async for part in response.aiter_bytes():
            size += len(part)
            if size > MAX_RESPONSE:
                raise ValueError
            buf.extend(part)
            while b"\n" in buf:
                line, _, buf = buf.partition(b"\n")
                if not line.strip():
                    continue
                data = parse(line, path="/api/chat", status=response.status_code)
                response.raise_for_status()
                if chunk(data, job, metrics, start, body["options"]["num_predict"]):
                    return
        if buf.strip():
            data = parse(buf, path="/api/chat", status=response.status_code)
            response.raise_for_status()
            if chunk(data, job, metrics, start, body["options"]["num_predict"]):
                return
    raise EngineError("Поток ответа прерван. Проверьте состояние Ollama.")


def chunk(data, job, metrics, start, limit=None):
    if data.get("remote_host") or data.get("remote_model"):
        raise EngineError("Облачная модель недоступна в локальном тесте.")
    part = data.get("message", {}).get("content", "")
    if not isinstance(part, str) or len(job["text"]) + len(part) > 32768:
        raise ValueError
    if part:
        metrics.setdefault("ttft_ms", round((time.monotonic() - start) * 1000))
        job["text"] += part
    if data.get("done") is not True:
        return False
    tokens, duration = number(data, "eval_count"), number(data, "eval_duration")
    metrics.update(prompt_tokens=number(data, "prompt_eval_count"), tokens=tokens,
                   tokens_s=round(tokens * 1e9 / duration, 2) if duration and tokens is not None else None,
                   limited=data.get("done_reason") == "length" or (
                       not data.get("done_reason") and limit is not None and tokens is not None and tokens >= limit))
    metrics["stop_reason"] = ("limit" if metrics["limited"] else
                              "stop" if data.get("done_reason") == "stop" else "unknown")
    if not job["text"].strip():
        if metrics["limited"]:
            raise EmptyAnswer(f"Лимит ответа исчерпан ({limit} токенов). Видимого текста нет. Увеличьте лимит ответа.")
        if metrics["stop_reason"] == "stop":
            raise EmptyAnswer("Модель завершила ответ без видимого текста. Повторите запрос или выберите другую модель.")
        raise EmptyAnswer("Ollama не вернула видимого текста и не указала известную причину остановки.")
    return True


def join_answer(prefix, extra):
    """Drop exact overlap without removing a short, coincidental word fragment."""
    if not extra.strip() or extra.strip() == prefix.strip() or (len(extra.strip()) >= 12 and extra.strip() in prefix):
        return prefix
    for n in range(min(len(prefix), len(extra), 2048), 11, -1):
        if prefix.endswith(extra[:n]):
            return prefix + extra[n:]
    if prefix.endswith((".", "!", "?", "…")) and not extra[0].isspace():
        return prefix + "\n" + extra
    if not prefix[-1].isspace() and extra[0].isalnum():
        return prefix + " " + extra
    return prefix + extra


async def complete(api, request, keep, job, start, before_retry, cancel, gpu_layers=None):
    """All retries stay in the same queue slot and under the existing memory watchdog."""
    metrics = job["metrics"]
    payload = request.payload(keep or (120 if request.auto_continue else 0))
    if gpu_layers is not None:
        payload["options"]["num_gpu"] = gpu_layers
    await chat(api, payload, job, start)
    if not request.auto_continue:
        return
    structured = "format" in payload
    for attempt in (1, 2):
        capped = False
        if structured and not metrics.get("limited"):
            try:
                obj = json.loads(job["text"])
                capped = isinstance(obj, dict) and isinstance(obj.get("reply"), str) and len(obj["reply"]) >= 2400
            except (ValueError, RecursionError):
                return
        if cancel.is_set() or not (metrics.get("limited") or capped):
            return
        if structured:
            # Partial JSON cannot be concatenated with another schema-constrained response.
            retry = ("Return a new COMPLETE, shorter JSON object. Preserve the requested facts. "
                     "Use at most " + ("two brief sentences" if attempt == 1 else "one short sentence") +
                     " in the reply if present. No explanations outside the JSON.")
            messages = [dict(m) for m in payload["messages"]]
            messages[0]["content"] += " " + retry
        else:
            messages = [*payload["messages"], {"role": "assistant", "content": job["text"]},
                        {"role": "user", "content": "Продолжи с места остановки. Не повторяй написанное."}]
            if (len(job["text"]) >= 32768 or len(messages) > 102
                    or sum(len(m["content"]) for m in messages if m["role"] != "system") > 65536):
                metrics["stop_reason"] = "capacity"
                return
        await before_retry()
        if cancel.is_set():
            return
        metrics["continuations"] = attempt
        part = {"text": "", "metrics": {}}
        try:
            await chat(api, {**payload, "messages": messages}, part, start)
        except EmptyAnswer as exc:
            raise EmptyAnswer(f"Пустое продолжение · {exc}") from exc
        if cancel.is_set():
            return
        extra = part["metrics"]
        old_tokens, new_tokens = metrics.get("tokens"), extra.get("tokens")
        if old_tokens is not None and new_tokens is not None:
            extra["tokens"] = old_tokens + new_tokens
            a, b = metrics.get("tokens_s"), extra.get("tokens_s")
            if a and b:
                extra["tokens_s"] = round(extra["tokens"] / (old_tokens / a + new_tokens / b), 2)
        extra.pop("ttft_ms", None)
        merged = part["text"] if structured else join_answer(job["text"], part["text"])
        if not structured and (len(merged) > 32768 or merged == job["text"]):
            extra.update(limited=True, stop_reason="repeat" if merged == job["text"] else "capacity")
            metrics.update(extra)
            return
        metrics.update(extra)
        job["text"] = merged
