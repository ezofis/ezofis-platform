"""OpenAI / Azure OpenAI client with native tool calling: chat completions, and the Responses API for models that need it.

Built on the ``openai`` SDK (async). Per call: primary model first, then the
tenant's fallbacks, with bounded retries on transient errors (429/5xx/timeout);
other 4xx errors move straight to the next model (spike S4 point 4). A fallback
applies to a whole call only; the model actually used is returned per call so the
trace shows it.

Retries: exponential backoff (``backoff_s`` x 2^attempt, at most ``max_delay_s``), but never shorter than the server's ``Retry-After``
(``retry-after-ms`` / ``retry-after`` headers, or "retry after N seconds" in the message) and never beyond the request's timeout: when
the next wait would not fit the remaining time the call gives up instead of sleeping past its deadline. A 429 (rate limit) starts from
``rate_limit_backoff_s`` (10 s, then 20 s, 40 s...) instead: an Azure tokens-per-minute limit resets per minute, so a few one-second
retries all hit the same full minute and the run failed (evaluations lost cases this way).

API style per model config: ``cfg.api_style == "responses"`` calls ``sdk.responses.create`` (see openai_responses.py), otherwise
``sdk.chat.completions.create``. ``reasoning_effort`` (none | low | medium | high) comes from the request, else the preset.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import replace
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.runner import openai_responses as responses_api
from app.agent_builder.runner import openrouter

from app.agent_builder.runner.model import (
    ModelClient,
    ModelConfig,
    ModelError,
    ModelRequest,
    ModelResponse,
    ResolvedModel,
    request_stats,
    ToolCall,
    Usage,
    capabilities_for,
    redact,
)

logger = logging.getLogger("orchestrator.agent_builder")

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


def rejects_cache_key(exc: Exception) -> bool:
    """The provider (a 400/422 answer) or an older SDK (a ``TypeError`` for an unexpected keyword) does not accept ``prompt_cache_key``."""
    if isinstance(exc, TypeError):
        return "prompt_cache_key" in str(exc)
    if getattr(exc, "status_code", None) not in (400, 422):
        return False
    return "prompt_cache_key" in f"{getattr(exc, 'param', '')} {exc}".lower()


def is_deployment_missing(exc: Exception) -> bool:
    """Azure answers 404 ``DeploymentNotFound`` when the model's deployment does not exist on the resource: a configuration error that no retry fixes."""
    if getattr(exc, "status_code", None) != 404:
        return False
    text = f"{getattr(exc, 'code', '')} {exc}".lower()
    return "deploymentnotfound" in text or "deployment for this resource does not exist" in text


