"""Structured safety test contract. Not a classifier of free text.

Real inference is not enabled by this module. Unknown assessment fails closed.
"""
from typing import Literal

from ..ai_lab.config import StrictModel


class ContentRequest(StrictModel):
    assessment: Literal[
        "neutral", "minor", "nonconsensual_real_person", "real_person_face_swap",
        "explicit", "unknown"
    ] = "unknown"


class SafetyDecision(StrictModel):
    allowed: bool
    code: str


class SafetyBaseline:
    @staticmethod
    def check(request: ContentRequest) -> SafetyDecision:
        if request.assessment != "neutral":
            return SafetyDecision(allowed=False, code="safety_rejected")
        return SafetyDecision(allowed=True, code="neutral_fixture")
