"""``add_record``: in a sandbox workspace, ask to add an entry the agent did not find in a master kept in a table of Settings > Tables.

A new sandbox has no purchase orders, so every invoice would end as "PO not found". A master with ``sandbox_add`` lets the agent record the
missing entry from the document and go on with it. The tool is offered only when the run is in a sandbox and the workflow keeps that master in
a table (``overrides.resolve_sandbox_records``); no other run sees it. Nothing is saved here: like ``change_rows`` it records the row, and the
platform adds it after a workflow run that passes its checks (and checks again that the workspace is a sandbox).
"""
from __future__ import annotations

import json
import math
from datetime import date
from typing import Any

from app.agent_builder.store.data_tables_repo import DataTablesRepository
from app.agent_builder.store.records_repo import norm
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

NEW_RECORD_ID = "new"
MAX_VALUE_CHARS = 4000
MAX_LINES = 200
NUMBER_TYPES = ("NUMBER", "CURRENCY")


def _scalar(label: str, kind: Any, value: Any) -> str:
    """The value as the text the platform saves; refused here when the column could not hold it, so the run does not count on a row that fails."""
    if isinstance(value, (dict, list)):
        raise ToolError(f"values[{label!r}] must be a single value")
    if value is None:
        return ""
    if isinstance(value, bool):
        return str(value).lower()
    text = str(value).strip()
    if len(text) > MAX_VALUE_CHARS:
        raise ToolError(f"values[{label!r}] is too long")
    if text and kind in NUMBER_TYPES:
        try:
            ok = math.isfinite(float(text))
        except ValueError:
            ok = False
        if not ok:
            raise ToolError(f"values[{label!r}] must be a plain number (1250.5), without currency signs or thousands separators")
    if text and kind == "DATE":
        try:
            date.fromisoformat(text)
        except ValueError:
            raise ToolError(f"values[{label!r}] must be a date as YYYY-MM-DD; leave it out when you cannot tell the date") from None
    return text


def _lines(column: dict[str, Any], value: Any) -> list[dict[str, str]]:
    """The rows of a list column (order lines), under the column's own keys."""
    label = column["label"]
    if not isinstance(value, list) or len(value) > MAX_LINES:
        raise ToolError(f"values[{label!r}] must be a list of at most {MAX_LINES} rows")
    inner = _by_name(column["columns"])
    rows = []
    for line in value:
        if not isinstance(line, dict):
            raise ToolError(f"each row of values[{label!r}] must be an object of column and value")
        row = {}
        for name, cell in line.items():
            found = inner.get(norm(name))
            if inner and found is None:
                raise ToolError(f"{label!r} has no column {name!r}; its columns are: {[c['label'] for c in column['columns']]}")
            text = _scalar(f"{label}.{name}", found["type"] if found else None, cell)
            if text:
                row[found["key"] if found else str(name)] = text
        if row:
            rows.append(row)
    return rows


def _by_name(columns: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Columns by key and by label; the label wins."""
    return {**{norm(c["key"]): c for c in columns}, **{norm(c["label"]): c for c in columns}}


async def add_record(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    sources = {s.name: s for s in (ctx.definition.records or []) if s.sandbox_add and s.table_id}
    name = str(args.get("source") or "").strip()
    src = sources.get(name)
    if src is None:
        raise ToolError(f"entries cannot be added to {name!r}; this agent may add to: {sorted(sources)}")
    given = args.get("values")
    if not isinstance(given, dict) or not given:
        raise ToolError("values must be an object of column and value")

    repo = getattr(ctx.repo, "data_tables_repository", None) or DataTablesRepository(ctx.repo)
    table = await repo.table(src.table_id)
    if table is None:
        raise ToolError(f"source {name!r}: the table no longer exists in Settings > Tables")
    if not table["by_hand"]:
        raise ToolError(f"source {name!r} is filled from another system, so entries cannot be added to it; report the entry as not found")
    columns = _by_name(table["columns"])
    key = next((columns[norm(k)] for k in src.sandbox_add.key if norm(k) in columns and columns[norm(k)]["type"] != "TABLE"), None)
    if key is None:
        raise ToolError(f"source {name!r} has none of the key columns {src.sandbox_add.key}; report the entry as not found")

    values: dict[str, str] = {}
    for column_name, value in given.items():
        column = columns.get(norm(column_name))
        if column is None:
            raise ToolError(f"source {name!r} has no field {column_name!r}; its fields are: {[c['label'] for c in table['columns']][:40]}")
        if column["type"] == "TABLE":
            rows = _lines(column, value)
            text = json.dumps(rows, ensure_ascii=False) if rows else ""
        else:
            text = _scalar(column["label"], column["type"], value)
        if text:
            values[column["key"]] = text

    generated = key["key"] not in values
    if generated:
        prefix = src.sandbox_add.auto_prefix
        if not prefix:
            raise ToolError(f"give a value for {key['label']!r}")
        values[key["key"]] = f"{prefix}{await repo.highest_number(table['id'], key['key'], prefix) + 1:04d}"
    key_value = values[key["key"]]
    if await repo.find(table["id"], [(key["key"], key_value)], None, 1):
        raise ToolError(f"{name!r} already has an entry with {key['label']} {key_value!r}; read it with find_record")
    missing = [c["label"] for c in table["columns"] if c.get("required") and c["key"] not in values]
    if missing:
        raise ToolError(f"source {name!r} also needs {missing}. Give them only when the document shows them; otherwise report the entry as not found")

    return {"added": True, "source": name, "key_field": key["label"], "key_value": key_value, "generated": generated, "record_id": NEW_RECORD_ID,
            "recorded": [{"table_id": table["id"], "table": name, "action": "add", "key": key["key"], "key_value": key_value, "values": values}],
            "note": "The entry will be saved when the run finishes and passes its checks. Go on as if find_record had returned it."}


_CELL = [{"type": "string"}, {"type": "number"}, {"type": "boolean"}, {"type": "null"}]

PARAMETERS = {
    "type": "object",
    "properties": {
        "source": {"type": "string", "description": "Name of the master to add the missing entry to."},
        "values": {
            "type": "object",
            "description": "The master's own field names and their values. A list field (order lines) takes a list of rows.",
            "minProperties": 1,
            "additionalProperties": {"anyOf": [*_CELL, {"type": "array", "maxItems": MAX_LINES, "items": {
                "type": "object", "additionalProperties": {"anyOf": _CELL}}}]},
        },
    },
    "required": ["source", "values"],
    "additionalProperties": False,
}

ADD_RECORD_TOOLS = [
    Tool("add_record", "Sandbox only: add one entry that find_record did not find to one of this agent's masters, from the document. "
         "It is saved after the run passes its checks.", PARAMETERS, add_record, 20),
]