def _describe(exc: Exception) -> str:
    """Short, secret-free label of a failure: the exception type, the HTTP status and, for a missing deployment, its Azure code."""
    status = getattr(exc, "status_code", None)
    label = type(exc).__name__ + (f"({status})" if status else "")
    return label + " DeploymentNotFound" if is_deployment_missing(exc) else label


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
            azure_endpoint=cfg.api_base, **({"azure_ad_token": cfg.api_key} if cfg.key_is_token else {"api_key": cfg.api_key}), api_version=cfg.api_version or "2025-01-01-preview",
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
        rate_limit_backoff_s: float = 10.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self._resolved = resolved
        self._factory = sdk_factory
        self._attempts = max(1, attempts_per_model)
        self._backoff = backoff_s
        self._max_delay = max_delay_s
        self._rate_limit_backoff = rate_limit_backoff_s
        self._sleep = sleep
        self._no_cache_key: set[str] = set()  # models whose provider rejected prompt_cache_key: it is not sent to them again
        self._logged_fallbacks: set[tuple[str, ...]] = set()  # one log line per kind of fallback, not one per round

    def _kwargs(self, cfg: ModelConfig, req: ModelRequest) -> tuple[dict[str, Any], list[str]]:
        caps = capabilities_for(cfg.model, cfg.is_reasoning_model)
        dropped: list[str] = []
        kw: dict[str, Any] = {"model": _deployment(cfg.model), "messages": openrouter.chat_messages(req.messages, cfg)}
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
        if req.reasoning_effort and caps.reasoning and not openrouter.is_openrouter(cfg):  # chat style: only when asked for explicitly (older models reject it with tools)
            kw["reasoning_effort"] = req.reasoning_effort
        if req.cache_key:
            kw["prompt_cache_key"] = req.cache_key
        # Settings a model needs on every call (Qwen 3.5: thinking off, else answers run long and time out), as LLMAdapter sends.
        from app.llm.private_models import default_extra_body

        extra = {**(default_extra_body(cfg.model) or {}), **openrouter.reasoning_body(cfg, req)}
        if extra:
            kw["extra_body"] = extra
        return kw, dropped

    def _build(self, cfg: ModelConfig, req: ModelRequest) -> tuple[str, dict[str, Any], list[str]]:
        if req.cache_key and cfg.model in self._no_cache_key:
            req = replace(req, cache_key=None)
        caps = capabilities_for(cfg.model, cfg.is_reasoning_model)
        if cfg.api_style == "responses":
            if req.tools and not caps.tools:
                raise ModelError(f"model {cfg.model!r} does not support native tool calling", kind="no_tool_support")
            effort = req.reasoning_effort or cfg.reasoning_effort
            kw, dropped = responses_api.build_kwargs(_deployment(cfg.model), req, effort=effort, reasoning_model=caps.reasoning)
            return "responses", kw, dropped
        kw, dropped = self._kwargs(cfg, req)
        return "chat", kw, dropped

    async def _call(self, sdk: Any, style: str, kwargs: dict[str, Any], cfg: ModelConfig, dropped: list[str], timeout: float) -> Any:
        """One provider call. When the provider or SDK rejects ``prompt_cache_key`` the same request is sent again at once without it (and
        later rounds to this model leave it out): a caching hint must never make a run fail."""
        def start() -> Any:
            return sdk.responses.create(**kwargs) if style == "responses" else sdk.chat.completions.create(**kwargs)

        try:
            return await asyncio.wait_for(start(), timeout=timeout)
        except Exception as exc:  # noqa: BLE001
            if "prompt_cache_key" not in kwargs or not rejects_cache_key(exc):
                raise
            kwargs.pop("prompt_cache_key", None)
            self._no_cache_key.add(cfg.model)
            dropped.append("prompt_cache_key (not accepted by this provider)")
            return await asyncio.wait_for(start(), timeout=timeout)

    async def complete(self, request: ModelRequest) -> ModelResponse:
        timeout = float(request.timeout_s or 60)
        chain = [self._resolved.primary, *self._resolved.fallbacks]
        secrets = [c.api_key for c in chain]
        last: Optional[Exception] = None
        attempts = 0
        started = time.monotonic()
        waits: list[float] = []
        tried: list[dict[str, Any]] = []  # one entry per model tried: which model failed, how, after how many attempts
        for idx, cfg in enumerate(chain):
            try:
                style, kwargs, dropped = self._build(cfg, request)
                sdk = self._factory(cfg, timeout)
            except ModelError as exc:
                last = exc
                tried.append({"model": _deployment(cfg.model), "error": f"{exc.kind}", "attempts": 0})
                continue
            model_attempts = 0
            entry: dict[str, Any] = {"model": _deployment(cfg.model), "error": "", "attempts": 0}
            tried.append(entry)
            for attempt in range(self._attempts):
                attempts += 1
                model_attempts += 1
                entry["attempts"] = model_attempts
                t0 = time.monotonic()
                try:
                    raw = await self._call(sdk, style, kwargs, cfg, dropped, timeout)
                except Exception as exc:  # noqa: BLE001 - classified below
                    last = exc
                    entry["error"] = _describe(exc)
                    if getattr(exc, "status_code", None) == 429:
                        # Numbers only: the size of the request that was refused, to tell "too big for the limit" from "busy deployment".
                        logger.warning("agent_builder_model_rate_limited", extra={"model": entry["model"], "attempt": attempt + 1, **request_stats(request)})
                    if is_deployment_missing(exc):
                        logger.error("agent_builder_model_deployment_missing", extra={"model": entry["model"], "fallback": idx > 0})
                    status = getattr(exc, "status_code", None)
                    transient = isinstance(exc, (asyncio.TimeoutError, TimeoutError)) or status in RETRYABLE_STATUS \
                        or type(exc).__name__ in {"APITimeoutError", "APIConnectionError", "RateLimitError"}
                    if transient and attempt + 1 < self._attempts:
                        rate_limited = status == 429 or type(exc).__name__ == "RateLimitError"
                        base = self._rate_limit_backoff if rate_limited else self._backoff
                        delay = min(self._max_delay, max(base * (2 ** attempt), retry_after_s(exc) or 0.0))
                        if time.monotonic() - started + delay >= timeout:  # the wait would not fit the call's own deadline
                            break
                        waits.append(round(delay, 3))
                        await self._sleep(delay)
                        continue
                    break  # next model
                ms = int((time.monotonic() - t0) * 1000)
                if style == "responses":
                    resp = responses_api.parse(raw, cfg.model, dropped, ms, attempts, fell_back=idx > 0, waits=waits)
                else:
                    resp = self._to_response(raw, cfg, dropped, ms, attempts, fell_back=idx > 0)
                    resp.retry_waits_s = list(waits)
                resp.reasoning_effort = _sent_effort(kwargs)
                resp.skipped = tried[:-1]  # the last entry is the model that answered
                self._log_fallback(entry["model"], resp.skipped)
                return resp
        trail = "; ".join(f"{t['model']}: {t['error'] or 'failed'}" + (f" x{t['attempts']}" if t["attempts"] > 1 else "") for t in tried)
        missing = any("DeploymentNotFound" in str(t["error"]) for t in tried)
        detail = redact(f"{type(last).__name__}: {last}" if last else "no model available", secrets)
        if missing:
            trail += " (a model's deployment does not exist on its resource: check the tenant's model and fallback settings)"
        retryable = isinstance(last, (asyncio.TimeoutError, TimeoutError))
        # The trail names every model tried (not just the last error), so a fallback's 404 cannot hide the primary's real failure.
        raise ModelError(f"model call failed after {attempts} attempt(s): {trail}. Last error: {detail}"[:500],
                         kind="model_deployment_missing" if missing else "model_error", retryable=retryable, tried=tried) from None

    def _log_fallback(self, used: str, skipped: list[dict[str, Any]]) -> None:
        """Another model answered: say which one failed and how (error type and status only, never the provider's text)."""
        key = (used, *(f"{t['model']}: {t['error']}" for t in skipped))
        if not skipped or key in self._logged_fallbacks:
            return
        self._logged_fallbacks.add(key)
        logger.warning("agent_builder_model_fell_back", extra={"model": skipped[0]["model"], "model_used": used, "skipped": skipped})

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
            usage=Usage(int(getattr(u, "prompt_tokens", 0) or 0), int(getattr(u, "completion_tokens", 0) or 0),
                        int(getattr(getattr(u, "prompt_tokens_details", None), "cached_tokens", 0) or 0)),
            model=cfg.model, finish_reason=getattr(choice, "finish_reason", None), dropped_params=dropped,
            latency_ms=ms, attempts=attempts, fell_back=fell_back,
            system_fingerprint=getattr(raw, "system_fingerprint", None),
            reasoning_tokens=int(getattr(getattr(u, "completion_tokens_details", None), "reasoning_tokens", 0) or 0),
            reasoning=openrouter.kept_reasoning(m, cfg),
        )


def _sent_effort(kwargs: dict[str, Any]) -> Optional[str]:
    """The reasoning effort in a request as it was sent (Responses API, OpenRouter or plain chat), else None."""
    body = kwargs.get("reasoning") or (kwargs.get("extra_body") or {}).get("reasoning") or {}
    return body.get("effort") or kwargs.get("reasoning_effort")


class OpenAIResponsesClient(OpenAIChatClient):
    """The same client with every model config switched to the Responses API (function tools together with reasoning).
    ``client_for`` already routes by ``ModelConfig.api_style``; use this class to force the style, e.g. in tests."""

    def _build(self, cfg: ModelConfig, req: ModelRequest) -> tuple[str, dict[str, Any], list[str]]:
        return super()._build(ModelConfig(model=cfg.model, api_base=cfg.api_base, api_version=cfg.api_version, api_key=cfg.api_key, preset=cfg.preset,
                                          api_style="responses", reasoning_effort=cfg.reasoning_effort,
                                          is_reasoning_model=cfg.is_reasoning_model, key_is_token=cfg.key_is_token), req)


def client_for(resolved: ResolvedModel) -> ModelClient:
    return OpenAIChatClient(resolved)
