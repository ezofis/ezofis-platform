"""Logs and metrics for Agent Builder runs (WP10).

* Logs: logger ``orchestrator.agent_builder`` (JSON, see ``app/control/audit.py``). Every run line carries
  ``run_id, tenant_id, agent, agent_version, correlation_id``. Only identifiers, counts, statuses and short clipped codes are
  logged: never inputs, documents, model output, prompts, validator messages or keys.
* Metrics: the repo's Prometheus registry (``app/control/metrics.py``, scraped at ``GET /metrics``). Label values are fixed
  vocabularies, never a tenant, agent or run id (see ``tests/test_metrics_no_identifier_leakage.py``).

Nothing here may fail a run: every function swallows its own errors.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

logger = logging.getLogger("orchestrator.agent_builder")

FAILURE_KINDS = frozenset({
    "model_resolution", "model_timeout", "model_error", "no_tool_support", "unsupported_tool", "output_schema",
    "validators_unavailable", "resource_missing", "bad_input", "round_limit", "no_output", "internal_error", "interrupted", "abandoned",
    "service_unavailable",
})
STATUSES = ("succeeded", "review", "failed")

# whole key names only, so "reasoning_tokens" / "token_count" / "authorization_status" are not masked
_SECRET_KEY = re.compile(r"(^|[_\-.])(api[_-]?key|secret|password|passwd|credentials?|authorization|bearer|(access|refresh|auth|id|session)[_-]?token|token)$", re.I)
_SECRET_VALUE = re.compile(r"(sk-[A-Za-z0-9_\-]{12,}|Bearer\s+[A-Za-z0-9._\-]{12,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{6,}|postgres(?:ql)?://\S+)")


def clip(value: Any, limit: int = 200) -> str:
    text = value if isinstance(value, str) else str(value)
    text = text.replace("\n", " ")
    return text if len(text) <= limit else text[: max(0, limit - 1)] + "…"


def failure_kind(error: Optional[str]) -> str:
    """``"model_timeout: ..."`` -> ``model_timeout``; anything outside the fixed list -> ``other``."""
    head = (error or "").split(":", 1)[0].strip()
    return head if head in FAILURE_KINDS else "other"


def redact_value(value: Any, *, limit: int = 2000, _key: str = "") -> Any:
    """Copy of a JSON-like value that is safe to put in an API trace: secret-looking keys and token-shaped strings are masked,
    long strings are cut at ``limit``."""
    if _key and _SECRET_KEY.search(_key):
        return "***"
    if isinstance(value, dict):
        return {k: redact_value(v, limit=limit, _key=str(k)) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_value(v, limit=limit) for v in value]
    if isinstance(value, str):
        text = _SECRET_VALUE.sub("***", value)
        return text if len(text) <= limit else text[:limit] + f"… [{len(text) - limit} more characters]"
    return value


def run_fields(*, run_id: str, tenant_id: str, agent: str, version: Any, correlation_id: Optional[str]) -> dict[str, Any]:
    return {"run_id": run_id, "tenant_id": tenant_id, "agent": agent, "agent_version": version, "correlation_id": correlation_id}


def log_run_started(fields: dict[str, Any], *, model_ref: Optional[str], created: bool) -> None:
    try:
        logger.info("agent_run_started" if created else "agent_run_repeated", extra={**fields, "model_ref": clip(model_ref or "", 80)})
    except Exception:  # noqa: BLE001
        pass


def record_run(fields: dict[str, Any], *, status: str, outcome: Optional[str], error: Optional[str], tokens_in: int, tokens_out: int,
               latency_ms: int, model_ref: Optional[str], stats: dict[str, int], cached_tokens_in: int = 0) -> None:
    """One finished run: the structured log line and the metrics."""
    try:
        failed_kind = failure_kind(error) if status == "failed" else None
        level = logging.WARNING if status == "failed" else logging.INFO
        logger.log(level, "agent_run_finished", extra={
            **fields, "status": status, "outcome": clip(outcome or "", 40) or None, "failure_kind": failed_kind,
            "tokens_in": tokens_in, "tokens_out": tokens_out, "cached_tokens_in": cached_tokens_in, "latency_ms": latency_ms, "model_ref": clip(model_ref or "", 80),
            "model_calls": stats.get("model_calls", 0), "tool_calls": stats.get("tool_calls", 0), "repairs": stats.get("repairs", 0),
            "validator_errors": stats.get("validator_errors", 0), "validator_warnings": stats.get("validator_warnings", 0),
        })
    except Exception:  # noqa: BLE001
        pass
    try:
        from app.control import metrics as m

        st = status if status in STATUSES else "failed"
        m.AGENT_BUILDER_RUNS_TOTAL.labels(outcome=st).inc()
        m.AGENT_BUILDER_RUN_LATENCY_SECONDS.labels(outcome=st).observe(max(0, latency_ms) / 1000.0)
        if st == "failed":
            m.AGENT_BUILDER_RUN_FAILURES_TOTAL.labels(kind=failed_kind or "other").inc()
        m.AGENT_BUILDER_TOKENS_TOTAL.labels(kind="in").inc(max(0, tokens_in))
        m.AGENT_BUILDER_TOKENS_TOTAL.labels(kind="out").inc(max(0, tokens_out))
        if stats.get("validator_errors"):
            m.AGENT_BUILDER_VALIDATOR_FAILURES_TOTAL.labels(kind="error").inc(stats["validator_errors"])
        if stats.get("validator_warnings"):
            m.AGENT_BUILDER_VALIDATOR_FAILURES_TOTAL.labels(kind="warn").inc(stats["validator_warnings"])
        if stats.get("repairs"):
            m.AGENT_BUILDER_REPAIRS_TOTAL.inc(stats["repairs"])
    except Exception:  # noqa: BLE001
        pass


def record_abandoned(count: int) -> None:
    """Runs closed by the reaper: counted as failed runs of kind ``abandoned``."""
    try:
        from app.control import metrics as m

        m.AGENT_BUILDER_RUNS_TOTAL.labels(outcome="failed").inc(count)
        m.AGENT_BUILDER_RUN_FAILURES_TOTAL.labels(kind="abandoned").inc(count)
    except Exception:  # noqa: BLE001
        pass


def record_schema_ensure(result: str) -> None:
    try:
        from app.control import metrics as m

        m.AGENT_BUILDER_SCHEMA_ENSURE_TOTAL.labels(outcome=result if result in ("ok", "failed", "skipped") else "failed").inc()
    except Exception:  # noqa: BLE001
        pass


def async_run_started() -> None:
    try:
        from app.control import metrics as m

        m.AGENT_BUILDER_ASYNC_RUNS_IN_FLIGHT.inc()
    except Exception:  # noqa: BLE001
        pass


def async_run_ended() -> None:
    try:
        from app.control import metrics as m

        m.AGENT_BUILDER_ASYNC_RUNS_IN_FLIGHT.dec()
    except Exception:  # noqa: BLE001
        pass


def bind_correlation(correlation_id: str) -> Any:
    """Make the run's correlation id the one every log line of the current task carries (background runs have no request)."""
    try:
        from app.control.audit import correlation_id_ctx

        return correlation_id_ctx.set(correlation_id)
    except Exception:  # noqa: BLE001
        return None
