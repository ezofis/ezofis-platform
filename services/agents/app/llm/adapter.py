"""Thin async wrapper around LiteLLM.

LiteLLM gives us one call shape across OpenAI/Anthropic/Google/local models —
which provider is used is entirely determined by `settings.llm_model` (and
the matching API key in the environment). No code here is provider-specific.

Provider failures (timeouts, rate limits, network/auth errors, ...) are
caught here and re-raised as LLMAdapterError — a safe, generic error the
caller can show to API clients without leaking the provider's raw exception
(which can include request/response fragments) or a stack trace.

Custom endpoints + runtime reconfiguration: `api_base`/`api_key`/
`api_version` (from Settings at startup, or via `configure()` afterward)
route calls at a specific base URL with a specific key instead of a
standard provider's default routing — e.g. a self-hosted OpenAI-compatible
server, or classic Azure OpenAI (`azure/<deployment>` + `api_version` +
resource `api_base`). `configure()` exists specifically for the Test
Console (GET/POST /console/llm-config, app/main.py): every
agent/ResponseComposer already holds a reference to the ONE shared
LLMAdapter instance built in main.py's lifespan, so mutating it here
takes effect for every subsequent call with no rewiring needed and no
app restart.
"""
import asyncio
import logging
import time
from typing import Optional

import litellm

from app.config import Settings, get_settings
from app.control import agent_request_log
from app.llm.model_presets import is_reasoning_model, preset_call_overrides
from app.llm.failover import AllModelsFailed, FailoverPolicy, failover_candidates, run_with_failover

logger = logging.getLogger("orchestrator.llm")


def _elapsed_ms(started: float) -> int:
    return int((time.perf_counter() - started) * 1000)


class LLMAdapterError(Exception):
    """Raised when the configured LLM provider call fails for any reason.
    Safe to surface to API callers as-is — never wraps provider internals."""


