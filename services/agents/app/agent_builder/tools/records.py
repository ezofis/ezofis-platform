"""``find_record``: read entries of the tenant's own masters (a PO master, a vendor list, a goods-receipt list...).

A master is a form, or a table of Settings > Tables when the workflow step chose one (``table_id``), or one of the agent's own tables
(``lookup_table``, its Tables list), or a connected system (QuickBooks, ...)
when the agent has a connected-system tool for it (``connector_id``, see ``agent_builder/connected.py``). The answer has the same shape for
all of them, so an agent's instructions and checks do not depend on where the master is kept.

Generic and read only. The agent's definition lists the forms it may read under ``records`` (a name the model uses, the form, optional
``key_fields`` to search on and ``fields`` to return); the model can name only those, never a form or a table of its own. A search is an
exact match (trimmed, case ignored) on one to three fields; the answer is the matching entries with the form's field labels, grid fields
(order lines) decoded into rows. Same tenant, same data, same answer: no model inside, nothing written.

Limits: at most 20 entries per call (``more`` says when there were more), 12,000 characters of result (``truncated``), the run's tool
timeout. A problem (unknown source, field not allowed, form missing) is a ``ToolError``: the model gets the message and the run goes on.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from app.agent_builder.store.data_tables_repo import DataTablesRepository
from app.agent_builder.store.records_repo import (
    MAX_GRID_ROWS,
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


def _search_refusal(name: str, key_fields: list[str]) -> ToolError:
    return ToolError(f"source {name!r} may be searched only by: {key_fields}")


async def _form_records(ctx: ToolContext, src: Any, match: dict[str, Any], limit: int) -> tuple[list[dict[str, Any]], bool]:
    """Matching entries of a master form, and whether there are more."""
    name = src.name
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
            raise _search_refusal(name, src.key_fields)
        pairs.append((f, str(value).strip()))

    try:
        rows = await repo.find(master, pairs, limit=limit)
    except RecordSourceError as exc:
        raise ToolError(f"source {name!r}: {exc}") from None

    allowed = {norm(f) for f in src.fields} or None
    return [record_view(master, r, allowed) for r in rows[:limit]], len(rows) > limit


async def _table_records(ctx: ToolContext, src: Any, match: dict[str, Any], limit: int) -> tuple[list[dict[str, Any]], bool]:
    """Matching rows of a table of Settings > Tables, in the shape of form entries, and whether there are more."""
    name = src.name
    repo = getattr(ctx.repo, "data_tables_repository", None) or DataTablesRepository(ctx.repo)
    table = await repo.table(src.table_id)
    if table is None:
        raise ToolError(f"source {name!r}: the table no longer exists in Settings > Tables")

    searchable = [c for c in table["columns"] if c["type"] != "TABLE"]
    by_name = {norm(c["key"]): c for c in searchable}
    by_name.update({norm(c["label"]): c for c in searchable})
    key_fields = {norm(k) for k in src.key_fields}
    pairs = []
    for field_name, value in match.items():
        column = by_name.get(norm(field_name))
        if column is None:
            raise ToolError(f"source {name!r} has no field {field_name!r}; its fields are: {[c['label'] for c in searchable][:40]}")
        if key_fields and not key_fields & {norm(column["label"]), norm(column["key"])}:
            raise _search_refusal(name, src.key_fields)
        pairs.append((column["key"], str(value).strip()))

    rows = await repo.find(table["id"], pairs, None, limit)
    allowed = {norm(f) for f in src.fields} or None
    columns = [c for c in table["columns"] if allowed is None or norm(c["label"]) in allowed]
    return [_row_view(columns, row_id, data) for row_id, data in rows[:limit]], len(rows) > limit


def _same(value: Any) -> str:
    """A cell as a match compares it: trimmed, case ignored (punctuation kept: M-1042 is not M1042)."""
    return "" if value is None else str(value).strip().casefold()


async def _agent_table_records(ctx: ToolContext, src: Any, match: dict[str, Any], limit: int) -> tuple[list[dict[str, Any]], bool]:
    """Matching rows of one of the agent's own tables, at the revision this run uses for it, and whether there are more.

    Each row is ``{column: value}`` with a ``record_id`` made of its key columns. Matching is exact (trimmed, case ignored), as for a form."""
    name, table = src.name, src.lookup_table
    pin = (ctx.tables or {}).get(table)
    listed = await ctx.repo.list_lookup_rows(ctx.agent_id, table, revision=pin)
    if listed is None:
        raise ToolError(f"source {name!r}: the agent's table {table!r} does not exist or has no data yet")
    rows = [r for r in listed["rows"] if isinstance(r, dict)]
    columns = list(dict.fromkeys(k for r in rows[:50] for k in r))
    by_name = {norm(c): c for c in columns}
    key_columns = list(listed.get("key_columns") or [])
    key_fields = {norm(k) for k in src.key_fields}
    pairs = []
    for field_name, value in match.items():
        column = by_name.get(norm(field_name))
        if column is None:
            raise ToolError(f"source {name!r} has no field {field_name!r}; its fields are: {columns[:40]}")
        if key_fields and norm(column) not in key_fields:
            raise _search_refusal(name, src.key_fields)
        pairs.append((column, _same(value)))
    found = [r for r in rows if all(_same(r.get(c)) == v for c, v in pairs)]
    allowed = {norm(f) for f in src.fields}

    def view(row: dict[str, Any]) -> dict[str, Any]:
        out: dict[str, Any] = {"record_id": " | ".join(str(row.get(k, "")).strip() for k in key_columns) or None}
        out.update({k: v for k, v in row.items() if v not in (None, "") and (not allowed or norm(k) in allowed)})
        return out

    return [view(r) for r in found[:limit]], len(found) > limit


async def _connection_records(ctx: ToolContext, src: Any, match: dict[str, Any], limit: int) -> tuple[list[dict[str, Any]], bool]:
    """Matching records of a master read live from a connected system, with the standard field names, and whether there are more.

    One match field, one of the tool's key fields (the model may write ``po_number`` for "PO Number"). The connected system is only read."""
    name = src.name
    if len(match) != 1:
        raise ToolError(f"source {name!r} is read live from a connected system: match exactly one field, e.g. {{{src.key_fields[0]!r}: \"1001\"}}"
                        if src.key_fields else f"source {name!r} is read live from a connected system: match exactly one field")
    (field_name, value), = match.items()
    key_field = str(field_name).strip()
    if src.key_fields:
        key_field = next((k for k in src.key_fields if norm(k) == norm(field_name)), "")
        if not key_field:
            raise _search_refusal(name, src.key_fields)
    services = ctx.services
    lookup = getattr(services, "connector_records", None)
    tenant_id = getattr(services, "tenant_id", None) or getattr(ctx.repo, "tenant_id", None)
    if lookup is None or not tenant_id:
        raise ToolError(f"source {name!r} is read live from a connected system, which cannot be reached in this run")
    try:
        answer = await lookup(tenant_id=str(tenant_id), connector_id=src.connector_id, entity=src.entity, key_field=key_field,
                              value=str(value).strip(), limit=limit + 1)
    except Exception:  # noqa: BLE001 - the model gets a plain reason; the transport's message can carry addresses
        answer = None
    if not isinstance(answer, dict):
        raise ToolError(f"source {name!r}: the connected system did not answer; try again later or send the document to review")
    if answer.get("error"):
        raise ToolError(f"source {name!r}: {str(answer['error'])[:300]}")
    rows = [r for r in (answer.get("records") or []) if isinstance(r, dict)]
    allowed = {norm(f) for f in src.fields}
    if allowed:
        rows = [{k: v for k, v in r.items() if norm(k) in allowed} for r in rows]
    # A record of a connected system has no EZOFIS id: its key (the PO Number, the Vendor Code) is its record_id, so the agent can name
    # the record it used, as for a form or a table.
    rows = [{"record_id": _connection_record_id(r, src.key_fields), **r} for r in rows]
    return rows[:limit], len(rows) > limit


