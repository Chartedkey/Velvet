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


class MemoryLimit(EngineError):
    pass


def number(data, key):
    value = data.get(key)
    return value if type(value) is int and 0 <= value < 2**60 else None


def parse(raw):
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
    if "error" in data:
        error = str(data["error"]).lower()
        if any(x in error for x in ("out of memory", "requires more", "allocate", "cuda malloc", "oom")):
            raise MemoryLimit("Не хватает памяти. Уменьшите контекст или освободите память.")
        if "think" in error:
            raise EngineError("Модель не поддерживает выбранный режим размышления. Выберите «Авто».")
        raise EngineError("Ollama отклонила запрос. Проверьте модель и параметры.")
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
        data = parse(buf)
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
                data = parse(line)
                response.raise_for_status()
                if chunk(data, job, metrics, start, body["options"]["num_predict"]):
                    return
        if buf.strip():
            data = parse(buf)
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
    if not job["text"].strip():
        raise EngineError("Нет видимого ответа. Увеличьте лимит ответа или отключите размышление.")
    tokens, duration = number(data, "eval_count"), number(data, "eval_duration")
    metrics.update(prompt_tokens=number(data, "prompt_eval_count"), tokens=tokens,
                   tokens_s=round(tokens * 1e9 / duration, 2) if duration and tokens is not None else None,
                   limited=data.get("done_reason") == "length" or (
                       not data.get("done_reason") and limit is not None and tokens is not None and tokens >= limit))
    return True
