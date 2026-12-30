"""Dashboard data for a workflow that has no folder (Document Approval): one row per request.

The widgets are fixed, because every column here is worked out by us, not read from a form or a folder.
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any, Optional

REQUESTS_SCHEMA = "workflow"
TABLE_PREFIX = "workflow_instances_"

COLUMNS = [
    "request_no",
    "status",
    "current_stage",
    "waiting_approver",
    "waiting_age",
    "waiting_over_3_days",
    "submitted_by",
    "created_at",
    "decided_at",
    "days_to_decision",
]

# workflow.workflow_instances_*.status: 0 pending, 1 running, 2 paused, 3 completed, 4 failed, 5 cancelled
_COMPLETED, _FAILED, _CANCELLED = 3, 4, 5

_KPIS: list[tuple[str, str, str, dict[str, str]]] = [
    ("total_requests", "Total requests", "count", {}),
    ("waiting", "Waiting for approval", "count", {"status": "status", "equals": "Waiting"}),
    ("approved", "Approved", "count", {"status": "status", "equals": "Approved"}),
    ("rejected", "Rejected", "count", {"status": "status", "equals": "Rejected"}),
    ("avg_days", "Average days to decision", "avg", {"value": "days_to_decision"}),
    ("waiting_long", "Waiting over 3 days", "count", {"status": "waiting_over_3_days", "equals": "Yes"}),
]

_CHARTS: list[tuple[str, str, str, str, str]] = [
    # id, title, type, group column, grain
    ("by_status", "Requests by status", "donut", "status", "none"),
    ("by_month", "Requests submitted each month", "column", "created_at", "month"),
    ("waiting_age", "Waiting requests by age", "column", "waiting_age", "none"),
    ("waiting_approver", "Waiting requests by approver", "lollipop", "waiting_approver", "none"),
    ("by_submitter", "Requests by submitter", "lollipop", "submitted_by", "none"),
]


def is_requests_target(schema: str, table: str) -> bool:
    return str(schema).lower() == REQUESTS_SCHEMA and str(table).lower().startswith(TABLE_PREFIX)


def table_suffix(workflow_id: str) -> str:
    """The per-workflow table suffix, as the API builds it. Only hex, so it is safe inside SQL."""
    suffix = workflow_id.replace("-", "")[:8].lower()
    if len(suffix) != 8 or any(char not in "0123456789abcdef" for char in suffix):
        raise ValueError("payload.workflow_id is not a valid workflow id.")
    return suffix


def widgets() -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    kpis = [
        {
            "id": widget_id,
            "label": label,
            "title": label,
            "description": label,
            "type": agg,
            "agg": agg,
            "aggregation": agg,
            "enabled": True,
            "columns": dict(columns),
            "order": order,
        }
        for order, (widget_id, label, agg, columns) in enumerate(_KPIS, start=1)
    ]
    charts = [
        {
            "id": widget_id,
            "label": title,
            "title": title,
            "description": title,
            "type": kind,
            "agg": "count",
            "aggregation": "count",
            "grain": grain,
            "enabled": True,
            "columns": {"group": group},
            "order": order,
        }
        for order, (widget_id, title, kind, group, grain) in enumerate(_CHARTS, start=1)
    ]
    return kpis, charts


def selected(saved: Any, spec: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The fixed widgets the user left on. Column bindings always come from the spec, not the saved JSON."""
    saved_by_id = {str(item.get("id")): item for item in saved or [] if isinstance(item, dict)}
    out = []
    for widget in spec:
        chosen = saved_by_id.get(widget["id"])
        if chosen is None or chosen.get("enabled") is False:
            continue
        merged = copy.deepcopy(widget)
        for key in ("position", "span", "color", "order"):
            if chosen.get(key) is not None:
                merged[key] = chosen[key]
        out.append(merged)
    return out


def _age_label(days: float) -> str:
    if days < 2:
        return "0-1 days"
    if days < 4:
        return "2-3 days"
    if days <= 7:
        return "4-7 days"
    return "Over 7 days"