def _connected_system(ctx: ToolContext, master: str) -> str:
    """The display name of the connected system a master is read from ("QuickBooks"), from the agent's connected-system tool."""
    for tool in getattr(ctx.definition, "connector_tools", None) or []:
        if getattr(tool, "master", None) == master:
            try:
                return tool.system_name
            except Exception:  # noqa: BLE001 - an unknown system: still say it was not an EZOFIS master
                break
    return "Connected system"


def _connection_record_id(row: dict[str, Any], key_fields: Any) -> Optional[str]:
    """The record_id of a record read from a connected system: its code (Vendor Code) before its name, else the first key field it has."""
    keys = sorted(key_fields or [], key=lambda k: 0 if "code" in norm(k) else 1)
    for k in keys:
        value = row.get(k)
        if value not in (None, "") and not isinstance(value, (list, dict)):
            return str(value).strip() or None
    return None


def _row_view(columns: list[dict[str, Any]], row_id: str, data: dict[str, Any]) -> dict[str, Any]:
    """One row as ``{label: value}`` with its ``record_id``; empty values are left out and list columns become rows under their labels."""
    out: dict[str, Any] = {"record_id": row_id}
    for column in columns:
        value = data.get(column["key"])
        if value in (None, "", []):
            continue
        if isinstance(value, list):
            labels = {c["key"]: c["label"] for c in column["columns"]}
            value = [{labels.get(k, k): v for k, v in line.items() if v not in (None, "")} if isinstance(line, dict) else line
                     for line in value[:MAX_GRID_ROWS]]
        out[column["label"]] = value
    return out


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

    read = (_connection_records if src.connector_id else _table_records if src.table_id
            else _agent_table_records if src.lookup_table else _form_records)
    ctx.searched_sources.add(name)
    records, more = await read(ctx, src, match, limit)
    result: dict[str, Any] = {"source": name, "found": bool(records), "count": len(records), "more": more, "records": records}
    if src.connector_id:  # where the records came from, for the result's "via QuickBooks" (ap_po_system)
        result["system"] = _connected_system(ctx, name)
    while records and len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
        records.pop()
        result.update(records=records, count=len(records), truncated=True, more=True)
    if not records and result.get("truncated"):
        raise ToolError(f"one entry of source {name!r} is larger than {MAX_RESULT_CHARS} characters; list fewer 'fields' in the definition")
    return result


PARAMETERS = {
    "type": "object",
    "properties": {
        "source": {"type": "string", "description": "Name of one of this agent's masters (see the definition's records)."},
        "match": {
            "type": "object",
            "description": "One to three fields of that master and the value each must equal (trimmed, case ignored), e.g. {\"PO Number\": \"4500123\"}.",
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
        "Find entries in one of this agent's masters (e.g. a PO master or a vendor list; a form, a table or a connected system) by exact "
        "field values. Returns the entries with the master's field labels (grid fields as rows), or found=false. Read only.",
        PARAMETERS,
        find_record,
        20,
    ),
]
