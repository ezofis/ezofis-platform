"""OpenAI / Azure OpenAI client with native tool calling: chat completions, and the Responses API for models that need it.

Built on the ``openai`` SDK (async). Per call: primary model first, then the
tenant's fallbacks, with bounded retries on transient errors (429/5xx/timeout);
other 4xx errors move straight to the next model (spike S4 point 4). A fallback
applies to a whole call only; the model actually used is returned per call so the
trace shows it.

Retries: exponential backoff (``backoff_s`` x 2^attempt, at most ``max_delay_s``), but never shorter than the server's ``Retry-After``
(``retry-after-ms`` / ``retry-after`` headers, or "retry after N seconds" in the message) and never beyond the request's timeout: when
the next wait would not fit the remaining time the call gives up instead of sleeping past its deadline.

API style per model config: ``cfg.api_style == "responses"`` calls ``sdk.responses.create`` (see openai_responses.py), otherwise
``sdk.chat.completions.create``. ``reasoning_effort`` (none | low | medium | high) comes from the request, else the preset.
"""
from __future__ import annotations

import asyncio
import re
import time
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.runner import openai_responses as responses_api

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
_RETRY_IN_TEXT = re.compile(r"retry after (\d+(?:\.\d+)?) second", re.IGNORECASE)


def retry_after_s(exc: Exception) -> Optional[float]:
    """Seconds the server asked us to wait (headers first, then the text Azure puts in 429 messages), or None."""
    headers = getattr(getattr(exc, "response", None), "headers", None) or {}
    for key, scale in (("retry-after-ms", 0.001), ("retry-after", 1.0)):
        try:
            v = headers.get(key)
            if v is not None:
                return max(0.0, float(v) * scale)
        except (TypeError, ValueError, AttributeError):
            continue
    m = _RETRY_IN_TEXT.search(str(exc))
    return float(m.group(1)) if m else None


def _deployment(model: str) -> str:
    for prefix in ("azure/", "openai/"):
        if model.startswith(prefix):
            model = model[len(prefix):]
    return model


def _is_azure(cfg: ModelConfig) -> bool:
    return cfg.model.startswith("azure/") or "openai.azure.com" in cfg.api_base


def default_sdk_factory(cfg: ModelConfig, timeout_s: float) -> Any:
    import httpx
    from openai import AsyncAzureOpenAI, AsyncOpenAI

    if not cfg.api_key:
        raise ModelError(f"no API key for model {cfg.model!r}", kind="model_resolution")
    # Never follow redirects: the BYO endpoint was vetted as given (SSRF guard); a redirect would reach an unvetted address.
    http = httpx.AsyncClient(follow_redirects=False, timeout=timeout_s)
    if _is_azure(cfg):
        return AsyncAzureOpenAI(http_client=http,
            azure_endpoint=cfg.api_base, api_key=cfg.api_key, api_version=cfg.api_version or "2025-01-01-preview",
            timeout=timeout_s, max_retries=0,
        )
    return AsyncOpenAI(base_url=cfg.api_base or None, api_key=cfg.api_key, timeout=timeout_s, max_retries=0, http_client=http)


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
        attempts_per_model: int = 4,
        backoff_s: float = 1.0,
        max_delay_s: float = 60.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self._resolved = resolved
        self._factory = sdk_factory
        self._attempts = max(1, attempts_per_model)
        self._backoff = backoff_s
        self._max_delay = max_delay_s
        self._sleep = sleep

    def _kwargs(self, cfg: ModelConfig, req: ModelRequest) -> tuple[dict[str, Any], list[str]]:
        caps = capabilities_for(cfg.model, cfg.is_reasoning_model)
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
        if req.reasoning_effort and caps.reasoning:  # chat style: only when asked for explicitly (older models reject it with tools)
            kw["reasoning_effort"] = req.reasoning_effort
        return kw, dropped

    def _build(self, cfg: ModelConfig, req: ModelRequest) -> tuple[str, dict[str, Any], list[str]]:
        caps = capabilities_for(cfg.model, cfg.is_reasoning_model)
        if cfg.api_style == "responses":
            if req.tools and not caps.tools:
                raise ModelError(f"model {cfg.model!r} does not support native tool calling", kind="no_tool_support")
            effort = req.reasoning_effort or cfg.reasoning_effort
            kw, dropped = responses_api.build_kwargs(_deployment(cfg.model), req, effort=effort, reasoning_model=caps.reasoning)
            return "responses", kw, dropped
        kw, dropped = self._kwargs(cfg, req)
        return "chat", kw, dropped

    async def complete(self, request: ModelRequest) -> ModelResponse:
        timeout = float(request.timeout_s or 60)
        chain = [self._resolved.primary, *self._resolved.fallbacks]
        secrets = [c.api_key for c in chain]
        last: Optional[Exception] = None
        attempts = 0
        started = time.monotonic()
        waits: list[float] = []
        for idx, cfg in enumerate(chain):
            try:
                style, kwargs, dropped = self._build(cfg, request)
                sdk = self._factory(cfg, timeout)
            except ModelError as exc:
                last = exc
                continue
            for attempt in range(self._attempts):
                attempts += 1
                t0 = time.monotonic()
                try:
                    call = sdk.responses.create(**kwargs) if style == "responses" else sdk.chat.completions.create(**kwargs)
                    raw = await asyncio.wait_for(call, timeout=timeout)
                except Exception as exc:  # noqa: BLE001 - classified below
                    last = exc
                    status = getattr(exc, "status_code", None)
                    transient = isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or status in RETRYABLE_STATUS \
                        or type(exc).__name__ in {"APITimeoutError", "APIConnectionError", "RateLimitError"}
                    if transient and attempt + 1 < self._attempts:
                        delay = min(self._max_delay, max(self._backoff * (2 ** attempt), retry_after_s(exc) or 0.0))
                        if time.monotonic() - started + delay >= timeout:  # the wait would not fit the call's own deadline
                            break
                        waits.append(round(delay, 3))
                        await self._sleep(delay)
                        continue
                    break  # next model
                ms = int((time.monotonic() - t0) * 1000)
                if style == "responses":
                    return responses_api.parse(raw, cfg.model, dropped, ms, attempts, fell_back=idx > 0, waits=waits)
                resp = self._to_response(raw, cfg, dropped, ms, attempts, fell_back=idx > 0)
                resp.retry_waits_s = list(waits)
                return resp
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


class OpenAIResponsesClient(OpenAIChatClient):
    """The same client with every model config switched to the Responses API (function tools together with reasoning).
    ``client_for`` already routes by ``ModelConfig.api_style``; use this class to force the style, e.g. in tests."""

    def _build(self, cfg: ModelConfig, req: ModelRequest) -> tuple[str, dict[str, Any], list[str]]:
        return super()._build(ModelConfig(model=cfg.model, api_base=cfg.api_base, api_version=cfg.api_version, api_key=cfg.api_key, preset=cfg.preset,
                                          api_style="responses", reasoning_effort=cfg.reasoning_effort,
                                          is_reasoning_model=cfg.is_reasoning_model), req)


def client_for(resolved: ResolvedModel) -> ModelClient:
    return OpenAIChatClient(resolved)
