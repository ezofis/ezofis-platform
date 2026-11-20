"""Responses API helpers (pure functions, no network): chat-format messages -> Responses ``input``, tools, ``tool_choice``, and the
raw response -> ``ModelResponse``.

Why: some models (``gpt-6-luna``) reject function tools together with reasoning on chat completions; the Responses API accepts them.
The runner keeps ONE conversation format (chat messages); this module translates it per call.

Reasoning continuity: the request is stateless (``store=False``) and asks for ``reasoning.encrypted_content``. The reasoning items and
function calls the model returned are kept on the assistant message as ``_provider_items`` and sent back verbatim on the next call, so
the model keeps its chain of thought across tool rounds. Without them (older traces, other models) the function calls are rebuilt
from the chat tool_calls and the model starts each round without its earlier reasoning.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from app.agent_builder.runner.model import ModelRequest, ModelResponse, ToolCall, Usage

EFFORTS = ("none", "low", "medium", "high")


def to_input(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for m in messages:
        role = m.get("role")
        if role in ("system", "user"):
            items.append({"role": role, "content": m.get("content") or ""})
        elif role == "assistant":
            if m.get("_provider_items"):
                items.extend(json.loads(json.dumps(m["_provider_items"])))  # verbatim (reasoning + function_call (+ message) items)
                continue
            if m.get("content"):
                items.append({"role": "assistant", "content": m["content"]})
            for c in m.get("tool_calls") or []:
                fn = c.get("function") or {}
                items.append({"type": "function_call", "call_id": c["id"], "name": fn.get("name"), "arguments": fn.get("arguments") or "{}"})
        elif role == "tool":
            items.append({"type": "function_call_output", "call_id": m["tool_call_id"], "output": m.get("content") or ""})
    return items


def to_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Chat function tools ``{"type":"function","function":{...}}`` -> Responses ``{"type":"function","name",...}``."""
    out = []
    for t in tools:
        f = t.get("function") or {}
        out.append({"type": "function", "name": f["name"], "description": f.get("description", ""), "parameters": f.get("parameters") or {"type": "object", "properties": {}}})
    return out


def to_tool_choice(req: ModelRequest) -> Any:
    ch = req.tool_choice
    if ch.mode == "tool" and ch.name:
        return {"type": "function", "name": ch.name}
    return "required" if ch.mode == "required" else "auto"


def build_kwargs(deployment: str, req: ModelRequest, *, effort: Optional[str], reasoning_model: bool) -> tuple[dict[str, Any], list[str]]:
    dropped: list[str] = []
    kw: dict[str, Any] = {"model": deployment, "input": to_input(req.messages), "store": False}
    if req.tools:
        kw["tools"] = to_tools(req.tools)
        kw["tool_choice"] = to_tool_choice(req)
    if reasoning_model:
        kw["include"] = ["reasoning.encrypted_content"]
        if effort:
            kw["reasoning"] = {"effort": effort}
        if req.temperature is not None:
            dropped.append("temperature (not accepted by this model family)")
    elif req.temperature is not None:
        kw["temperature"] = req.temperature
    if req.seed is not None:
        dropped.append("seed (not supported by the Responses API)")
    if req.max_tokens is not None:
        kw["max_output_tokens"] = req.max_tokens
    if req.cache_key:
        kw["prompt_cache_key"] = req.cache_key
    return kw, dropped


def parse(raw: Any, model: str, dropped: list[str], ms: int, attempts: int, *, fell_back: bool, waits: list[float]) -> ModelResponse:
    texts: list[str] = []
    calls: list[ToolCall] = []
    items: list[dict[str, Any]] = []
    for it in getattr(raw, "output", None) or []:
        d = it.model_dump(exclude_none=True) if hasattr(it, "model_dump") else dict(it)
        t = d.get("type")
        if t == "message":
            texts.extend(c.get("text", "") for c in d.get("content") or [] if c.get("type") in ("output_text", "text"))
            items.append(d)
        elif t == "function_call":
            calls.append(ToolCall(id=d["call_id"], name=d["name"], arguments=d.get("arguments") or "{}"))
            items.append(d)
        elif t == "reasoning":
            items.append(d)
    u = getattr(raw, "usage", None)
    details = getattr(u, "output_tokens_details", None)
    cached = int(getattr(getattr(u, "input_tokens_details", None), "cached_tokens", 0) or 0)
    status = getattr(raw, "status", None)
    incomplete = getattr(getattr(raw, "incomplete_details", None), "reason", None)
    finish = "tool_calls" if calls else ("length" if incomplete == "max_output_tokens" else "stop")
    return ModelResponse(
        content="".join(texts) or None, tool_calls=calls,
        usage=Usage(int(getattr(u, "input_tokens", 0) or 0), int(getattr(u, "output_tokens", 0) or 0), cached),
        model=model, finish_reason=finish if status in (None, "completed", "incomplete") else str(status), dropped_params=dropped, latency_ms=ms,
        attempts=attempts, fell_back=fell_back, reasoning_tokens=int(getattr(details, "reasoning_tokens", 0) or 0),
        provider_items=items if any(i.get("type") == "reasoning" for i in items) else None, retry_waits_s=list(waits),
    )
