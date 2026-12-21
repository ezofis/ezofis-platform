"""``search_records``: find entries of a master by words, when the exact value is not known (the GL account for "Printer paper").

``find_record`` needs an exact field value. A master marked ``text_search`` can also be searched by words, and only when the workflow
keeps it in a table of Settings > Tables. Read only, same tenant only, no model inside.

A short list comes back whole (``complete: true``), so the model can judge by meaning and not only by matching words. From a longer one
it gets the entries that hold at least one of the words, best first. Values are text ("6100"), as the checks compare them with the answer.
"""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.store.data_tables_repo import DataTablesRepository
from app.agent_builder.store.records_repo import norm
from app.agent_builder.tools.base import Tool, ToolContext, ToolError
from app.agent_builder.tools.records import MAX_RESULT_CHARS

MAX_ENTRIES = 150
MAX_WORDS = 40
MAX_WORD_CHARS = 60


def _text(value: Any) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, list):
        return ", ".join(_text(v) for v in value)
    return str(value).strip()


def _entry(columns: list[dict[str, Any]], row_id: str, data: dict[str, Any]) -> dict[str, str]:
    values = {c["label"]: _text(data[c["key"]]) for c in columns if data.get(c["key"]) not in (None, "", [])}
    return {**values, "record_id": row_id}


def _size(value: Any) -> int:
    return len(json.dumps(value, ensure_ascii=False))


def _words(raw: Any) -> list[str]:
    words = [str(w).strip()[:MAX_WORD_CHARS] for w in raw if isinstance(w, (str, int, float)) and str(w).strip()] if isinstance(raw, list) else []
    if not words:
        raise ToolError('words must list the words to look for, e.g. ["paper", "stationery", "office"]')
    return list(dict.fromkeys(words))[:MAX_WORDS]


async def search_records(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    sources = {s.name: s for s in (ctx.definition.records or []) if s.text_search and s.table_id}
    name = str(args.get("source") or "").strip()
    src = sources.get(name)
    if src is None:
        raise ToolError(f"unknown source {name!r}; this tool may search: {sorted(sources)}")
    words = _words(args.get("words"))

    repo = getattr(ctx.repo, "data_tables_repository", None) or DataTablesRepository(ctx.repo)
    table = await repo.table(src.table_id)
    if table is None:  # an answer, not an error: a deleted list must not stop the rest of the agent's work
        return {"source": name, "found": False, "count": 0, "complete": True, "records": [],
                "note": "The table no longer exists in Settings > Tables. Go on without it."}
    allowed = {norm(f) for f in src.fields} or None
    columns = [c for c in table["columns"] if c["type"] != "TABLE" and (allowed is None or norm(c["label"]) in allowed)]

    rows = await repo.find(table["id"], [], None, MAX_ENTRIES)
    records = [_entry(columns, row_id, data) for row_id, data in rows]
    complete = len(rows) <= MAX_ENTRIES and _size(records) <= MAX_RESULT_CHARS
    if not complete:
        rows = await repo.search(table["id"], [c["key"] for c in columns], words, MAX_ENTRIES)
        records = [_entry(columns, row_id, data) for row_id, data in rows]
        while len(records) > 1 and _size(records) > MAX_RESULT_CHARS:
            records.pop()
    return {"source": name, "found": bool(records), "count": len(records), "complete": complete, "records": records}


PARAMETERS = {
    "type": "object",
    "properties": {
        "source": {"type": "string", "description": "Name of the master to search (see the definition's records)."},
        "words": {
            "type": "array", "items": {"type": "string", "maxLength": MAX_WORD_CHARS}, "minItems": 1, "maxItems": MAX_WORDS,
            "description": "Single words to look for in any field; an entry that has at least one is returned. Add synonyms and the "
                           "broader term, for everything you look for in one call.",
        },
    },
    "required": ["source", "words"],
    "additionalProperties": False,
}

SEARCH_RECORD_TOOLS = [
    Tool(
        "search_records",
        "Find entries in one of this agent's masters by words, when you do not know the exact value. complete=true: these are all the "
        "entries of the master, so do not search it again. Read only.",
        PARAMETERS,
        search_records,
        20,
    ),
]