def _utc(value: Any) -> Optional[datetime]:
    if not isinstance(value, datetime):
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def to_row(record: dict[str, Any], *, now: Optional[datetime] = None) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    status_code = record.get("status")
    review = str(record.get("last_review") or "").strip().lower()
    has_open = bool(record.get("has_open"))
    if status_code == _CANCELLED:
        status = "Cancelled"
    elif status_code == _FAILED:
        status = "Failed"
    elif review.startswith("reject") and (status_code == _COMPLETED or not has_open):
        status = "Rejected"
    elif status_code == _COMPLETED:
        status = "Approved"
    else:
        status = "Waiting"

    created = _utc(record.get("created_at_utc"))
    decided = None
    if status in ("Approved", "Rejected"):
        decided = _utc(record.get("completed_at_utc")) or _utc(record.get("reviewed_at"))
    waiting = status == "Waiting"
    age = (now - created).total_seconds() / 86400 if waiting and created else None

    return {
        "request_no": record.get("reference_number"),
        "status": status,
        "current_stage": record.get("open_stage") if waiting else None,
        "waiting_approver": (record.get("approver") or "Unassigned") if waiting else None,
        "waiting_age": _age_label(age) if age is not None else None,
        "waiting_over_3_days": ("Yes" if age > 3 else "No") if age is not None else None,
        "submitted_by": record.get("submitted_by"),
        "created_at": created.date().isoformat() if created else None,
        "decided_at": decided.date().isoformat() if decided else None,
        "days_to_decision": round((decided - created).total_seconds() / 86400, 2) if decided and created else None,
    }


async def fetch_requests(pool: Any, *, tenant_id: str, suffix: str) -> list[dict[str, Any]]:
    instances = f"{REQUESTS_SCHEMA}.{TABLE_PREFIX}{suffix}"
    transactions = f"{REQUESTS_SCHEMA}.transaction_{suffix}"
    if not await pool.fetchval("SELECT to_regclass($1) IS NOT NULL", instances):
        return []  # nothing has been submitted yet

    tx_columns = "NULL::text AS last_review, NULL::timestamptz AS reviewed_at, " \
        "false AS has_open, NULL::text AS open_stage, NULL::uuid AS open_user"
    tx_joins = ""
    if await pool.fetchval("SELECT to_regclass($1) IS NOT NULL", transactions):
        tx_columns = "r.review AS last_review, r.reviewed_at, o.id IS NOT NULL AS has_open, " \
            "o.stage_name AS open_stage, o.activity_user_id AS open_user"
        tx_joins = f"""
        LEFT JOIN LATERAL (
            SELECT review, COALESCE(modified_at, created_at) AS reviewed_at
            FROM {transactions}
            WHERE workflow_instance_id = i.id AND is_deleted = false AND btrim(COALESCE(review, '')) <> ''
            ORDER BY id DESC LIMIT 1
        ) r ON true
        LEFT JOIN LATERAL (
            SELECT id, stage_name, activity_user_id
            FROM {transactions}
            WHERE workflow_instance_id = i.id AND is_deleted = false AND action_status = 0
            ORDER BY id DESC LIMIT 1
        ) o ON true"""

    sql = f"""
        SELECT q.reference_number, q.status, q.created_at_utc, q.completed_at_utc,
               q.last_review, q.reviewed_at, q.has_open, q.open_stage,
               COALESCE(NULLIF(a."DisplayName", ''), a."Email") AS approver,
               COALESCE(NULLIF(s."DisplayName", ''), s."Email") AS submitted_by
        FROM (
            SELECT i.reference_number, i.status, i.created_at_utc, i.completed_at_utc,
                   i.started_by, i.assigned_to_user_id, {tx_columns}
            FROM {instances} i {tx_joins}
            WHERE i.tenant_id::text = $1
        ) q
        LEFT JOIN users."Users" a ON a."Id" = COALESCE(q.open_user, q.assigned_to_user_id)
        LEFT JOIN users."Users" s ON s."Id" = q.started_by
    """
    records = await pool.fetch(sql, tenant_id)
    return [to_row(dict(record)) for record in records]
