"""One isolated question per model. The series owns the lab queue until release."""
import secrets
import time

from pydantic import Field, StrictBool, model_validator

from ..engine_catalog import local_ollama_name
from .config import StrictModel
from .ollama import Options, TextRequest, Turn
from .performance import METRICS


class Comparison(StrictModel):
    models: list[str] = Field(min_length=2, max_length=4)
    question: str = Field(min_length=1, max_length=8192, repr=False)
    system: str = Field(default="", max_length=4096, repr=False)
    blind: StrictBool = True
    options: Options = Field(default_factory=lambda: Options(seed=42))

    @model_validator(mode="after")
    def valid(self):
        names = {name.casefold().removesuffix(":latest") for name in self.models}
        if (len(names) != len(self.models) or not self.question.strip()
                or any(not local_ollama_name({"name": name}) for name in self.models)
                or self.options.num_predict >= self.options.num_ctx):
            raise ValueError("Invalid comparison")
        return self

    async def run(self, resources, job, cancel):
        order = self.models.copy()
        if self.blind:
            secrets.SystemRandom().shuffle(order)
        job.update(started=time.monotonic(), status="running", phase="comparison",
                   answers=[], count=len(order), blind=self.blind)
        for index, name in enumerate(order, 1):
            if cancel.is_set():
                break
            job["index"] = index
            step = dict(kind="text", id=job["id"], text="", created=time.monotonic(),
                        comparison=True, phase="queued", metrics={})
            body = TextRequest(model=name, system=self.system, options=self.options,
                               messages=[Turn(role="user", content=self.question)])
            await resources.execute(step, body, cancel)
            if cancel.is_set():
                break
            metrics = {k: v for k, v in step["metrics"].items() if k in METRICS or k == "limited"}
            metrics["total_ms"] = round((time.monotonic() - step["created"]) * 1000)
            job["answers"].append(dict(name=body.model, text=step["text"], metrics=metrics))
