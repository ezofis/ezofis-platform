"""Tools over lookup tables (price books, code lists) that need NO embeddings:

* ``lookup_many``: exact rows for up to ``MAX_KEYS`` keys in one call (same matching as ``lookup``: case-insensitive,
  trimmed, alias codes resolve to their current row).
* ``search_table``: keyword search over the columns of a table (exact code > whole-field > whole-word > word prefix), with
  optional exact-match ``filters``. Deterministic: the same query gives the same order (ties by import order).

Both are read-only and tenant-scoped through ``ctx.repo`` like ``lookup``.
"""
from __future__ import annotations

import re
from typing import Any, Optional

from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_KEYS = 100
MAX_TOP_K = 20
_WORD = re.compile(r"[^\W_]+")
_SKIP_COLUMN_PREFIX = "_"


def _words(text: Any) -> list[str]:
    return _WORD.findall(str(text if text is not None else "").lower())


def _norm(text: Any) -> str:
    return " ".join(_words(text))


def _check_table(ctx: ToolContext, table: Any) -> Optional[int]:
    if table not in ctx.tables:
        raise ToolError(f"unknown table {table!r}; available: {sorted(ctx.tables)}")
    return ctx.tables[table]


async def lookup_many(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    table = args["table"]
    pin = _check_table(ctx, table)
    keys = args["keys"]
    if len(keys) > MAX_KEYS:
        raise ToolError(f"at most {MAX_KEYS} keys per call (got {len(keys)}); split the list")
    info = await ctx.repo.get_lookup_table(ctx.agent_id, table, pin)
    out, missing, seen = [], [], {}
    for key in keys:
        ident = repr(key)
        if ident in seen:  # the same key twice costs one query
            found = seen[ident]
        else:
            found = seen[ident] = await ctx.repo.lookup(ctx.agent_id, table, key, revision=pin)
        out.append({"key": key, "found": found is not None, "row": found["row"] if found else None})
        if found is None:
            missing.append(key)
    return {"table": table, "revision": info["revision"] if info else None,
            "key_columns": info["key_columns"] if info else None,
            "found_count": len(out) - len(missing), "missing": missing, "results": out}


def _visible(row: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in row.items() if not k.startswith(_SKIP_COLUMN_PREFIX)}


def _matches_filters(row: dict[str, Any], filters: dict[str, Any]) -> bool:
    for col, want in filters.items():
        have = _norm(row.get(col))
        wants = want if isinstance(want, list) else [want]
        if have not in {_norm(w) for w in wants}:
            return False
    return True


def score_row(row: dict[str, Any], query: str, q_words: list[str], key_columns: set[str], columns: Optional[list[str]]) -> tuple[float, int]:
    """(score, matched query words). Per query word the best match over the searched fields counts once:
    whole-field equality 3, whole word 1, word prefix (3+ letters) 0.5; fields that are key columns count double.
    Bonuses: the whole query equals a field +8 (+4 more for a key column: an exact code), the query is a phrase inside a
    field +2."""
    q_norm = " ".join(q_words)
    cols = columns or [c for c in row if not c.startswith(_SKIP_COLUMN_PREFIX)]
    best = [0.0] * len(q_words)
    bonus = 0.0
    for col in cols:
        val = row.get(col)
        if val is None or isinstance(val, (dict, list, bool)):
            continue
        f_norm = _norm(val)
        if not f_norm:
            continue
        w = 2.0 if col in key_columns else 1.0
        fwords = set(f_norm.split())
        if f_norm == q_norm:
            bonus = max(bonus, 8.0 + (4.0 if col in key_columns else 0.0))
        elif len(q_words) > 1 and q_norm in f_norm:
            bonus = max(bonus, 2.0)
        for i, qw in enumerate(q_words):
            if f_norm == qw:
                s = 3.0
            elif qw in fwords:
                s = 1.0
            elif len(qw) >= 3 and any(fw.startswith(qw) for fw in fwords):
                s = 0.5
            else:
                continue
            best[i] = max(best[i], s * w)
    matched = sum(1 for b in best if b)
    return (sum(best) + bonus if matched else 0.0), matched


async def search_table(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    table = args["table"]
    pin = _check_table(ctx, table)
    query = args["query"]
    q_words = _words(query)
    if not q_words:
        raise ToolError("query has no searchable words")
    top_k = min(int(args.get("top_k", 5)), MAX_TOP_K)
    filters = args.get("filters") or {}
    columns = args.get("columns") or None
    data = await ctx.repo.list_lookup_rows(ctx.agent_id, table, revision=pin)
    if data is None:
        raise ToolError(f"unknown table {table!r}")
    rows = [r for r in data["rows"] if "_alias_of" not in r]  # alias rows repeat their canonical row
    known = sorted({c for r in rows[:500] for c in r if not c.startswith(_SKIP_COLUMN_PREFIX)})
    for name in [*filters, *(columns or [])]:
        if name not in known:
            raise ToolError(f"table {table!r} has no column {name!r}; columns: {known}")
    key_cols = set(data["key_columns"] or [])
    scored = []
    for seq, row in enumerate(rows):
        if filters and not _matches_filters(row, filters):
            continue
        score, matched = score_row(row, query, q_words, key_cols, columns)
        if matched:
            scored.append((-score, seq, matched, row))
    scored.sort(key=lambda t: (t[0], t[1]))
    return {
        "table": table, "revision": data["revision"], "key_columns": data["key_columns"], "search": "keyword",
        "total_matches": len(scored),
        "results": [{"row": _visible(r), "score": round(-s, 2), "matched_words": m, "query_words": len(q_words)}
                    for s, _, m, r in scored[:top_k]],
    }


def _obj(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


TABLE_TOOLS: list[Tool] = [
    Tool("lookup_many",
         f"Exact row lookup for up to {MAX_KEYS} keys of a reference table (e.g. a price book) in one call. Per key: found and the row, "
         "or found=false; 'missing' lists the keys that have no row. Old (alias) codes resolve to the current row.",
         _obj({"table": {"type": "string"},
               "keys": {"type": "array", "minItems": 1, "maxItems": MAX_KEYS,
                        "items": {"anyOf": [{"type": "string"}, {"type": "number"}, {"type": "array"}]},
                        "description": "Key values (or lists of values for multi-column keys)."}}, ["table", "keys"]),
         lookup_many),
    Tool("search_table",
         "Keyword search over the columns of a reference table (no embeddings): finds rows by words in a description, code or any "
         "column. Optional 'filters' ({column: value or [values]}) keep only rows whose column equals the value exactly. Best "
         "matches first; check matched_words against query_words before relying on a row, and use 'lookup' for an exact code.",
         _obj({"table": {"type": "string"}, "query": {"type": "string"},
               "filters": {"type": "object", "description": "Exact (case-insensitive) column filters, value or list of values."},
               "columns": {"type": "array", "items": {"type": "string"}, "description": "Only search these columns (default: all)."},
               "top_k": {"type": "integer", "minimum": 1, "maximum": MAX_TOP_K}}, ["table", "query"]),
         search_table),
]