class LLMAdapter:
    def __init__(self, settings: Settings):
        self._model = settings.llm_model
        self._api_base = settings.llm_api_base or None
        self._api_key = settings.llm_api_key or None
        self._api_version: Optional[str] = None
        self._preset_id: Optional[str] = None

    def configure(
        self,
        *,
        model: Optional[str] = None,
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        api_version: Optional[str] = None,
        preset_id: Optional[str] = None,
    ) -> None:
        """Runtime reconfiguration — see module docstring. Each argument
        only changes something if explicitly passed a non-None value;
        pass an empty string to explicitly CLEAR api_base/api_key/
        api_version/preset_id (e.g. switching back to a standard provider
        that reads its key from the environment). Never logs `api_key`'s
        value — only whether one is now set (see `describe()`)."""
        if model is not None and model != "":
            self._model = model
        if api_base is not None:
            self._api_base = api_base or None
        if api_key is not None:
            self._api_key = api_key or None
        if api_version is not None:
            self._api_version = api_version or None
        if preset_id is not None:
            self._preset_id = preset_id or None
        logger.info(
            "llm_adapter_reconfigured",
            extra={
                "model": self._model,
                "api_base": self._api_base,
                "api_version": self._api_version,
                "preset_id": self._preset_id,
                "has_api_key": bool(self._api_key),
            },
        )

    def snapshot_overrides(self) -> dict:
        """Current config as a `chat_completion(**overrides)`-shaped dict,
        INCLUDING the real `api_key` — internal server-side use only, never
        return this from an HTTP endpoint (use `describe()` for that).

        For a caller that isn't selecting a specific tenant/explicit model,
        this lets it freeze "whatever the adapter's process-wide default
        currently is" at the start of a request and pass it explicitly into
        every `chat_completion()` call that request makes, so those calls
        are immune to another concurrent request changing the shared
        adapter's default in between (see `chat_completion`'s docstring)."""
        return {
            "model": self._model,
            "api_base": self._api_base,
            "api_key": self._api_key,
            "api_version": self._api_version,
        }

    def describe(self) -> dict:
        """Current config, safe to return over the wire — never the
        `api_key` value itself, only whether one is set (used by GET
        /console/llm-config so the Test Console can show current state
        without ever echoing a secret back)."""
        return {
            "model": self._model,
            "api_base": self._api_base,
            "api_version": self._api_version,
            "preset_id": self._preset_id,
            "has_api_key": bool(self._api_key),
        }

    async def chat_completion(
        self,
        messages: list[dict[str, str]],
        *,
        model: Optional[str] = None,
        api_base: Optional[str] = None,
        api_key: Optional[str] = None,
        api_version: Optional[str] = None,
        reasoning_effort: Optional[str] = None,
        max_completion_tokens: Optional[int] = None,
        tools: Optional[list] = None,
        check: Optional[dict] = None,
        api_style: Optional[str] = None,
    ) -> dict:
        """Call the configured LLM with a list of {role, content} messages.

        `api_style` is accepted and ignored: preset overrides
        (`resolve_preset_overrides`) carry it for the Agent Builder runner,
        which has its own client. This adapter always uses chat completions.
        Before it was accepted, every catalog preset (api_style "chat") made
        this call fail with a TypeError (OCR, Classification, Ramco OCR).

        `model`/`api_base`/`api_key`/`api_version` optionally override this
        adapter's configured defaults for THIS CALL ONLY — unlike
        `configure()`, they are never written to `self`. This is what lets
        per-tenant/per-request model selection (app/catalog/tenant_llm.py,
        app/ap_skills/*, app/agents/ocr_agent.py) work safely under
        concurrency: the one shared LLMAdapter instance's own state is never
        mutated mid-request, so two concurrent requests for two different
        tenants/presets can never see (or clobber) each other's model/key —
        each call resolves its own model/api_base/api_key/api_version
        independently from its own arguments, falling back to the adapter's
        process-wide default only when an override isn't passed. Pass ""
        (not None) for api_base/api_key/api_version to explicitly go
        keyless/base-less for this call even if the adapter default has one
        set (e.g. an Azure preset with no api_version).

        A `model` that is a Console/Catalog preset id (e.g. "ezofis-gpu-box")
        means that whole preset: its own model, api_base, api_key and
        api_version replace everything else for this call.

        `check` (optional) turns on Burgr's answer checks for this call: {"json_keys": [...], "min_chars": n,
        "min_confidence": 0..1, "validator": fn, "max_attempts": 3, "report": bool}. LLM_ANSWER_CHECK_MODE decides
        what a failed check does: "shadow" records it and changes nothing, "enforce" retries the same model once,
        then moves down Burgr's ranking, never more than max_attempts model calls. Without `check`, nothing is judged.

        Returns {"content": str, "usage": dict | None, "finish_reason": str | None}, plus "quality" when checked.
        Raises LLMAdapterError on any provider failure.
        """
        started = time.perf_counter()
        preset = preset_call_overrides(model)
        if preset:
            model = preset["model"]
            api_base = preset["api_base"]
            api_key = preset["api_key"]
            api_version = preset["api_version"]
        resolved_model = model if model is not None and model != "" else self._model
        resolved_api_base = api_base if api_base is not None else self._api_base
        resolved_api_key = api_key if api_key is not None else self._api_key
        resolved_api_version = api_version if api_version is not None else self._api_version

        from app.llm import burgr_route
        from app.llm.burgr_route import pick_candidate, request_candidates, suppress_routing

        routing = not suppress_routing.get()
        pool: list[dict] = []
        burgr_route.ranked_candidates.set([])
        if routing:
            current = {
                "model": resolved_model,
                "api_base": resolved_api_base,
                "api_key": resolved_api_key,
                "api_version": resolved_api_version,
            }
            pool = [item for item in request_candidates.get() if isinstance(item, dict) and item.get("model")]
            if not any(str(item.get("model") or "") == str(resolved_model or "") for item in pool):
                pool = [current, *pool]
            routed = await pick_candidate(messages, pool, tools=tools)
            if routed:
                resolved_model = routed.get("model") or resolved_model
                if routed.get("api_base") is not None:
                    resolved_api_base = routed.get("api_base") or None
                if routed.get("api_key") is not None:
                    resolved_api_key = routed.get("api_key") or None
                if "api_version" in routed:
                    resolved_api_version = routed.get("api_version") or None

        primary = {
            "model": resolved_model,
            "api_base": resolved_api_base,
            "api_key": resolved_api_key,
            "api_version": resolved_api_version,
        }
        if routing and routed:
            for extra in ("extra_body", "private_key"):
                if routed.get(extra):
                    primary[extra] = routed[extra]
        settings = get_settings()
        policy = FailoverPolicy.from_settings(settings)
        # Other models are only tried when this request has a list of models it may call (the catalog primary and
        # its fallbacks). Agents that run their own fallback groups suppress routing, so they never double up.
        candidates = failover_candidates(primary, burgr_route.ranked_candidates.get(), pool if routing else [])
        # Burgr may rank several of our own boxes ahead of the cloud models. Keep at least one cloud model reachable.
        leading_private = 0
        for item in candidates:
            if not item.get("private_key"):
                break
            leading_private += 1
        if 0 < leading_private < len(candidates):
            policy = FailoverPolicy(
                attempts_per_model=policy.attempts_per_model,
                models_to_try=max(policy.models_to_try, leading_private + 1),
                backoff_seconds=policy.backoff_seconds,
                backoff_cap_seconds=policy.backoff_cap_seconds,
                jitter=policy.jitter,
            )

        from app.llm import gateway_context, tenant_policy

        ctx = gateway_context.current()
        mode = str(tenant_policy.override(ctx.tenant_id if ctx else None, "llm_answer_check_mode", settings.llm_answer_check_mode) or "off").strip().lower()
        cfg = None
        if check is not None and mode in ("shadow", "enforce"):
            cfg = {"max_attempts": 3, **check, "mode": mode}
        want_logprobs = bool(cfg and cfg.get("min_confidence"))

        def label(candidate: dict) -> str:
            return str(candidate.get("private_key") or candidate.get("model") or "")

        async def attempt(candidate: dict):
            return await self._call_once(candidate, messages, reasoning_effort, max_completion_tokens, want_logprobs)

        from app.llm import answer_check
        from app.llm.burgr_route import fingerprint, note_model_used

        all_attempts: list = []
        start_at, made, retried, bad = 0, 0, False, None
        while True:
            try:
                result = await run_with_failover(candidates[start_at:], attempt, policy=policy, label=label)
            except AllModelsFailed as failed:
                all_attempts.extend(failed.attempts)
                self._record_decision(all_attempts, ok=False, started=started)
                if bad is not None:
                    return bad          # best effort: an earlier answer that failed its checks, marked quality.ok False
                if isinstance(failed.last_error, (asyncio.TimeoutError, TimeoutError)):
                    raise LLMAdapterError(
                        "The language model provider timed out. Try another model preset in the console."
                    ) from failed.last_error
                raise LLMAdapterError("The language model provider is currently unavailable.") from failed.last_error

            all_attempts.extend(result.attempts)
            response, called_model, extras = result.value
            note_model_used(called_model)
            content = response.choices[0].message.content or ""
            usage = None
            raw_usage = getattr(response, "usage", None)
            if raw_usage is not None:
                usage = {
                    "prompt_tokens": getattr(raw_usage, "prompt_tokens", None),
                    "completion_tokens": getattr(raw_usage, "completion_tokens", None),
                    "total_tokens": getattr(raw_usage, "total_tokens", None),
                }
            answer = {"content": content, "usage": usage, "finish_reason": extras.get("finish_reason")}
            if cfg is None:
                self._record_decision(all_attempts, ok=True, started=started)
                return answer

            made += 1
            ok, reasons = answer_check.judge(content, extras.get("finish_reason"), extras.get("avg_logprob"), cfg)
            answer_check.record(ok, reasons, escalated=made > 1)
            used_at = next((i for i, c in enumerate(candidates) if label(c) == result.model), start_at)
            answer["quality"] = {"ok": ok, "reasons": reasons, "attempts": made, "mode": cfg["mode"], "model": called_model}
            if cfg.get("report", settings.burgr_report_quality):
                used = candidates[used_at]
                answer_check.start_report(
                    answer_check.report_event(
                        fingerprint=fingerprint(messages), provider="private" if used.get("private_key") else "other",
                        model=called_model, ok=ok, reasons=reasons, attempt=made, mode=cfg["mode"],
                        finish_reason=extras.get("finish_reason"), avg_logprob=extras.get("avg_logprob"),
                        latency_ms=result.attempts[-1].latency_ms if result.attempts else None,
                    ),
                    settings=settings,
                )
            if ok or cfg["mode"] != "enforce":
                if not ok:
                    answer["quality"]["would_escalate"] = cfg["mode"] != "enforce"
                self._record_decision(all_attempts, ok=True, started=started)
                return answer
            bad = answer
            if made >= int(cfg["max_attempts"]):
                self._record_decision(all_attempts, ok=True, started=started)
                return bad
            if retried or "truncated" in reasons or "blocked" in reasons:
                # Asking the same model again will not help: the next model in Burgr's ranking.
                start_at, retried = used_at + 1, False
                if start_at >= len(candidates):
                    self._record_decision(all_attempts, ok=True, started=started)
                    return bad
            else:
                start_at, retried = used_at, True          # a bad answer is often a one-off: this model, once more

    async def _call_once(
        self,
        candidate: dict,
        messages: list,
        reasoning_effort: Optional[str],
        max_completion_tokens: Optional[int],
        logprobs: bool = False,
    ):
        """One model call for one candidate. Returns (response, the model name sent, extras) where extras carries the
        provider's finish_reason and, when asked for and offered, the average token log probability. Raises the
        provider's error."""
        resolved_api_base = candidate.get("api_base")
        resolved_api_key = candidate.get("api_key")
        resolved_api_version = candidate.get("api_version")
        # Classic Azure (`azure/...`) keeps its prefix. A custom api_base
        # with a bare model name (no "provider/" prefix) is routed through
        # LiteLLM's generic OpenAI-compatible client: exactly the wire
        # format a self-hosted server or Azure OpenAI's /openai/v1 surface
        # both speak (Bearer auth, model name in the body).
        model = str(candidate.get("model") or "")
        if resolved_api_base and "/" not in model:
            model = f"openai/{model}"

        kwargs = {"model": model, "messages": messages, "drop_params": True}
        if resolved_api_base:
            kwargs["api_base"] = resolved_api_base
        if resolved_api_key:
            kwargs["api_key"] = resolved_api_key
        if resolved_api_version:
            kwargs["api_version"] = resolved_api_version
        # Reasoning deployments (GPT-5, GPT-6 such as gpt-6-luna, or any preset
        # with reasoning_effort / the Responses API) reject temperature and
        # max_tokens; LiteLLM maps completion tokens when this is set.
        if is_reasoning_model(model):
            kwargs["max_completion_tokens"] = max_completion_tokens or 4096
            if reasoning_effort:
                kwargs["reasoning_effort"] = reasoning_effort
        elif max_completion_tokens:
            kwargs["max_tokens"] = max_completion_tokens
        # Settings a model box needs on every call (for example thinking off for Qwen3.5), from private_models.json.
        # A model without its own (a Catalog model such as http://127.0.0.1:9001/v1) gets the default for its family.
        if isinstance(candidate.get("extra_body"), dict):
            kwargs["extra_body"] = candidate["extra_body"]
        else:
            from app.llm.private_models import default_extra_body

            default = default_extra_body(model)
            if default:
                kwargs["extra_body"] = default
        if logprobs:
            kwargs["logprobs"] = True

        timeout = get_settings().llm_request_timeout_seconds
        if timeout and timeout > 0:
            kwargs["timeout"] = timeout
            kwargs["request_timeout"] = timeout

        async def invoke(call_kwargs: dict):
            if timeout and timeout > 0:
                return await asyncio.wait_for(litellm.acompletion(**call_kwargs), timeout=timeout)
            return await litellm.acompletion(**call_kwargs)

        # Every model call (each gateway attempt) is logged to ai.agent_request_logs for the AI usage report.
        call_started = time.perf_counter()
        try:
            try:
                response = await invoke(kwargs)
            except Exception as exc:
                # This model does not offer token probabilities: ask again without (Burgr's helper does the same).
                if not (logprobs and "logprob" in str(exc).lower()):
                    raise
                kwargs.pop("logprobs", None)
                response = await invoke(kwargs)
        except asyncio.TimeoutError:
            agent_request_log.record_llm_failure(
                timed_out=True, model=model, api_base=resolved_api_base,
                duration_ms=_elapsed_ms(call_started), error_type="TimeoutError",
            )
            logger.warning(
                "llm_call_timed_out",
                extra={"model": model, "api_base": resolved_api_base, "timeout_seconds": timeout},
            )
            raise
        except Exception as exc:
            # Log only the exception type + model: never the exception's
            # str()/args, which for auth errors can echo back request
            # headers or key fragments. api_base is safe to log (never a
            # secret); api_key never is and never appears here.
            agent_request_log.record_llm_failure(
                model=model, api_base=resolved_api_base,
                duration_ms=_elapsed_ms(call_started), error_type=type(exc).__name__,
            )
            logger.warning(
                "llm_call_failed",
                extra={"model": model, "api_base": resolved_api_base, "error_type": type(exc).__name__},
            )
            raise
        raw_usage = getattr(response, "usage", None)
        agent_request_log.record_llm_call(
            model,
            api_base=resolved_api_base,
            usage=None if raw_usage is None else {
                "prompt_tokens": getattr(raw_usage, "prompt_tokens", None),
                "completion_tokens": getattr(raw_usage, "completion_tokens", None),
                "total_tokens": getattr(raw_usage, "total_tokens", None),
            },
            response=response,
            duration_ms=_elapsed_ms(call_started),
        )
        first = response.choices[0]
        extras: dict = {"finish_reason": getattr(first, "finish_reason", None)}
        tokens = getattr(getattr(first, "logprobs", None), "content", None) or []
        if tokens:
            extras["avg_logprob"] = sum(getattr(t, "logprob", 0.0) for t in tokens) / len(tokens)
        return response, model, extras

    @staticmethod
    def _record_decision(attempts: list, *, ok: bool, started: float) -> None:
        """One structured log line and the counters for this call. Never carries a prompt, an answer or a key."""
        from app.control.metrics import record_llm_gateway
        from app.llm import burgr_route, gateway_context

        ctx = gateway_context.current()
        last = burgr_route.last_decision() or {}
        models: list[str] = []
        for item in attempts:
            if item.model not in models:
                models.append(item.model)
        fell_back = bool(ok and attempts and attempts[0].model != attempts[-1].model)
        burgr_status = last.get("status")
        record = {
            "tenant_id": ctx.tenant_id if ctx else None,
            "intent": ctx.intent if ctx else None,
            "ok": ok,
            "model_used": attempts[-1].model if (ok and attempts) else None,
            "models_tried": models,
            "attempts": len(attempts),
            "retries": max(0, len(attempts) - len(models)),
            "fell_back": fell_back,
            "error_types": [a.error_type for a in attempts if a.error_type],
            "burgr_status": burgr_status,
            "burgr_why": last.get("why") or [],
            "content_mode": last.get("content_mode"),
            "private_mode": last.get("private_mode"),
            "burgr_pinned": last.get("pinned"),
            "total_ms": round((time.perf_counter() - started) * 1000.0, 1),
        }
        try:
            logger.info("llm_gateway_decision", extra=record)
        except Exception:
            pass
        from app.llm import gateway_admin

        gateway_admin.remember(record)
        record_llm_gateway(attempts=attempts, fell_back=fell_back, burgr_status=burgr_status)
