"""Run a compiled query read-only and shape the ReportRunResult-compatible payload."""

from __future__ import annotations

import json
from datetime import date, datetime
from decimal import Decimal

import logging

from psycopg import AsyncConnection
from psycopg import Error as PgError
from psycopg import errors as pg_errors

from app.report_agent_v2.db.pools import read_only_transaction
from app.report_agent_v2.domain.compiler import ColumnMeta, CompiledQuery
from app.report_agent_v2.errors import AppError, ServiceUnavailableError, UnprocessableError

logger = logging.getLogger(__name__)

RUN_FAILED = "The report could not be run against this data source. Change its filters or columns and preview it again."


async def run_compiled(conn: AsyncConnection, compiled: CompiledQuery, statement_timeout_ms: int) -> list[tuple]:
    async with read_only_transaction(conn, statement_timeout_ms):
        cur = await conn.execute(compiled.query, compiled.params)
        return await cur.fetchall()


def is_connection_error(exc: BaseException) -> bool:
    """The database or the connection failed (not the query): retrying may work, the spec is not at fault.
    QueryCanceled (statement timeout) is an OperationalError too, but it is the query's fault."""
    return isinstance(exc, pg_errors.OperationalError) and not isinstance(exc, pg_errors.QueryCanceled)


def run_error(exc: PgError, statement_timeout_ms: int, message: str = RUN_FAILED) -> AppError:
    """A clear API error for a report query the database rejected (the details only go to the log)."""
    diag = getattr(exc, "diag", None)
    logger.warning("Report query failed: %s %s", type(exc).__name__,
                   (diag.message_primary if diag else None) or str(exc)[:300])
    if is_connection_error(exc):
        return ServiceUnavailableError()
    if isinstance(exc, pg_errors.QueryCanceled):
        seconds = max(1, round(statement_timeout_ms / 1000))
        return UnprocessableError(f"The report took too long to run (over {seconds} s). "
                                  "Add filters or remove columns and try again.")
    return UnprocessableError(message)


def _flatten_json(value: object) -> str:
    """ReportEzfbNaming.DisplayCell: lookups/multi-selects are stored as JSON; show their text."""
    if value is None:
        return ""
    if isinstance(value, (str, int, float, bool)):
        return str(value)
    if isinstance(value, list):
        return ", ".join(v for v in (_flatten_json(x) for x in value) if v)
    if isinstance(value, dict):
        for key in ("name", "label", "text", "displayName", "title", "value"):
            for k, v in value.items():
                if k.lower() == key.lower() and (flat := _flatten_json(v)):
                    return flat
        return ", ".join(v for v in (_flatten_json(x) for x in value.values()) if v)
    return str(value)


def cell(value: object) -> object:
    if value is None:
        return None
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() and abs(value) < 2**53 else float(round(value, 6))
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (bytes, memoryview)):
        return bytes(value).decode("utf-8", "replace")
    if isinstance(value, str):
        trimmed = value.strip()
        if len(trimmed) >= 2 and trimmed[0] in "{[":
            try:
                return _flatten_json(json.loads(trimmed)) or value
            except json.JSONDecodeError:
                return value
        return value
    return value


def shape_result(columns: list[ColumnMeta], rows: list[tuple]) -> tuple[list[dict], list[dict], dict | None]:
    """Columns with role "link" (instanceId, workflowId, itemId, repositoryId) are hidden row
    fields: present in each row so the UI can open the request / file, but not listed as columns."""
    shown = [c for c in columns if c.role != "link"]
    column_payload = [
        {
            "key": c.key,
            "label": c.label,
            "calc": "Sum" if c.total else "None",
            "colType": "calculated" if c.is_calculated else "value",
            "width": 160,
            "isCalculated": c.is_calculated,
            "dataType": c.dtype,
            "role": c.role,
            "ref": c.ref,
        }
        for c in shown
    ]
    out_rows = [{c.key: cell(v) for c, v in zip(columns, row)} for row in rows]

    totals = None
    if any(c.total for c in shown) and out_rows:
        totals = {}
        for i, c in enumerate(shown):
            if c.total:
                s = sum((r[c.key] for r in out_rows if isinstance(r[c.key], (int, float))), 0)
                totals[c.key] = round(s, 6) if isinstance(s, float) else s
            else:
                totals[c.key] = "Total" if i == 0 else ""
    return column_payload, out_rows, totals
