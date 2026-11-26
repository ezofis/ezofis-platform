"""Read-only access to the tenant's own master forms for the ``find_record`` tool.

A master form (a PO master, a vendor list...) is a form of the tenant: its definition is a ``dbo."wForm"`` row, its fields are
``dbo.wformcontrol`` rows (label ``name``, stored ``columnName``, grid key ``jsonId``) and its entries live in ``dbo.ezfb_<token>_items``,
one column per field, where ``<token>`` is the first 8 hex digits of the form id. A grid field (PO lines) is stored as JSON whose keys are the
grid columns' ``jsonId``.

Same tenant binding as the other repositories of this package: the pool of the run's tenant database, and the ``wForm`` row must belong to
the run's tenant. Only SELECTs; a value is always a bound parameter and a table or column name is always quoted from the catalog, never from
the model's text. Nothing here knows a business or a form by name.
"""
from __future__ import annotations

import datetime as _dt
import decimal
import json
import re
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from app.agent_builder.store.repo import AgentBuilderRepository

MAX_MATCH_FIELDS = 3
MAX_RECORDS = 20
MAX_GRID_ROWS = 200

# Bookkeeping columns of an entries table that are not fields of the form.
_SYSTEM_COLUMNS = frozenset({
    "id", "item_id", "itemid", "is_deleted", "isdeleted", "tenant_id", "tenantid", "form_id", "formid", "created_at", "createdat",
    "created_by", "createdby", "modified_at", "modifiedat", "modified_by", "modifiedby", "updated_at", "updatedat", "updated_by",
    "updatedby", "deleted_at", "deletedat", "deleted_by", "deletedby", "created_on", "modified_on",
})
_HEX8 = re.compile(r"^[0-9a-f]{8}")


class RecordSourceError(LookupError):
    """The master form cannot be used (not found, two forms with that name, no entries table...). ``str(exc)`` is safe to show."""


def norm(value: Any) -> str:
    """Compare field names the way people write them: case, spaces and punctuation ignored (``PO Number`` = ``po_number``)."""
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


def _quote(ident: str) -> str:
    return '"' + str(ident).replace('"', '""') + '"'


def _tenant_key(value: Any) -> str:
    return str(value or "").replace("-", "").strip().lower()


def entries_table_name(form_id: str) -> Optional[str]:
    raw = str(form_id or "").strip().lower()
    if raw.isdigit():
        return f"ezfb_{int(raw)}_items"
    compact = raw.replace("-", "")
    return f"ezfb_{compact[:8]}_items" if _HEX8.match(compact) else None


def _is_child(parent_id: Any) -> bool:
    """``wFormControl."parentId"``: 0 (or empty) for a top-level field, the grid control's id for a column of a grid."""
    text = str(parent_id if parent_id is not None else "").strip().lower()
    return text not in ("", "0", "none", "null", "00000000-0000-0000-0000-000000000000")


def json_safe(value: Any) -> Any:
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, decimal.Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if isinstance(value, (_dt.datetime, _dt.date, _dt.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray, memoryview)):
        return None
    return value


@dataclass
class FormField:
    label: str
    column: Optional[str]  # the column of the entries table, when the field has one
    json_id: str = ""


@dataclass
class MasterForm:
    form_id: str
    name: str
    schema: str
    table: str
    fields: list[FormField]
    columns: list[str]
    grid_labels: dict[str, str] = field(default_factory=dict)  # jsonId -> label, for grid cells

    def field_for(self, wanted: str) -> Optional[FormField]:
        key = norm(wanted)
        if not key:
            return None
        for f in self.fields:
            if norm(f.label) == key:
                return f
        for f in self.fields:
            if f.column and norm(f.column) == key:
                return f
        return None


