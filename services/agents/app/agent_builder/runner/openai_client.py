"""OpenAI / Azure OpenAI chat-completions client with native tool calling.

Built on the ``openai`` SDK (async). Per call: primary model first, then the
tenant's fallbacks, with a few retries on transient errors (429/5xx/timeout);
other 4xx errors move straight to the next model (spike S4 point 4). A fallback
applies to a whole call only; the model actually used is returned per call so the
trace shows it.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.runner.model import (
    ModelClient,
    ModelConfig,
    ModelError,
    ModelRequest,
    ModelResponse,
    ResolvedModel,
    ToolCall,
    Usage,
    capabilities_for,
    redact,
)

RETRYABLE_STATUS = {408, 409, 425, 429, 500, 502, 503, 504}


def _deployment(model: str) -> str:
    for prefix in ("azure/", "openai/"):
        if model.startswith(prefix):
            model = model[len(prefix):]
    return model


def _is_azure(cfg: ModelConfig) -> bool:
    return cfg.model.startswith("azure/") or "openai.azure.com" in cfg.api_base


def default_sdk_factory(cfg: ModelConfig, timeout_s: float) -> Any:
    from openai import AsyncAzureOpenAI, AsyncOpenAI

    if not cfg.api_key:
        raise ModelError(f"no API key for model {cfg.model!r}", kind="model_resolution")
    if _is_azure(cfg):
        return AsyncAzureOpenAI(
            azure_endpoint=cfg.api_base, api_key=cfg.api_key, api_version=cfg.api_version or "2025-01-01-preview",
            timeout=timeout_s, max_retries=0,
        )
    return AsyncOpenAI(base_url=cfg.api_base or None, api_key=cfg.api_key, timeout=timeout_s, max_retries=0)


class OpenAIChatClient:
    """``ModelClient`` over the OpenAI chat-completions API.

    ``sdk_factory(config, timeout_s)`` returns an object with
    ``.chat.completions.create(**kwargs)`` (awaitable); tests inject a fake.
    """

    def __init__(
        self,
        resolved: ResolvedModel,
        *,
        sdk_factory: Callable[[ModelConfig, float], Any] = default_sdk_factory,
        attempts_per_model: int = 2,
        backoff_s: float = 0.5,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self._resolved = resolved
        self._factory = sdk_factory
        self._attempts = max(1, attempts_per_model)
        self._backoff = backoff_s
        self._sleep = sleep

    def _kwargs(self, cfg: ModelConfig, req: ModelRequest) -> tuple[dict[str, Any], list[str]]:
        caps = capabilities_for(cfg.model)
        dropped: list[str] = []
        kw: dict[str, Any] = {"model": _deployment(cfg.model), "messages": req.messages}
        if req.tools:
            if not caps.tools:
                raise ModelError(f"model {cfg.model!r} does not support native tool calling", kind="no_tool_support")
            kw["tools"] = req.tools
            ch = req.tool_choice
            if ch.mode == "tool" and ch.name:
                kw["tool_choice"] = {"type": "function", "function": {"name": ch.name}}
            else:
                kw["tool_choice"] = "required" if ch.mode == "required" else "auto"
        if req.temperature is not None:
            if caps.temperature:
                kw["temperature"] = req.temperature
            else:
                dropped.append("temperature (not accepted by this model family)")
        if req.seed is not None:
            if caps.seed:
                kw["seed"] = req.seed
            else:
                dropped.append("seed (not supported by this model)")
        if req.max_tokens is not None:
            kw["max_completion_tokens" if caps.reasoning else "max_tokens"] = req.max_tokens
        return kw, dropped

    async def complete(self, request: ModelRequest) -> ModelResponse:
        timeout = float(request.timeout_s or 60)
        chain = [self._resolved.primary, *self._resolved.fallbacks]
        secrets = [c.api_key for c in chain]
        last: Optional[Exception] = None
        attempts = 0
        for idx, cfg in enumerate(chain):
            try:
                kwargs, dropped = self._kwargs(cfg, request)
                sdk = self._factory(cfg, timeout)
            except ModelError as exc:
                last = exc
                continue
            for attempt in range(self._attempts):
                attempts += 1
                t0 = time.monotonic()
                try:
                    raw = await asyncio.wait_for(sdk.chat.completions.create(**kwargs), timeout=timeout)
                except Exception as exc:  # noqa: BLE001 - classified below
                    last = exc
                    status = getattr(exc, "status_code", None)
                    transient = isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or status in RETRYABLE_STATUS \
                        or type(exc).__name__ in {"APITimeoutError", "APIConnectionError", "RateLimitError"}
                    if transient and attempt + 1 < self._attempts:
                        await self._sleep(self._backoff * (2 ** attempt))
                        continue
                    break  # next model
                return self._to_response(raw, cfg, dropped, int((time.monotonic() - t0) * 1000), attempts, fell_back=idx > 0)
        msg = redact(f"{type(last).__name__}: {last}" if last else "no model available", secrets)
        retryable = isinstance(last, (asyncio.TimeoutError, TimeoutError))
        raise ModelError(f"model call failed after {attempts} attempt(s): {msg}"[:500], kind="model_error", retryable=retryable) from None

    @staticmethod
    def _to_response(raw: Any, cfg: ModelConfig, dropped: list[str], ms: int, attempts: int, *, fell_back: bool) -> ModelResponse:
        choice = raw.choices[0]
        m = choice.message
        calls = [
            ToolCall(id=c.id, name=c.function.name, arguments=c.function.arguments or "{}")
            for c in (getattr(m, "tool_calls", None) or [])
        ]
        u = getattr(raw, "usage", None)
        return ModelResponse(
            content=getattr(m, "content", None), tool_calls=calls,
            usage=Usage(int(getattr(u, "prompt_tokens", 0) or 0), int(getattr(u, "completion_tokens", 0) or 0)),
            model=cfg.model, finish_reason=getattr(choice, "finish_reason", None), dropped_params=dropped,
            latency_ms=ms, attempts=attempts, fell_back=fell_back,
            system_fingerprint=getattr(raw, "system_fingerprint", None),
        )


def client_for(resolved: ResolvedModel) -> ModelClient:
    return OpenAIChatClient(resolved)
