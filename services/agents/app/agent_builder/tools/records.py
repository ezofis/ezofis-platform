"""``find_record``: read entries of the tenant's own master forms (a PO master, a vendor list, a goods-receipt list...).

Generic and read only. The agent's definition lists the forms it may read under ``records`` (a name the model uses, the form, optional
``key_fields`` to search on and ``fields`` to return); the model can name only those, never a form or a table of its own. A search is an
exact match (trimmed, case ignored) on one to three fields; the answer is the matching entries with the form's field labels, grid fields
(order lines) decoded into rows. Same tenant, same data, same answer: no model inside, nothing written.

Limits: at most 20 entries per call (``more`` says when there were more), 12,000 characters of result (``truncated``), the run's tool
timeout. A problem (unknown source, field not allowed, form missing) is a ``ToolError``: the model gets the message and the run goes on.
"""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.store.records_repo import (
    MAX_MATCH_FIELDS,
    MAX_RECORDS,
    RecordSourceError,
    RecordsRepository,
    norm,
    record_view,
)
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_RESULT_CHARS = 12000
DEFAULT_LIMIT = 5


def _sources(ctx: ToolContext) -> dict[str, Any]:
    return {s.name: s for s in (ctx.definition.records or [])}


def _records_repo(ctx: ToolContext) -> RecordsRepository:
    # Tests may hand in a ready repository; a run uses the run's tenant-bound repository.
    return getattr(ctx.repo, "records_repository", None) or RecordsRepository(ctx.repo)


async def find_record(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    sources = _sources(ctx)
    name = str(args.get("source") or "").strip()
    src = sources.get(name)
    if src is None:
        raise ToolError(f"unknown source {name!r}; this agent may read: {sorted(sources)}")
    match = args.get("match")
    if not isinstance(match, dict) or not match:
        raise ToolError("match must name one to three fields and the value each must equal, e.g. {\"PO Number\": \"4500123\"}")
    if len(match) > MAX_MATCH_FIELDS:
        raise ToolError(f"match may use at most {MAX_MATCH_FIELDS} fields")
    limit = args.get("limit", DEFAULT_LIMIT)
    limit = limit if isinstance(limit, int) and not isinstance(limit, bool) else DEFAULT_LIMIT
    limit = max(1, min(limit, MAX_RECORDS))
    for field_name, value in match.items():
        if isinstance(value, (dict, list, bool)) or value is None or str(value).strip() == "":
            raise ToolError(f"match[{field_name!r}] must be a single text or number value")

    repo = _records_repo(ctx)
    try:
        master = await repo.resolve_form(form=src.form, form_id=src.form_id)
    except RecordSourceError as exc:
        raise ToolError(f"source {name!r}: {exc}") from None

    key_fields = {norm(k) for k in src.key_fields}
    pairs = []
    for field_name, value in match.items():
        f = master.field_for(field_name)
        if f is None or f.column is None:
            raise ToolError(f"source {name!r} has no field {field_name!r}; its fields are: {[x.label for x in master.fields][:40]}")
        if key_fields and norm(f.label) not in key_fields and (f.column is None or norm(f.column) not in key_fields):
            raise ToolError(f"source {name!r} may be searched only by: {src.key_fields}")
        pairs.append((f, str(value).strip()))

    try:
        rows = await repo.find(master, pairs, limit=limit)
    except RecordSourceError as exc:
        raise ToolError(f"source {name!r}: {exc}") from None

    allowed = {norm(f) for f in src.fields} or None
    records = [record_view(master, r, allowed) for r in rows[:limit]]
    result: dict[str, Any] = {"source": name, "found": bool(records), "count": len(records), "more": len(rows) > limit, "records": records}
    while records and len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
        records.pop()
        result.update(records=records, count=len(records), truncated=True, more=True)
    if not records and result.get("truncated"):
        raise ToolError(f"one entry of source {name!r} is larger than {MAX_RESULT_CHARS} characters; list fewer 'fields' in the definition")
    return result


PARAMETERS = {
    "type": "object",
    "properties": {
        "source": {"type": "string", "description": "Name of one of this agent's master forms (see the definition's records)."},
        "match": {
            "type": "object",
            "description": "One to three fields of that form and the value each must equal (trimmed, case ignored), e.g. {\"PO Number\": \"4500123\"}.",
            "minProperties": 1,
            "maxProperties": MAX_MATCH_FIELDS,
            "additionalProperties": {"anyOf": [{"type": "string"}, {"type": "number"}]},
        },
        "limit": {"type": "integer", "minimum": 1, "maximum": MAX_RECORDS},
    },
    "required": ["source", "match"],
    "additionalProperties": False,
}

RECORD_TOOLS = [
    Tool(
        "find_record",
        "Find entries in one of this agent's master forms (e.g. a PO master or a vendor list) by exact field values. Returns the entries "
        "with the form's field labels (grid fields as rows), or found=false. Read only.",
        PARAMETERS,
        find_record,
        20,
    ),
]
