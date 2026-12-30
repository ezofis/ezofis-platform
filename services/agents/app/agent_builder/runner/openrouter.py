"""OpenRouter on the chat API (pure functions, no network): the reasoning effort, and the model's reasoning kept between tool rounds.

Why: without an effort OpenRouter uses the model's own default ("high" for Qwen 4 and Inkling), and a model whose reasoning is not sent back
starts every round without it. The Responses API does both for the GPT-6 models (openai_responses.py).
Docs: https://openrouter.ai/docs/guides/best-practices/reasoning-tokens
"""
from __future__ import annotations

import json
from typing import Any, Optional
from urllib.parse import urlparse

from app.agent_builder.runner.model import ModelConfig, ModelRequest

# Used when neither the agent nor the catalog model sets one. An effort a model does not have is mapped to its nearest one by OpenRouter.
DEFAULT_EFFORT = "low"


def is_openrouter(cfg: ModelConfig) -> bool:
    host = (urlparse(cfg.api_base or "").hostname or "").lower()
    return host == "openrouter.ai" or host.endswith(".openrouter.ai")


def reasoning_body(cfg: ModelConfig, req: ModelRequest) -> dict[str, Any]:
    """The ``reasoning`` part of the request body: the agent's effort, else the catalog model's, else the default."""
    if not is_openrouter(cfg):
        return {}
    return {"reasoning": {"effort": req.reasoning_effort or cfg.reasoning_effort or DEFAULT_EFFORT}}


def kept_reasoning(message: Any, cfg: ModelConfig) -> Optional[dict[str, Any]]:
    """What to send back with this assistant turn: ``reasoning_details`` unchanged, else the plain ``reasoning`` text."""
    if not is_openrouter(cfg):
        return None
    for name in ("reasoning_details", "reasoning"):
        value = getattr(message, name, None)
        if value:
            return {"model": cfg.model, "fields": {name: json.loads(json.dumps(value, default=_plain))}}
    return None


def chat_messages(messages: list[dict[str, Any]], cfg: ModelConfig) -> list[dict[str, Any]]:
    """The conversation as sent on the chat API: our own ``_`` keys are left out (a provider may reject unknown keys), and reasoning goes
    back only to the model that wrote it."""
    out = []
    for m in messages:
        clean = {k: v for k, v in m.items() if not k.startswith("_")}
        kept = m.get("_reasoning")
        if kept and kept.get("model") == cfg.model and is_openrouter(cfg):
            clean.update(kept["fields"])
        out.append(clean)
    return out


def _plain(value: Any) -> Any:
    return value.model_dump(exclude_none=True) if hasattr(value, "model_dump") else str(value)
