"""Read-only access to the tenant's shared tables (Settings > Tables) for "Dynamic" tables linked to an agent.

The .NET API owns ``workflow.data_tables`` / ``data_table_rows``; this only reads them, from the run's tenant database, always filtered by the
run's tenant. Rows are read at the moment of the call and never copied into the agent. Table and column names are never put into SQL.
"""
from __future__ import annotations

import json
import uuid
from typing import Any, Optional

from fastapi import HTTPException

MAX_ROWS = 20
LINK_ROLES = ("staff", "tenant_admin")


def require_admin_for_new_links(before: Optional[dict[str, Any]], after: dict[str, Any], role: str) -> None:
    """Settings > Tables limits who sees a table and an agent run has no user, so only an administrator (who sees every table) may link one."""
    def linked(definition: Optional[dict[str, Any]]) -> set[tuple[str, bool]]:
        # Letting an agent change a table is as much a new right as linking it.
        links = (definition or {}).get("data_tables") or []
        ids = [(str(t.get("table_id") or "").lower(), bool(t.get("write"))) for t in links]
        masters = {(str(r.get("table_id")).lower(), False) for r in (definition or {}).get("records") or [] if r.get("table_id")}
        return {(i, False) for i, _ in ids} | {(i, True) for i, w in ids if w} | masters

    if role not in LINK_ROLES and linked(after) - linked(before):
        raise HTTPException(status_code=422, detail={"error": "invalid", "issues": [
            {"path": "data_tables", "message": "Only an administrator can link a table from Settings > Tables to an agent."}]})


def _json(value: Any, fallback: Any) -> Any:
    if value is None:
        return fallback
    return json.loads(value) if isinstance(value, str) else value


def _column(raw: dict[str, Any]) -> dict[str, Any]:
    column = {"key": raw["key"], "label": raw.get("label") or raw["key"], "type": raw.get("type")}
    return {**column, "required": True} if raw.get("required") else column


def _uuid(value: Any) -> Optional[str]:
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        return None


class DataTablesRepository:
    def __init__(self, repo: Any):
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.tenant_id = repo.tenant_id

    async def table(self, table_id: str) -> Optional[dict[str, Any]]:
        """``{id, name, by_hand, columns: [{key, label, type, columns}]}`` or None (not this tenant's, deleted, or the tenant has no tables yet).
        ``by_hand``: rows are typed in or imported, not read from another system. ``columns`` of a column: the inner columns of a list column
        (order lines), else empty. ``required`` is there only on a column that must have a value."""
        import asyncpg

        tid = _uuid(table_id)
        if tid is None:
            return None
        try:
            rec = await self._pool.fetchrow(
                "SELECT id, name, columns_json, source_type FROM workflow.data_tables WHERE id = $1::uuid AND tenant_id = $2::uuid AND is_deleted = false",
                tid, self.tenant_id)
        except (asyncpg.UndefinedTableError, asyncpg.InvalidSchemaNameError):
            return None
        if rec is None:
            return None
        columns = [{**_column(c), "columns": [_column(i) for i in c.get("columns") or []]} for c in _json(rec["columns_json"], [])]
        by_hand = str(rec.get("source_type") or "").upper() == "MANUAL"
        return {"id": str(rec["id"]), "name": rec["name"], "by_hand": by_hand, "columns": columns}

    async def highest_number(self, table_id: str, key: str, prefix: str) -> int:
        """The highest n among the values ``<prefix>n`` of a column; 0 when there is none."""
        found = await self._pool.fetchval(
            "SELECT max(substr(btrim(r.data ->> $3::text), length($4::text) + 1)::bigint) FROM workflow.data_table_rows r "
            "JOIN workflow.data_tables t ON t.id = r.table_id WHERE t.id = $1::uuid AND t.tenant_id = $2::uuid AND t.is_deleted = false "
            "AND CASE WHEN left(btrim(r.data ->> $3::text), length($4::text)) = $4::text "
            "THEN substr(btrim(r.data ->> $3::text), length($4::text) + 1) ~ '^[0-9]{1,15}$' ELSE false END",
            table_id, self.tenant_id, key, prefix)
        return int(found or 0)

    async def rows(self, table_id: str, match: list[tuple[str, str]], text: Optional[str], limit: int) -> list[dict[str, Any]]:
        """The values of ``find``'s rows."""
        return [data for _, data in await self.find(table_id, match, text, limit)]

    async def find(self, table_id: str, match: list[tuple[str, str]], text: Optional[str], limit: int) -> list[tuple[str, dict[str, Any]]]:
        """Up to ``limit`` + 1 rows as (row id, values), so the caller knows there are more. ``match``: (column key, value), exact, trimmed,
        case ignored. ``text``: a word or phrase found in any value."""
        args: list[Any] = [table_id, self.tenant_id]
        where = ["t.id = $1::uuid", "t.tenant_id = $2::uuid", "t.is_deleted = false"]
        for key, value in match:
            args += [key, value]
            where.append(f"lower(btrim(r.data ->> ${len(args) - 1}::text)) = lower(btrim(${len(args)}::text))")
        if text:
            args.append("%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%")
            where.append(f"EXISTS (SELECT 1 FROM jsonb_each_text(r.data) v WHERE v.value ILIKE ${len(args)})")
        args.append(limit + 1)
        found = await self._pool.fetch(
            "SELECT r.id, r.data FROM workflow.data_table_rows r JOIN workflow.data_tables t ON t.id = r.table_id WHERE "
            + " AND ".join(where) + f" ORDER BY r.created_at_utc, r.id LIMIT ${len(args)}", *args)
        return [(str(r["id"]), _json(r["data"], {})) for r in found]

    async def search(self, table_id: str, keys: list[str], words: list[str], limit: int) -> list[tuple[str, dict[str, Any]]]:
        """Up to ``limit`` rows that have at least one of ``words`` in one of the columns ``keys``; the rows with the most words first."""
        patterns = ["%" + w.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%" for w in words]
        found = await self._pool.fetch(
            "SELECT id, data FROM (SELECT r.id, r.data, r.created_at_utc, (SELECT count(*) FROM unnest($4::text[]) w WHERE EXISTS "
            "(SELECT 1 FROM unnest($3::text[]) k WHERE r.data ->> k ILIKE w)) AS hits FROM workflow.data_table_rows r "
            "JOIN workflow.data_tables t ON t.id = r.table_id WHERE t.id = $1::uuid AND t.tenant_id = $2::uuid AND t.is_deleted = false) x "
            "WHERE hits > 0 ORDER BY hits DESC, created_at_utc, id LIMIT $5", table_id, self.tenant_id, keys, patterns, limit)
        return [(str(r["id"]), _json(r["data"], {})) for r in found]
