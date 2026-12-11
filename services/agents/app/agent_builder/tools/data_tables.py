"""``find_rows``: read a "Dynamic" table, a shared table of Settings > Tables linked to the agent under ``data_tables``. Read only; the rows
are the ones in the table at the moment of the call. The model can name only the linked tables."""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.store.data_tables_repo import MAX_ROWS, DataTablesRepository
from app.agent_builder.store.records_repo import MAX_MATCH_FIELDS, norm
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_RESULT_CHARS = 12000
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
]
