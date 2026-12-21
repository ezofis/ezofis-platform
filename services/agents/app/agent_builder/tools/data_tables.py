"""Tools for "Dynamic" tables, the shared tables of Settings > Tables linked to the agent under ``data_tables``. ``find_rows`` reads the rows
as they are at the moment of the call. ``change_rows`` saves nothing: it records additions and updates, which the platform applies after a
run that passes. The model can name only the linked tables."""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.store.data_tables_repo import MAX_ROWS, DataTablesRepository
from app.agent_builder.store.records_repo import MAX_MATCH_FIELDS, norm
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_RESULT_CHARS = 12000
MAX_CHANGES = 20  # row changes one run may ask for
MAX_VALUE_CHARS = 4000
DEFAULT_LIMIT = 10


async def find_rows(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    links = {t.name: t for t in (ctx.definition.data_tables or [])}
    name = str(args.get("table") or "").strip()
    link = links.get(name)
    if link is None:
        raise ToolError(f"unknown table {name!r}; this agent may read: {sorted(links)}")
    match = args.get("match") or {}
    if not isinstance(match, dict) or len(match) > MAX_MATCH_FIELDS:
        raise ToolError(f"match must be an object with at most {MAX_MATCH_FIELDS} columns and the value each must equal")
    text = str(args.get("text") or "").strip() or None
    limit = args.get("limit", DEFAULT_LIMIT)
    limit = limit if isinstance(limit, int) and not isinstance(limit, bool) else DEFAULT_LIMIT
    limit = max(1, min(limit, MAX_ROWS))

    repo = getattr(ctx.repo, "data_tables_repository", None) or DataTablesRepository(ctx.repo)
    table = await repo.table(link.table_id)
    if table is None:
        raise ToolError(f"table {name!r} no longer exists in Settings > Tables")
    columns = {norm(c["label"]): c for c in table["columns"]}
    columns.update({norm(c["key"]): c for c in table["columns"]})
    pairs = []
    for column, value in match.items():
        found = columns.get(norm(column))
        if found is None:
            raise ToolError(f"table {name!r} has no column {column!r}; its columns are: {[c['label'] for c in table['columns']][:40]}")
        if isinstance(value, (dict, list)) or value is None or str(value).strip() == "":
            raise ToolError(f"match[{column!r}] must be a single value")
        pairs.append((found["key"], str(value).lower() if isinstance(value, bool) else str(value)))

    rows = await repo.rows(table["id"], pairs, text, limit)
    labels = {c["key"]: c["label"] for c in table["columns"]}
    out = [{labels[k]: v for k, v in r.items() if k in labels} for r in rows[:limit]]
    result: dict[str, Any] = {"table": name, "columns": [c["label"] for c in table["columns"]], "found": bool(out), "count": len(out),
                              "more": len(rows) > limit, "rows": out}
    while out and len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
        out.pop()
        result.update(rows=out, count=len(out), truncated=True, more=True)
    if not out and result.get("truncated"):
        raise ToolError(f"one row of table {name!r} is too large to read")
    return result


CHANGE_TOOLS = ("change_rows", "add_record")  # tools whose answer lists the row changes under ``recorded``


def proposed_changes(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The row changes a run asked for, from its trace. A later request for the same row replaces the earlier one."""
    found: dict[tuple[str, str], dict[str, Any]] = {}
    for step in steps:
        response = step.get("response") or {}
        if step.get("kind") == "tool_call" and (step.get("request") or {}).get("name") in CHANGE_TOOLS and response.get("ok"):
            for change in response.get("recorded") or []:
                found[(change["table_id"], norm(change["key_value"]))] = change
    return list(found.values())[:MAX_CHANGES]


async def change_rows(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """Records the changes; nothing is saved here. The platform applies them after a workflow run passes its checks."""
    links = {t.name: t for t in (ctx.definition.data_tables or []) if t.write}
    name = str(args.get("table") or "").strip()
    link = links.get(name)
    if link is None:
        raise ToolError(f"unknown table {name!r}; this agent may change: {sorted(links)}")
    changes = args.get("changes")
    if not isinstance(changes, list) or not 0 < len(changes) <= MAX_CHANGES:
        raise ToolError(f"changes must be a list of 1 to {MAX_CHANGES} rows")
    repo = getattr(ctx.repo, "data_tables_repository", None) or DataTablesRepository(ctx.repo)
    table = await repo.table(link.table_id)
    if table is None:
        raise ToolError(f"table {name!r} no longer exists in Settings > Tables")
    columns = {norm(c["label"]): c for c in table["columns"]}
    columns.update({norm(c["key"]): c for c in table["columns"]})
    key = next((c for c in table["columns"] if c["key"] == link.write.key), None)
    if key is None:
        raise ToolError(f"table {name!r} no longer has its key column")

    recorded = []
    for change in changes:
        if not isinstance(change, dict) or change.get("action") not in ("add", "update") or not isinstance(change.get("values"), dict):
            raise ToolError("each change is {action: 'add' or 'update', values: {column: value}}; rows are never deleted")
        values: dict[str, str] = {}
        for column, value in change["values"].items():
            found = columns.get(norm(column))
            if found is None:
                raise ToolError(f"table {name!r} has no column {column!r}; its columns are: {[c['label'] for c in table['columns']][:40]}")
            if isinstance(value, (dict, list)):
                raise ToolError(f"values[{column!r}] must be a single value")
            text = "" if value is None else str(value).lower() if isinstance(value, bool) else str(value)
            if len(text) > MAX_VALUE_CHARS:
                raise ToolError(f"values[{column!r}] is too long")
            values[found["key"]] = text
        key_value = values.get(key["key"], "").strip()
        if not key_value:
            raise ToolError(f"every change needs a value for the key column {key['label']!r}")
        recorded.append({"table_id": table["id"], "table": name, "action": change["action"], "key": key["key"], "key_value": key_value,
                         "values": values})
    return {"recorded": recorded, "saved": False,
            "note": "Recorded. Nothing is saved yet: the changes are applied after a published agent finishes in a workflow and its checks pass."}


CHANGE_PARAMETERS = {
    "type": "object",
    "properties": {
        "table": {"type": "string", "description": "Name of a shared table this agent may change."},
        "changes": {"type": "array", "minItems": 1, "maxItems": MAX_CHANGES, "items": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["add", "update"]},
                "values": {"type": "object", "description": "Column and value, including the key column. An update changes only these.",
                           "additionalProperties": {"anyOf": [{"type": "string"}, {"type": "number"}, {"type": "boolean"}, {"type": "null"}]}},
            },
            "required": ["action", "values"], "additionalProperties": False}},
    },
    "required": ["table", "changes"],
    "additionalProperties": False,
}

PARAMETERS = {
    "type": "object",
    "properties": {
        "table": {"type": "string", "description": "Name of one of this agent's shared tables."},
        "match": {"type": "object", "description": "Columns and the value each must equal (trimmed, case ignored).",
                  "maxProperties": MAX_MATCH_FIELDS, "additionalProperties": {"anyOf": [{"type": "string"}, {"type": "number"}, {"type": "boolean"}]}},
        "text": {"type": "string", "description": "A word or phrase to find in any column."},
        "limit": {"type": "integer", "minimum": 1, "maximum": MAX_ROWS},
    },
    "required": ["table"],
    "additionalProperties": False,
}

DATA_TABLE_TOOLS = [
    Tool("find_rows", "Read rows of one of this agent's shared tables, by exact column values, by a word in any column, or the first rows. "
         "Returns the column names and the rows, as the table is now. Read only.", PARAMETERS, find_rows, 20),
    Tool("change_rows", "Ask to add or update rows of a shared table, found by its key column. Nothing is saved during the run: the changes "
         "are applied afterwards if the run passes its checks. Rows are never deleted.", CHANGE_PARAMETERS, change_rows, 20),
]
