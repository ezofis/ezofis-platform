"""Audit & Logs: rows for activitylog."AuditOutbox" in the tenant DB.

The API's LogShippingWorker copies these rows to the customer's log database (audit.events, audit.agent_runs,
audit.agent_run_steps). Payload keys are the log DB column names. Kinds:

- ``event``     one line in Settings > Audit & Logs ("AP Agent sent INV-1 for review").
- ``run_start`` an agent run began (optional: a ``run_end`` alone makes a complete run).
- ``run_end``   the run finished: outcome, plain reason, time, model, tokens, credits.
- ``step``      one step inside a run, with a plain summary and its evidence.

Writing here must never break an agent: every write is best effort, and a tenant DB without the outbox table
(Audit & Logs not set up yet) is skipped quietly. Nothing is written unless ``audit_log_enabled`` is on.
Never put prompts, document text or secrets in a payload: summaries and small evidence only.
"""
from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

logger = logging.getLogger("orchestrator.audit_outbox")

EVENT = "event"
RUN_START = "run_start"
RUN_END = "run_end"
STEP = "step"

_INSERT_SQL = (
    'INSERT INTO activitylog."AuditOutbox" ("Id", "Kind", "CreatedAtUtc", "Payload") '
    "SELECT * FROM unnest($1::uuid[], $2::text[], $3::timestamptz[], $4::text[]::jsonb[]) "
    "ON CONFLICT DO NOTHING"
)

# Internal agent names (agent_request_log, AP) to the names people see on the page.
_AGENT_NAMES = {
    "ap": "AP Agent",
    "ap_agent": "AP Agent",
    "ap_skills": "AP Agent",
    "report_agent": "Report Agent",
    "report-agent": "Report Agent",
    "retention_agent": "Retention Agent",
    "table_agent": "Table Agent",
    "chat": "Assistant",
}

_RESULT_FOR_OUTCOME = {"finished": "success", "review": "review", "failed": "failed", "running": "success"}

# Evidence is for people checking a decision, not a copy of the document.
_MAX_EVIDENCE_CHARS = 8000


@dataclass(frozen=True)
class OutboxRow:
    id: uuid.UUID
    kind: str
    created_at: datetime
    payload: dict[str, Any]


def enabled() -> bool:
    try:
        from app.config import get_settings

        return bool(getattr(get_settings(), "audit_log_enabled", False))
    except Exception:
        return False


def agent_display_name(name: Optional[str]) -> str:
    raw = str(name or "").strip()
    if not raw:
        return "Agent"
    known = _AGENT_NAMES.get(raw.lower())
    if known:
        return known
    return raw.replace("_", " ").replace("-", " ").strip().title()[:128]


def result_for(outcome: Optional[str]) -> str:
    return _RESULT_FOR_OUTCOME.get(str(outcome or "").lower(), "success")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _dt(value: Any) -> datetime:
    """A timezone-aware datetime from a datetime or ISO text; now when missing or unreadable."""
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
            return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
    return _now()


def _iso(value: Any) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        return value.strip() or None
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def _str(value: Any, limit: int) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text[:limit] if text else None


def _small_json(value: Any) -> Any:
    """Keeps evidence small: anything over the limit is replaced by a note."""
    if value is None:
        return None
    try:
        text = json.dumps(value, default=str)
    except (TypeError, ValueError):
        return None
    if len(text) > _MAX_EVIDENCE_CHARS:
        return {"note": "Evidence too large to keep", "size": len(text)}
    return json.loads(text)


def _clean(payload: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in payload.items() if v is not None}


def event(
    *,
    category: str,
    action: str,
    title: str,
    result: str = "success",
    severity: str = "info",
    actor_type: str = "agent",
    actor_id: Optional[str] = None,
    actor_name: Optional[str] = None,
    actor_email: Optional[str] = None,
    target_type: Optional[str] = None,
    target_id: Optional[str] = None,
    target_name: Optional[str] = None,
    agent: Optional[str] = None,
    agent_kind: Optional[str] = None,
    run_id: Optional[Any] = None,
    correlation_id: Optional[str] = None,
    changes: Any = None,
    context: Any = None,
    created_at: Optional[datetime] = None,
    source: str = "agent",
) -> OutboxRow:
    at = _dt(created_at)
    payload = _clean({
        "source": source,
        "created_at": _iso(at),
        "category": _str(category, 64),
        "action": _str(action, 128),
        "title": _str(title, 512),
        "severity": severity,
        "result": result,
        "actor_type": actor_type,
        "actor_id": _str(actor_id, 128),
        "actor_name": _str(actor_name, 256),
        "actor_email": _str(actor_email, 256),
        "target_type": _str(target_type, 64),
        "target_id": _str(target_id, 128),
        "target_name": _str(target_name, 512),
        "agent": _str(agent, 128),
        "agent_kind": agent_kind,
        "run_id": str(run_id) if run_id else None,
        "correlation_id": _str(correlation_id, 64),
        "changes": _small_json(changes),
        "context": _small_json(context),
    })
    return OutboxRow(uuid.uuid4(), EVENT, at, payload)


