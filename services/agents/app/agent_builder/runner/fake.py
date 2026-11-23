"""Scripted model for tests and offline runs. Never calls anything."""
from __future__ import annotations

import asyncio
import json
from typing import Any, Callable, Optional, Union

from app.agent_builder.runner.model import ModelError, ModelRequest, ModelResponse, ToolCall, Usage


def tool_turn(*calls: tuple, content: Optional[str] = None, tokens: tuple[int, int] = (100, 20), delay_s: float = 0.0) -> dict[str, Any]:
    """Script entry: an assistant turn that calls tools. ``calls`` are ``(name, arguments_dict_or_str)``."""
    return {"content": content, "tool_calls": [{"name": n, "arguments": a} for n, a in calls], "tokens": tokens, "delay_s": delay_s}


def text_turn(content: str, *, tokens: tuple[int, int] = (100, 20)) -> dict[str, Any]:
    return {"content": content, "tool_calls": [], "tokens": tokens}


def error_turn(message: str = "scripted failure", *, retryable: bool = False) -> dict[str, Any]:
    return {"error": message, "retryable": retryable}


class FakeModelClient:
    """Plays a fixed script, one entry per ``complete`` call, and records every request.

    An entry is a dict (see ``tool_turn`` / ``text_turn`` / ``error_turn``) or a callable
    ``(request) -> dict``. Running out of script raises so a test never loops silently.
    """

    def __init__(self, script: list[Union[dict[str, Any], Callable[[ModelRequest], dict[str, Any]]]], model: str = "fake-model"):
        self._script = list(script)
        self.model = model
        self.requests: list[ModelRequest] = []
        self._n = 0

    @property
    def calls(self) -> int:
        return len(self.requests)

    async def complete(self, request: ModelRequest) -> ModelResponse:
        # snapshot: the runner mutates its message list between calls
        self.requests.append(ModelRequest(
            messages=json.loads(json.dumps(request.messages)), tools=request.tools, tool_choice=request.tool_choice,
            temperature=request.temperature, seed=request.seed, max_tokens=request.max_tokens, timeout_s=request.timeout_s,
            cache_key=request.cache_key,
        ))
        if not self._script:
            raise AssertionError("FakeModelClient: script exhausted (the runner made more model calls than scripted)")
        entry = self._script.pop(0)
        if callable(entry):
            entry = entry(request)
        if entry.get("delay_s"):
            await asyncio.sleep(entry["delay_s"])
        if "error" in entry:
            raise ModelError(entry["error"], retryable=bool(entry.get("retryable")))
        self._n += 1
        pin, pout, *rest = entry.get("tokens", (100, 20))  # an optional third number = cached input tokens
        calls = []
        for i, c in enumerate(entry.get("tool_calls", [])):
            args = c["arguments"]
            calls.append(ToolCall(id=f"call_{self._n}_{i}", name=c["name"], arguments=args if isinstance(args, str) else json.dumps(args)))
        dropped = []
        if request.temperature is not None and entry.get("drop_temperature"):
            dropped.append("temperature")
        return ModelResponse(
            content=entry.get("content"), tool_calls=calls, usage=Usage(pin, pout, rest[0] if rest else 0), model=self.model,
            finish_reason="tool_calls" if calls else "stop", dropped_params=dropped, latency_ms=1,
        )


def script_from_json(data: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Normalise a JSON script file: ``[{"tool_calls": [{"name":..,"arguments":{..}}], "content":..}, ...]``."""
    return data
