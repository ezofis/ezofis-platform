"""Scripted model for offline evaluation runs (``run --fake-script``): answers per CASE, so concurrent runs stay deterministic.

Script file: ``{"<case_id>": [<turn>, ...]}`` where a turn is what ``FakeModelClient`` plays, e.g.
``{"tool_calls": [{"name": "submit_output", "arguments": {"output": {...}}}]}``. The case is found by its id appearing in the
prepared input text (the case's ``inputs.text`` / documents must contain it). Never calls a model.
"""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.runner.fake import FakeModelClient


class ScriptByCaseClient:
    def __init__(self, plans: dict[str, list[dict[str, Any]]], model: str = "fake-model"):
        self.plans = {k: list(v) for k, v in plans.items()}
        self.model = model

    async def complete(self, request):
        text = json.dumps(request.messages[1]["content"]) if len(request.messages) > 1 else ""
        key = next((k for k in sorted(self.plans, key=len, reverse=True) if k in text), None)
        if key is None or not self.plans[key]:
            raise AssertionError(f"no scripted turn left for this request (case {key!r})")
        return await FakeModelClient([self.plans[key].pop(0)], model=self.model).complete(request)