def _run_fields(
    run_id: Any,
    agent: str,
    started_at: datetime,
    *,
    agent_kind: str,
    agent_version: Optional[str],
    trigger_type: Optional[str],
    started_by: Optional[str],
    subject_type: Optional[str],
    subject_id: Optional[str],
    subject_name: Optional[str],
    model: Optional[str],
    context: Any,
) -> dict[str, Any]:
    return {
        "run_id": str(run_id),
        "started_at": _iso(started_at),
        "agent": _str(agent, 128),
        "agent_kind": agent_kind,
        "agent_version": _str(agent_version, 64),
        "trigger_type": _str(trigger_type, 32),
        "started_by": _str(started_by, 256),
        "subject_type": _str(subject_type, 64),
        "subject_id": _str(subject_id, 128),
        "subject_name": _str(subject_name, 512),
        "model": _str(model, 128),
        "context": _small_json(context),
    }


def run_start(
    *,
    run_id: Any,
    agent: str,
    started_at: Optional[datetime] = None,
    agent_kind: str = "builtin",
    agent_version: Optional[str] = None,
    trigger_type: Optional[str] = None,
    started_by: Optional[str] = None,
    subject_type: Optional[str] = None,
    subject_id: Optional[str] = None,
    subject_name: Optional[str] = None,
    model: Optional[str] = None,
    context: Any = None,
) -> OutboxRow:
    at = _dt(started_at)
    payload = _clean({
        **_run_fields(run_id, agent, at, agent_kind=agent_kind, agent_version=agent_version,
                      trigger_type=trigger_type, started_by=started_by, subject_type=subject_type,
                      subject_id=subject_id, subject_name=subject_name, model=model, context=context),
        "outcome": "running",
    })
    return OutboxRow(uuid.uuid4(), RUN_START, at, payload)


def run_end(
    *,
    run_id: Any,
    agent: str,
    started_at: datetime,
    outcome: str,
    finished_at: Optional[datetime] = None,
    outcome_reason: Optional[str] = None,
    duration_ms: Optional[int] = None,
    steps: Optional[int] = None,
    model: Optional[str] = None,
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
    credits: Optional[float] = None,
    error_code: Optional[str] = None,
    agent_kind: str = "builtin",
    agent_version: Optional[str] = None,
    trigger_type: Optional[str] = None,
    started_by: Optional[str] = None,
    subject_type: Optional[str] = None,
    subject_id: Optional[str] = None,
    subject_name: Optional[str] = None,
    context: Any = None,
) -> OutboxRow:
    """``started_at`` must be the run's own start time: it is part of the run's key in the log DB."""
    at = _dt(finished_at)
    payload = _clean({
        **_run_fields(run_id, agent, started_at, agent_kind=agent_kind, agent_version=agent_version,
                      trigger_type=trigger_type, started_by=started_by, subject_type=subject_type,
                      subject_id=subject_id, subject_name=subject_name, model=model, context=context),
        "outcome": outcome if outcome in ("finished", "review", "failed") else "finished",
        "outcome_reason": _str(outcome_reason, 2000),
        "finished_at": _iso(at),
        "duration_ms": duration_ms,
        "steps": steps,
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "credits": credits,
        "error_code": _str(error_code, 64),
    })
    return OutboxRow(uuid.uuid4(), RUN_END, at, payload)


def step(
    *,
    run_id: Any,
    agent: str,
    seq: int,
    name: str,
    status: str = "done",
    started_at: Optional[datetime] = None,
    summary: Optional[str] = None,
    evidence: Any = None,
    duration_ms: Optional[int] = None,
    model: Optional[str] = None,
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
    error_message: Optional[str] = None,
    step_id: Optional[uuid.UUID] = None,
) -> OutboxRow:
    at = _dt(started_at)
    sid = step_id or uuid.uuid4()
    payload = _clean({
        "step_id": str(sid),
        "run_id": str(run_id),
        "agent": _str(agent, 128),
        "seq": int(seq),
        "name": _str(name, 256),
        "status": status if status in ("done", "review", "failed", "skipped") else "done",
        "started_at": _iso(at),
        "summary": _str(summary, 2000),
        "evidence": _small_json(evidence),
        "duration_ms": duration_ms,
        "model": _str(model, 128),
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "error_message": _str(error_message, 2000),
    })
    return OutboxRow(sid, STEP, at, payload)


async def add_many(db: Any, rows: Iterable[OutboxRow]) -> bool:
    """One INSERT for all rows on ``db`` (an asyncpg pool or connection). Returns False when nothing was written."""
    rows = list(rows)
    if not rows or db is None:
        return False
    try:
        await db.execute(
            _INSERT_SQL,
            [r.id for r in rows],
            [r.kind for r in rows],
            [r.created_at for r in rows],
            [json.dumps(r.payload, default=str) for r in rows],
        )
        return True
    except Exception as exc:
        # asyncpg UndefinedTableError / InvalidSchemaNameError: this tenant DB has no outbox yet.
        name = type(exc).__name__
        if name in ("UndefinedTableError", "InvalidSchemaNameError"):
            logger.debug("audit_outbox_missing")
        else:
            logger.warning("audit_outbox_write_failed", extra={"error_type": name, "error": str(exc)[:200]})
        return False


async def add(db: Any, row: OutboxRow) -> bool:
    return await add_many(db, [row])


__all__ = [
    "EVENT", "RUN_START", "RUN_END", "STEP", "OutboxRow", "enabled", "agent_display_name", "result_for",
    "event", "run_start", "run_end", "step", "add", "add_many",
]