class RecordsRepository:
    def __init__(self, repo: AgentBuilderRepository):
        self.tenant_id = repo.tenant_id
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding

    # ------------------------------------------------------------------ the form
    async def resolve_form(self, *, form: Optional[str] = None, form_id: Optional[str] = None) -> MasterForm:
        row = await self._form_row(form=form, form_id=form_id)
        fid, name = str(row["id"]), str(row["name"] or "")
        controls = await self._controls(fid)
        loc = await self._entries_table(fid)
        if loc is None:
            raise RecordSourceError(f"the master form {name!r} has no entries yet")
        schema, table = loc
        cols = [str(r["column_name"]) for r in await self._pool.fetch(
            "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position",
            schema, table,
        )]
        by_norm = {norm(c): c for c in cols}
        fields: list[FormField] = []
        grid: dict[str, str] = {}
        for c in controls or []:
            label = str(c["name"] or "").strip()
            json_id = str(c["json_id"] or "").strip()
            if not label:
                continue
            if _is_child(c.get("parent_id")):
                # A column of a grid field (PO lines): its values live only inside the grid's JSON, keyed by jsonId, even when the entries
                # table happens to have a column with the same name.
                if json_id:
                    grid[json_id] = label
                continue
            column = by_norm.get(norm(c["column_name"])) or by_norm.get(norm(label)) or (by_norm.get(norm(json_id)) if json_id else None)
            if column is None:
                if json_id:
                    grid[json_id] = label  # no column and no parent known: most likely a grid column
                continue
            fields.append(FormField(label=label, column=column, json_id=json_id))
        if not fields:
            # No field definitions found: fall back to the table's own columns (labels = column names), still without bookkeeping columns.
            fields = [FormField(label=c, column=c) for c in cols if norm(c) not in {norm(s) for s in _SYSTEM_COLUMNS}]
        return MasterForm(form_id=fid, name=name, schema=schema, table=table, fields=fields, columns=cols, grid_labels=grid)

    async def _form_row(self, *, form: Optional[str], form_id: Optional[str]) -> dict[str, Any]:
        if form_id:
            rows = await self._pool.fetch(
                'SELECT id, name, "tenantId" AS tenant_id FROM dbo."wForm" WHERE lower(CAST(id AS text)) = lower($1) '
                'AND COALESCE("isDeleted", false) = false',
                str(form_id).strip(),
            )
        else:
            rows = await self._pool.fetch(
                'SELECT id, name, "tenantId" AS tenant_id FROM dbo."wForm" WHERE lower(btrim(name)) = lower(btrim($1)) '
                'AND COALESCE("isDeleted", false) = false',
                str(form or "").strip(),
            )
        mine = [dict(r) for r in rows or [] if r["tenant_id"] is None or _tenant_key(r["tenant_id"]) == _tenant_key(self.tenant_id)]
        label = form_id or form
        if not mine:
            raise RecordSourceError(f"the master form {label!r} was not found")
        if len(mine) > 1:
            raise RecordSourceError(f"there are {len(mine)} forms named {label!r}; use form_id instead")
        return mine[0]

    async def _controls(self, form_id: str) -> list[Any]:
        """The form's fields, read the way the API reads them (``dbo."wFormControl"``, see ``AgentFormWriter``). ``columnName`` is added by the API
        on first use, so an older tenant may not have it yet; a very old database has an all-lowercase copy of the table."""
        queries = (
            'SELECT name, "columnName" AS column_name, "jsonId" AS json_id, CAST("parentId" AS text) AS parent_id FROM dbo."wFormControl" '
            'WHERE lower(CAST("wFormId" AS text)) = lower($1) AND COALESCE("isDeleted", false) = false ORDER BY "parentId", id',
            'SELECT name, NULL AS column_name, "jsonId" AS json_id, CAST("parentId" AS text) AS parent_id FROM dbo."wFormControl" '
            'WHERE lower(CAST("wFormId" AS text)) = lower($1) AND COALESCE("isDeleted", false) = false ORDER BY "parentId", id',
            "SELECT name, columnname AS column_name, jsonid AS json_id, CAST(parentid AS text) AS parent_id FROM wformcontrol "
            "WHERE lower(CAST(wformid AS text)) = lower($1) AND COALESCE(CAST(isdeleted AS int), 0) = 0",
        )
        last: Optional[Exception] = None
        answered = False
        for sql in queries:
            try:
                rows = await self._pool.fetch(sql, form_id)
            except Exception as exc:  # noqa: BLE001 - the other spelling may exist; reported below if neither does
                last = exc
                continue
            answered = True
            if rows:
                return list(rows)
        if not answered and last is not None:
            raise RecordSourceError("the fields of the master form could not be read") from last
        return []

    async def _entries_table(self, form_id: str) -> Optional[tuple[str, str]]:
        name = entries_table_name(form_id)
        if not name:
            return None
        row = await self._pool.fetchrow(
            "SELECT table_schema, table_name FROM information_schema.tables WHERE lower(table_name) = lower($1) AND table_type = 'BASE TABLE' "
            "AND table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY CASE WHEN table_schema = 'dbo' THEN 0 ELSE 1 END LIMIT 1",
            name,
        )
        return (str(row["table_schema"]), str(row["table_name"])) if row is not None else None

    # ------------------------------------------------------------------ the entries
    async def find(self, master: MasterForm, match: list[tuple[FormField, str]], *, limit: int) -> list[dict[str, Any]]:
        """Entries whose fields equal the given values (trimmed, case ignored), at most ``limit`` (+1 to tell the caller there are more)."""
        if not match:
            raise ValueError("match is empty")
        where = [f"lower(btrim(CAST({_quote(f.column)} AS text))) = lower(btrim(${i}))" for i, (f, _) in enumerate(match, start=1)]
        deleted = next((c for c in master.columns if norm(c) == "isdeleted"), None)
        if deleted:
            where.append(f"COALESCE(CAST({_quote(deleted)} AS text), 'false') NOT IN ('true', 't', '1')")
        sql = (f"SELECT * FROM {_quote(master.schema)}.{_quote(master.table)} WHERE {' AND '.join(where)} "
               f"LIMIT {int(max(1, min(limit, MAX_RECORDS))) + 1}")
        return [dict(r) for r in await self._pool.fetch(sql, *(str(v) for _, v in match))]


def record_view(master: MasterForm, row: dict[str, Any], allowed: Optional[set[str]] = None) -> dict[str, Any]:
    """One entry as ``{label: value}`` with only the form's fields (``allowed``: normalised labels to keep). Grid JSON is decoded and its
    cells renamed from ``jsonId`` to the grid columns' labels."""
    out: dict[str, Any] = {}
    record_id = next((row[c] for c in ("item_id", "itemid", "id") if c in row and row[c] not in (None, "")), None)
    if record_id is not None:
        out["record_id"] = json_safe(record_id)
    for f in master.fields:
        if allowed is not None and norm(f.label) not in allowed:
            continue
        value = row.get(f.column) if f.column else None
        if value in (None, ""):
            continue
        out[f.label] = _decode_grid(value, master.grid_labels) if isinstance(value, str) else json_safe(value)
    return out


def _decode_grid(text: str, labels: dict[str, str]) -> Any:
    s = text.strip()
    if not (s.startswith("[") and s.endswith("]")):
        return text
    try:
        rows = json.loads(s)
    except (TypeError, ValueError):
        return text
    if not isinstance(rows, list):
        return text
    out = []
    for r in rows[:MAX_GRID_ROWS]:
        if isinstance(r, dict):
            out.append({labels.get(str(k), str(k)): json_safe(v) for k, v in r.items() if v not in (None, "")})
        else:
            out.append(json_safe(r))
    return out
