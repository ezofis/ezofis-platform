"""Structured workflow/form records for questions that filter, count or total.

Keyword search (sql_search.py) finds text. It cannot answer "how many invoices
are due in 12 days?". This module reads the tenant's form tables
(`ezfb_*_items`: Accounts Payable invoices, requests, any workflow form),
labels the columns with the form's own field names, then filters and
aggregates in code. The model never writes SQL and never does the arithmetic.

Generic on purpose: nothing here knows about invoices. A field is found by
the words in its label ("Due Date", "Supplier", "Invoice Amount"), so any
agent can reuse `query_records` for any form.
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, Optional

from app.data_import.ident import quote_ident
from app.global_search.doc_text import document_metadata, is_primary_items_table
from app.global_search.schema import (
    fetch_columns,
    find_items_tables,
    find_table,
    pick_deleted_column,
    pick_id_column,
    pick_name_column,
    qualified,
    row_get,
)
from app.global_search.sql_search import (
    REPO_TABLES,
    WORKFLOW_TABLES,
    _find_tables_by_prefixes,
    _lookup_form_meta,
    _lookup_instance_meta,
    _lookup_name,
    _lookup_workflow_id_by_suffix,
    _table_suffix,
    find_ezfb_tables,
)

logger = logging.getLogger("orchestrator.global_search.records")

DEFAULT_TABLE_LIMIT = 80  # a tenant with many workflows has many form tables
DEFAULT_ROW_CAP = 500

_EZFB_RE = re.compile(r"^ezfb_(.+)_items$", re.I)
_SYSTEM_COLUMNS = frozenset(
    {
        "item_id", "id", "created_at", "modified_at", "created_by", "modified_by",
        "is_deleted", "isdeleted", "today_task", "is_marked", "tenant_id", "tenantid",
    }
)

# Words that identify a semantic field in a column / form label.
_FIELD_WORDS: dict[str, tuple[str, ...]] = {
    "due_date": ("due date", "duedate", "due_date", "payment due", "due on", "due"),
    "amount": ("invoice amount", "total amount", "grand total", "amount", "total"),
    "vendor": ("supplier name", "vendor name", "supplier", "vendor", "customer name", "customer"),
    "status": ("status", "stage", "state"),
    "number": ("invoice no", "invoice number", "request no", "reference number", "reference_number", "po number"),
}

FILTER_FIELDS = frozenset({"due_date", "status", "vendor", "amount", "text", "workflow"})
FILTER_OPS = frozenset(
    {
        "any", "in_days", "within_days", "overdue", "on_or_before", "on_or_after",
        "eq", "contains", "gt", "lt",
    }
)


@dataclass(frozen=True)
class RecordFilter:
    field: str
    op: str
    value: str = ""

    def valid(self) -> bool:
        return self.field in FILTER_FIELDS and self.op in FILTER_OPS


@dataclass
class FormRecord:
    form: str
    record_id: str
    fields: dict[str, Any]
    number: str = ""
    vendor: str = ""
    status: str = ""
    amount: Optional[Decimal] = None
    due_date: Optional[date] = None
    link: dict[str, Any] = field(default_factory=dict)
    status_label: str = ""
    workflow: str = ""  # set for workflow requests (tickets)
    suffix: str = ""  # workflow table suffix (requests only)
    search_text: str = ""  # every value on the request's form, for text and vendor filters

    def details(self, limit: int = 40) -> dict[str, str]:
        """A few labelled fields so the answer can speak to dates, terms, etc."""
        out: dict[str, str] = {}
        for label, value in self.fields.items():
            if value in (None, "") or isinstance(value, (bytes, bytearray, dict, list)):
                continue
            out[str(label)] = str(value)[:80]
            if len(out) >= limit:
                break
        return out

    def created_sort(self) -> str:
        return str(self.fields.get("Created") or "")

    def brief(self) -> dict[str, Any]:
        return {
            "link": self.link,
            "status_label": self.status_label,
            "workflow": self.workflow,
            "details": self.details(),
            "form": self.form,
            "number": self.number,
            "vendor": self.vendor,
            "status": self.status,
            "amount": float(self.amount) if self.amount is not None else None,
            "due_date": self.due_date.isoformat() if self.due_date else None,
        }


@dataclass
class RecordQueryResult:
    records: list[FormRecord] = field(default_factory=list)
    scanned: int = 0
    with_due_date: int = 0
    forms: list[str] = field(default_factory=list)
    capped: bool = False
    computed: dict[str, Any] = field(default_factory=dict)
    filters: list[RecordFilter] = field(default_factory=list)


def parse_date(value: Any) -> Optional[date]:
    """Dates arrive as date, datetime or free text in form columns."""
    if value is None or value == "":
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    text = str(value).strip()
    if not text or len(text) > 40:
        return None
    try:
        from dateutil import parser as _dp

        return _dp.parse(text, dayfirst=False, fuzzy=False).date()
    except Exception:
        return None


def parse_amount(value: Any) -> Optional[Decimal]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float, Decimal)):
        try:
            return Decimal(str(value))
        except InvalidOperation:
            return None
    cleaned = re.sub(r"[^0-9.\-]", "", str(value).replace(",", ""))
    if cleaned in {"", "-", "."}:
        return None
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def _norm(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (label or "").lower()).strip()


def _pick(fields: dict[str, Any], semantic: str) -> Any:
    """Value of the best-matching labelled field; earlier words win."""
    normed = {_norm(k): v for k, v in fields.items()}
    for word in _FIELD_WORDS[semantic]:
        key = _norm(word)
        if key in normed and normed[key] not in (None, ""):
            return normed[key]
    for word in _FIELD_WORDS[semantic]:
        key = _norm(word)
        for label, value in normed.items():
            if value in (None, ""):
                continue
            if semantic == "amount" and ("tax" in label or "unit" in label or "line" in label):
                continue
            if semantic == "status" and label.replace(" ", "").endswith(key.replace(" ", "")):
                return value
            if re.search(rf"\b{re.escape(key)}\b", label):
                return value
    return None


def _status_label(fields: dict[str, Any]) -> str:
    """The field label the status came from (e.g. 'Contract Status')."""
    for label, value in fields.items():
        if value not in (None, "") and _norm(label).replace(" ", "").endswith("status"):
            return str(label)
    return ""


def build_record(
    form: str, record_id: str, fields: dict[str, Any], link: Optional[dict[str, Any]] = None
) -> FormRecord:
    amount = parse_amount(_pick(fields, "amount"))
    return FormRecord(
        form=form,
        record_id=record_id,
        fields=fields,
        number=str(_pick(fields, "number") or ""),
        vendor=str(_pick(fields, "vendor") or ""),
        status=str(_pick(fields, "status") or ""),
        amount=amount,
        due_date=parse_date(_pick(fields, "due_date")),
        link=link or {},
        status_label=_status_label(fields),
    )


def _matches(rec: FormRecord, flt: RecordFilter, today: date) -> bool:
    value = (flt.value or "").strip()
    if flt.field == "due_date":
        due = rec.due_date
        if due is None:
            return False
        if flt.op == "any":
            return True
        if flt.op == "overdue":
            return due < today
        if flt.op in {"in_days", "within_days"}:
            try:
                days = int(value)
            except ValueError:
                return False
            if flt.op == "in_days":
                return due == today + timedelta(days=days)
            return today <= due <= today + timedelta(days=days)
        bound = parse_date(value)
        if bound is None:
            return False
        if flt.op == "on_or_before":
            return due <= bound
        if flt.op == "on_or_after":
            return due >= bound
        if flt.op == "eq":
            return due == bound
        return False
    if flt.field == "amount":
        amount = rec.amount
        target = parse_amount(value)
        if amount is None or target is None:
            return False
        return {"gt": amount > target, "lt": amount < target, "eq": amount == target}.get(flt.op, False)
    haystack = {
        "workflow": rec.workflow or rec.form,
        "status": rec.status,
        "vendor": rec.vendor,
        "text": " ".join(str(v) for v in rec.fields.values() if v not in (None, "")),
    }[flt.field].casefold()
    if flt.field in {"text", "vendor"} and rec.search_text:
        haystack = f"{haystack} {rec.search_text.casefold()}"
    needle = value.casefold()
    if not needle:
        return True
    return needle in haystack if flt.op in {"contains", "eq"} else False


def apply_filters(
    records: Iterable[FormRecord], filters: Iterable[RecordFilter], today: date
) -> list[FormRecord]:
    active = [f for f in filters if f.valid()]
    return [r for r in records if all(_matches(r, f, today) for f in active)]


def summarize(
    matched: list[FormRecord], all_records: list[FormRecord], filters: list[RecordFilter], today: date
) -> dict[str, Any]:
    """Exact numbers the answer must quote. Computed here, never by the model."""
    amounts = [r.amount for r in matched if r.amount is not None]
    computed: dict[str, Any] = {
        "today": today.isoformat(),
        "count": len(matched),
        "total_amount": float(sum(amounts)) if amounts else None,
    }
    breakdown: dict[str, int] = {}
    scope = apply_filters(all_records, [f for f in filters if f.field != "status"], today)
    for r in scope:
        if r.status:
            breakdown[r.status] = breakdown.get(r.status, 0) + 1
    computed["status_breakdown"] = dict(sorted(breakdown.items(), key=lambda kv: -kv[1])[:8])
    if any(f.field == "due_date" and f.op == "any" for f in filters):
        computed["overdue"] = sum(1 for r in matched if r.due_date and r.due_date < today)
        computed["not_yet_due"] = sum(1 for r in matched if r.due_date and r.due_date >= today)
    for flt in filters:
        if flt.field == "due_date" and flt.op in {"in_days", "within_days"}:
            try:
                days = int(flt.value)
            except ValueError:
                continue
            exact = [r for r in all_records if r.due_date == today + timedelta(days=days)]
            window = [r for r in all_records if r.due_date and today <= r.due_date <= today + timedelta(days=days)]
            computed["due_exactly_in_days"] = {"days": days, "count": len(exact)}
            computed["due_within_days"] = {"days": days, "count": len(window)}
    return computed


async def _field_labels(db: Any, token: str) -> dict[str, str]:
    """column name -> the label the form designer gave the field. Best effort."""
    compact = token.replace("-", "").lower()
    try:
        rows = await db.fetch(
            'SELECT "columnName" AS col, name AS label FROM dbo."wFormControl" '
            "WHERE lower(replace(CAST(\"wFormId\" AS text), '-', '')) LIKE $1 || '%' "
            'AND COALESCE("isDeleted", false) = false',
            compact,
        )
    except Exception:
        return {}
    out: dict[str, str] = {}
    for row in rows or []:
        col = str(row_get(row, "col") or "").strip()
        label = str(row_get(row, "label") or "").strip()
        if col and label:
            out[col.lower()] = label
    return out


def _col(by_lower: dict[str, str], *keys: str) -> Optional[str]:
    return next((by_lower[k] for k in keys if k in by_lower), None)


_TICKET_LINK_PREFIXES = ("process_form_", "workflow_instances_", "inbox_", "sent_", "completed_")
_TICKET_GRACE = "15 minutes"  # a form entry is saved a moment before its ticket


async def _ticket_link_filter(db: Any) -> tuple[set[str], str]:
    """Which form tables belong to a workflow, and SQL listing every form entry a ticket points to.

    A workflow form entry whose ticket is gone (wiped, deleted) is a leftover: the app
    no longer shows it, so the assistant must not either. Returns (first 8 hex chars of
    each workflow form id, a `SELECT e ...` of linked entry ids). Best effort: on any
    problem it returns nothing and every row is read as before.
    """
    try:
        form_cols = await db.fetch(
            "SELECT column_name FROM information_schema.columns "
            "WHERE table_schema = 'workflow' AND table_name = 'Workflows' "
            "AND lower(column_name) IN ('formid', 'form_id', 'wformid')"
        )
        form_col = str(row_get(form_cols[0], "column_name") or "") if form_cols else ""
        if not form_col:
            return set(), ""
        rows = await db.fetch(
            f"SELECT DISTINCT lower(replace(CAST({quote_ident(form_col)} AS text), '-', '')) AS fid "
            f'FROM workflow."Workflows" WHERE {quote_ident(form_col)} IS NOT NULL'
        )
        forms = {str(row_get(r, "fid") or "")[:8] for r in rows or []}
        forms.discard("")
        parts: list[str] = []
        for schema, table in await _find_tables_by_prefixes(db, _TICKET_LINK_PREFIXES, limit=400):
            by_lower, _t = await fetch_columns(db, schema, table)
            col = _col(by_lower, "form_entry_id", "formentryid")
            if col:
                parts.append(
                    f"SELECT lower(replace(CAST({quote_ident(col)} AS text), '-', '')) AS e "
                    f"FROM {qualified(schema, table)} WHERE {quote_ident(col)} IS NOT NULL"
                )
    except Exception:
        logger.warning("records_ticket_links_failed")
        return set(), ""
    if not forms or not parts:
        return set(), ""
    return forms, " UNION ".join(parts)


def _has_ticket_sql(item_col: str, created_col: Optional[str], links: str) -> str:
    """WHERE part: the entry has a ticket, or was saved in the last few minutes."""
    linked = (
        f"lower(replace(CAST({quote_ident(item_col)} AS text), '-', '')) "
        f"IN (SELECT e FROM ({links}) links WHERE e IS NOT NULL)"
    )
    if not created_col:
        return linked
    return (
        f"({linked} OR CAST({quote_ident(created_col)} AS timestamptz) "
        f"> now() - interval '{_TICKET_GRACE}')"
    )


async def fetch_form_records(
    db: Any,
    *,
    table_limit: int = DEFAULT_TABLE_LIMIT,
    row_cap: int = DEFAULT_ROW_CAP,
) -> tuple[list[FormRecord], list[str], bool]:
    """Read every workflow form table the tenant has, newest first, capped."""
    records: list[FormRecord] = []
    forms: list[str] = []
    capped = False
    form_cache: dict[str, dict[str, str]] = {}
    workflow_forms, ticket_links = await _ticket_link_filter(db)
    for schema, table in await find_ezfb_tables(db, limit=table_limit):
        match = _EZFB_RE.match(table)
        token = match.group(1) if match else table
        try:
            by_lower, _types = await fetch_columns(db, schema, table)
        except Exception:
            continue
        deleted = pick_deleted_column(by_lower)
        order_col = by_lower.get("created_at") or by_lower.get("modified_at")
        sql = f"SELECT * FROM {qualified(schema, table)}"
        where: list[str] = []
        if deleted:
            where.append(
                f"lower(COALESCE(CAST({quote_ident(deleted)} AS text), '0'))"
                " NOT IN ('1', 'true', 't', 'yes', 'y')"
            )
        if ticket_links and token.lower() in workflow_forms and by_lower.get("item_id"):
            where.append(_has_ticket_sql(by_lower["item_id"], by_lower.get("created_at"), ticket_links))
        if where:
            sql += " WHERE " + " AND ".join(where)
        if order_col:
            sql += f" ORDER BY {quote_ident(order_col)} DESC"
        sql += f" LIMIT {int(row_cap) + 1}"
        try:
            rows = await db.fetch(sql)
        except Exception:
            logger.warning("records_table_read_failed", extra={"table": table})
            continue
        if not rows:
            continue
        if len(rows) > row_cap:
            capped = True
            rows = rows[:row_cap]
        labels = await _field_labels(db, token)
        form_meta = await _lookup_form_meta(db, table_name=table, cache=form_cache)
        form_name = form_meta.get("formName") or table
        wf_col = _col(by_lower, "workflow_id", "workflowid", "wworkflowid", "iworkflowid")
        inst_col = _col(by_lower, "instance_id", "instanceid", "winstanceid", "workflow_instance_id")
        req_col = _col(by_lower, "request_no", "requestno", "reference_number", "referencenumber")
        forms.append(form_name)
        for row in rows:
            data = dict(row) if not isinstance(row, dict) else row
            fields: dict[str, Any] = {}
            for column, value in data.items():
                if str(column).lower() in _SYSTEM_COLUMNS:
                    continue
                fields[labels.get(str(column).lower(), str(column))] = value
            rid = str(data.get("item_id") or data.get("id") or "")
            link: dict[str, Any] = {"formId": form_meta.get("formId") or "", "formEntryId": rid, "formName": form_name}
            for key, col in (("workflowId", wf_col), ("instanceId", inst_col), ("requestNo", req_col)):
                if col and data.get(col) not in (None, ""):
                    link[key] = str(data[col])
            records.append(build_record(form_name, rid, fields, link))
    return records, forms, capped


async def _repository_meta(db: Any, prefix: str, cache: dict[str, dict[str, str]]) -> dict[str, str]:
    """Repository id + name from the items_<first 8 of id> table name."""
    if prefix in cache:
        return cache[prefix]
    empty = {"repositoryId": "", "name": ""}
    located = await find_table(db, REPO_TABLES, prefer_schemas=("dbo", "repository", "public"))
    if located is None:
        cache[prefix] = empty
        return empty
    schema, table = located
    try:
        by_lower, _t = await fetch_columns(db, schema, table)
        id_col = pick_id_column(by_lower) or by_lower.get("id")
        name_col = pick_name_column(by_lower)
        if not id_col or not name_col:
            cache[prefix] = empty
            return empty
        row = await db.fetchrow(
            f"SELECT CAST({quote_ident(id_col)} AS text) AS rid, CAST({quote_ident(name_col)} AS text) AS rname "
            f"FROM {qualified(schema, table)} "
            f"WHERE lower(replace(CAST({quote_ident(id_col)} AS text), '-', '')) LIKE $1 || '%' LIMIT 1",
            prefix,
        )
    except Exception:
        cache[prefix] = empty
        return empty
    meta = {"repositoryId": str(row_get(row, "rid") or ""), "name": str(row_get(row, "rname") or "")}
    cache[prefix] = meta
    return meta


async def fetch_repository_records(
    db: Any, *, table_limit: int = 40, row_cap: int = DEFAULT_ROW_CAP
) -> tuple[list[FormRecord], list[str], bool]:
    """Every folder's documents as records: the document's own metadata fields
    (Contract Type, Contract Status, Responsible Lawyer, ...). Works for any
    number of folders; each folder keeps its own field names."""
    records: list[FormRecord] = []
    folders: list[str] = []
    capped = False
    repo_cache: dict[str, dict[str, str]] = {}
    for schema, table in await find_items_tables(db, limit=table_limit):
        if not is_primary_items_table(table):
            continue
        try:
            by_lower, _types = await fetch_columns(db, schema, table)
        except Exception:
            continue
        deleted = pick_deleted_column(by_lower)
        sql = f"SELECT * FROM {qualified(schema, table)}"
        if deleted:
            sql += (
                f" WHERE lower(COALESCE(CAST({quote_ident(deleted)} AS text), '0'))"
                " NOT IN ('1', 'true', 't', 'yes', 'y')"
            )
        sql += f" LIMIT {int(row_cap) + 1}"
        try:
            rows = await db.fetch(sql)
        except Exception:
            logger.warning("records_items_read_failed", extra={"table": table})
            continue
        if not rows:
            continue
        if len(rows) > row_cap:
            capped = True
            rows = rows[:row_cap]
        prefix = table.lower().removeprefix("items_")
        repo = await _repository_meta(db, prefix, repo_cache)
        folder = repo["name"] or table
        folders.append(folder)
        name_col = pick_name_column(by_lower)
        id_col = pick_id_column(by_lower) or by_lower.get("id")
        repo_col = _col(by_lower, "wrepositoryid", "repositoryid", "repository_id")
        for row in rows:
            data = dict(row) if not isinstance(row, dict) else row
            fields = document_metadata(data, limit=60)
            name = str(data.get(name_col) or "") if name_col else ""
            if name:
                fields = {"File": name, **fields}
            item_id = str(data.get(id_col) or "") if id_col else ""
            row_repo = str(data.get(repo_col) or "") if repo_col else ""
            link = {
                "itemId": item_id,
                "repositoryId": row_repo or repo["repositoryId"],
                "repositoryName": folder,
            }
            rec = build_record(folder, item_id, fields, link)
            rec.number = rec.number or name
            records.append(rec)
    return records, folders, capped


async def _links_from_process_form(db: Any, wanted: dict[str, FormRecord]) -> None:
    """workflow.process_form_{workflow}: the table that ties a form entry to its instance.

    The same link the API uses (ApDashboardQueryService). The workflow is the
    table suffix; request number and workflow id come from the instance row.
    """
    meta_cache: dict[str, dict[str, str]] = {}
    for schema, table in await _find_tables_by_prefixes(db, ("process_form_",), limit=60):
        if not wanted:
            return
        try:
            by_lower, _t = await fetch_columns(db, schema, table)
        except Exception:
            continue
        entry = _col(by_lower, "form_entry_id", "formentryid")
        inst = _col(by_lower, "workflow_instance_id", "workflowinstanceid", "instance_id")
        deleted = pick_deleted_column(by_lower)
        if not entry or not inst:
            continue
        sql = (
            f"SELECT CAST({quote_ident(entry)} AS text) AS entry, CAST({quote_ident(inst)} AS text) AS inst "
            f"FROM {qualified(schema, table)} "
            f"WHERE lower(replace(CAST({quote_ident(entry)} AS text), '-', '')) = ANY($1::text[])"
        )
        if deleted:
            sql += (
                f" AND lower(COALESCE(CAST({quote_ident(deleted)} AS text), '0'))"
                " NOT IN ('1', 'true', 't', 'yes', 'y')"
            )
        try:
            rows = await db.fetch(sql, list(wanted))
        except Exception:
            continue
        suffix = _table_suffix(table, ("process_form_",))
        for row in rows or []:
            key = str(row_get(row, "entry") or "").replace("-", "").lower()
            rec = wanted.get(key)
            instance_id = str(row_get(row, "inst") or "")
            if rec is None or not instance_id:
                continue
            meta = await _lookup_instance_meta(db, suffix=suffix, process_id=instance_id, cache=meta_cache)
            wf_id = meta.get("workflowId") or await _lookup_workflow_id_by_suffix(db, suffix)
            rec.link["instanceId"] = instance_id
            if wf_id:
                rec.link["workflowId"] = wf_id
            if meta.get("requestNo"):
                rec.link["requestNo"] = meta["requestNo"]
            if wf_id:
                wanted.pop(key, None)


# Workflow instance status codes (WorkflowInstanceStatus in the API).
INSTANCE_STATUS = {"0": "Not started", "1": "In progress", "2": "Paused", "3": "Completed", "4": "Failed", "5": "Cancelled"}

_HIGHLIGHT_WORDS: dict[str, tuple[str, ...]] = {
    "title": ("title", "subject", "project", "request name", "name", "description", "summary", "topic"),
    "party": ("customer", "client", "vendor", "supplier", "company", "applicant", "requester", "employee", "contact"),
    "amount": ("amount", "total", "value", "price", "cost", "budget"),
    "due": ("due date", "due", "deadline", "required by", "needed by"),
}


def pick_highlights(fields: dict[str, Any]) -> dict[str, str]:
    """The few fields of a request a person would recognise it by (title, who, amount, due date).

    Chosen by label words, so any workflow's form works; ids, long text and
    empty values are skipped.
    """
    out: dict[str, str] = {}
    usable = {
        str(k): str(v).strip()
        for k, v in fields.items()
        if v not in (None, "") and not isinstance(v, (bytes, bytearray, dict, list, bool))
        and str(v).strip() and not re.match(r"^[0-9a-f]{8}-?[0-9a-f]{4}-", str(v).strip(), re.I)
    }
    taken: set[str] = set()
    for kind, words in _HIGHLIGHT_WORDS.items():
        for word in words:
            hit = next(
                (k for k in usable if k not in taken and re.search(rf"\b{re.escape(word)}\b", _norm(k))), None
            )
            if hit:
                value = usable[hit]
                if kind == "title" and len(value) > 90:
                    value = value[:87] + "..."
                out[kind] = value
                taken.add(hit)
                break
    return out


_REQUEST_FIELDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Request No", ("reference_number", "referencenumber", "request_no", "requestno")),
    ("Title", ("name", "title", "subject", "workflow_name")),
    ("Status", ("status", "workflowstatus", "workflow_status")),
    ("Stage", ("stage", "stage_name", "current_stage")),
    ("Customer", ("customer_name", "customername")),
    ("Customer Email", ("customer_email", "customeremail")),
    ("Department", ("department",)),
    ("Category", ("category",)),
    ("Tags", ("tags",)),
    ("Created", ("created_at", "createdat", "createddate", "started_at", "startedat", "createdatutc")),
    ("Completed", ("completed_at", "completedat", "completedatutc")),
)


async def fetch_request_records(
    db: Any,
    *,
    name_filter: str = "",
    table_limit: int = 60,
    row_cap: int = DEFAULT_ROW_CAP,
) -> tuple[list[FormRecord], dict[str, int], bool]:
    """Every workflow's requests (tickets) as records, whatever the workflow is.

    Reads `workflow_instances_{workflow}`; the workflow's name comes from the
    workflow table, so any tenant workflow works (RFQ, expenses, quotes ...),
    not only invoices. Returns (records, exact request count per workflow,
    capped). Only workflows whose name contains `name_filter` are read.
    """
    records: list[FormRecord] = []
    totals: dict[str, int] = {}
    capped = False
    wanted = (name_filter or "").casefold().strip()
    name_cache: dict[str, str] = {}
    for schema, table in await _find_tables_by_prefixes(db, ("workflow_instances_", "workflowinstances_"), limit=table_limit):
        suffix = _table_suffix(table, ("workflow_instances_", "workflowinstances_"))
        wf_id = await _lookup_workflow_id_by_suffix(db, suffix)
        wf_name = await _lookup_name(
            db, table_candidates=WORKFLOW_TABLES, entity_id=wf_id, prefer_schemas=("workflow", "dbo", "public"), cache=name_cache
        ) if wf_id else ""
        wf_name = wf_name or suffix
        if wanted and wanted not in wf_name.casefold():
            continue
        try:
            by_lower, _types = await fetch_columns(db, schema, table)
        except Exception:
            continue
        deleted = pick_deleted_column(by_lower)
        where = ""
        if deleted:
            where = (
                f" WHERE lower(COALESCE(CAST({quote_ident(deleted)} AS text), '0'))"
                " NOT IN ('1', 'true', 't', 'yes', 'y')"
            )
        try:
            count_row = await db.fetchrow(f"SELECT COUNT(*) AS n FROM {qualified(schema, table)}{where}")
            totals[wf_name] = int(row_get(count_row, "n") or 0)
            order_col = _col(by_lower, "created_at", "createdat", "createdatutc", "started_at")
            sql = f"SELECT * FROM {qualified(schema, table)}{where}"
            if order_col:
                sql += f" ORDER BY {quote_ident(order_col)} DESC"
            rows = await db.fetch(sql + f" LIMIT {int(row_cap) + 1}")
        except Exception:
            logger.warning("records_requests_read_failed", extra={"table": table})
            continue
        if len(rows or []) > row_cap:
            capped = True
            rows = rows[:row_cap]
        id_col = pick_id_column(by_lower) or by_lower.get("id")
        batch: list[FormRecord] = []
        for row in rows or []:
            data = dict(row) if not isinstance(row, dict) else row
            fields: dict[str, Any] = {}
            for label, keys in _REQUEST_FIELDS:
                col = _col(by_lower, *keys)
                value = data.get(col) if col else None
                if value not in (None, "") and not isinstance(value, (bytes, bytearray, dict, list)):
                    fields[label] = str(value)[:120]
            if fields.get("Status") in INSTANCE_STATUS:
                fields["Status"] = INSTANCE_STATUS[fields["Status"]]
            if fields.get("Title") and fields["Title"].casefold() == wf_name.casefold():
                fields.pop("Title")  # the instance is only named after its workflow
            instance_id = str(data.get(id_col) or "") if id_col else ""
            link = {"workflowId": wf_id, "instanceId": instance_id, "requestNo": fields.get("Request No", "")}
            rec = build_record(wf_name, instance_id, fields, link)
            rec.workflow = wf_name
            rec.suffix = suffix
            rec.number = rec.number or fields.get("Request No", "") or fields.get("Title", "")
            batch.append(rec)
        await _add_stages(db, suffix, batch)
        records.extend(batch)
        batch = []
    return records, totals, capped


async def _add_stages(db: Any, suffix: str, records: list[FormRecord]) -> None:
    """Current stage (and the AI note / who started it) of each request, from its mailbox tables."""
    wanted = {r.record_id.replace("-", "").lower(): r for r in records if r.record_id}
    if not wanted:
        return
    for prefix in ("inbox", "sent", "completed"):
        if not wanted:
            return
        located = await find_table(db, (f"{prefix}_{suffix}",), prefer_schemas=("workflow", "dbo", "public"))
        if located is None:
            continue
        schema, table = located
        try:
            by_lower, _t = await fetch_columns(db, schema, table)
        except Exception:
            continue
        inst = _col(by_lower, "workflowinstanceid", "workflow_instance_id", "instanceid", "instance_id")
        stage = _col(by_lower, "stage", "stage_name", "stagename")
        if not inst or not stage:
            continue
        review = _col(by_lower, "review")
        by = _col(by_lower, "createdbyname", "created_by_name")
        when = _col(by_lower, "transaction_createdat", "createdatutc", "created_at")
        cols = [f"CAST({quote_ident(inst)} AS text) AS inst", f"CAST({quote_ident(stage)} AS text) AS stage"]
        cols.append(f"CAST({quote_ident(review)} AS text) AS review" if review else "'' AS review")
        cols.append(f"CAST({quote_ident(by)} AS text) AS by_name" if by else "'' AS by_name")
        sql = (
            f"SELECT {', '.join(cols)} FROM {qualified(schema, table)} "
            f"WHERE lower(replace(CAST({quote_ident(inst)} AS text), '-', '')) = ANY($1::text[])"
        )
        if when:
            sql += f" ORDER BY {quote_ident(when)} DESC"
        try:
            rows = await db.fetch(sql, list(wanted))
        except Exception:
            continue
        done: set[str] = set()
        for row in rows or []:
            key = str(row_get(row, "inst") or "").replace("-", "").lower()
            rec = wanted.get(key)
            if rec is None or key in done:
                continue
            done.add(key)
            stage_name = str(row_get(row, "stage") or "").strip()
            if stage_name:
                rec.fields["Stage"] = stage_name
                rec.status = stage_name
            note = str(row_get(row, "review") or "").strip()
            if note:
                rec.fields["AI note"] = note[:140]
            who = str(row_get(row, "by_name") or "").strip()
            if who:
                rec.fields["Started by"] = who
        for key in done:
            wanted.pop(key, None)


async def enrich_request_details(db: Any, records: list[FormRecord]) -> None:
    """Title, party, amount and due date from each request's own form, for the requests shown.

    process_form_{workflow} ties a request to its form entry; the entry's
    labelled fields are read and the recognisable ones become details.
    """
    by_suffix: dict[str, dict[str, FormRecord]] = {}
    for r in records:
        if r.suffix and r.record_id:
            by_suffix.setdefault(r.suffix, {})[r.record_id.replace("-", "").lower()] = r
    if not by_suffix:
        return
    ezfb = {name.lower(): (schema, name) for schema, name in await find_ezfb_tables(db, limit=200)}
    for suffix, wanted in by_suffix.items():
        located = await find_table(db, (f"process_form_{suffix}",), prefer_schemas=("workflow", "dbo", "public"))
        if located is None:
            continue
        schema, table = located
        try:
            by_lower, _t = await fetch_columns(db, schema, table)
            form_col = _col(by_lower, "w_form_id", "wformid", "form_id")
            entry_col = _col(by_lower, "form_entry_id", "formentryid")
            inst_col = _col(by_lower, "workflow_instance_id", "workflowinstanceid", "instance_id")
            if not (form_col and entry_col and inst_col):
                continue
            links = await db.fetch(
                f"SELECT CAST({quote_ident(inst_col)} AS text) AS inst, CAST({quote_ident(form_col)} AS text) AS form, "
                f"CAST({quote_ident(entry_col)} AS text) AS entry FROM {qualified(schema, table)} "
                f"WHERE lower(replace(CAST({quote_ident(inst_col)} AS text), '-', '')) = ANY($1::text[])",
                list(wanted),
            )
        except Exception:
            continue
        entries: dict[str, dict[str, FormRecord]] = {}
        for row in links or []:
            rec = wanted.get(str(row_get(row, "inst") or "").replace("-", "").lower())
            form_id = str(row_get(row, "form") or "").replace("-", "").lower()
            entry = str(row_get(row, "entry") or "").replace("-", "").lower()
            if rec is None or not form_id or not entry:
                continue
            token = next((n[5:-6] for n in ezfb if n.startswith("ezfb_") and form_id.startswith(n[5:-6].replace("-", ""))), "")
            if token:
                entries.setdefault(token, {})[entry] = rec
        for token, items in entries.items():
            ez_schema, ez_table = ezfb[f"ezfb_{token}_items".lower()]
            try:
                ez_cols, _t2 = await fetch_columns(db, ez_schema, ez_table)
                id_col = _col(ez_cols, "item_id", "id")
                if not id_col:
                    continue
                rows = await db.fetch(
                    f"SELECT * FROM {qualified(ez_schema, ez_table)} "
                    f"WHERE lower(replace(CAST({quote_ident(id_col)} AS text), '-', '')) = ANY($1::text[])",
                    list(items),
                )
            except Exception:
                continue
            labels = await _field_labels(db, token)
            for row in rows or []:
                data = dict(row) if not isinstance(row, dict) else row
                rec = items.get(str(data.get(id_col) or "").replace("-", "").lower())
                if rec is None:
                    continue
                labelled = {
                    labels.get(str(c).lower(), str(c)): v for c, v in data.items() if str(c).lower() not in _SYSTEM_COLUMNS
                }
                rec.search_text = " ".join(str(v) for v in labelled.values() if v not in (None, ""))
                _apply_highlights(rec, pick_highlights(labelled))


def _apply_highlights(rec: FormRecord, found: dict[str, str]) -> None:
    ordered: dict[str, Any] = {}
    if found.get("title") and found["title"].casefold() != rec.workflow.casefold():
        ordered["Title"] = found["title"]
    if rec.fields.get("Stage"):
        ordered["Stage"] = rec.fields["Stage"]
    if rec.fields.get("Status"):
        ordered["Status"] = rec.fields["Status"]
    if found.get("party"):
        ordered["Party"] = found["party"]
        rec.vendor = found["party"]
    if found.get("amount"):
        ordered["Amount"] = found["amount"]
        rec.amount = rec.amount or parse_amount(found["amount"])
    if found.get("due"):
        ordered["Due"] = found["due"]
        rec.due_date = rec.due_date or parse_date(found["due"])
    for key in ("Created", "Started by", "AI note", "Request No"):
        if rec.fields.get(key):
            ordered[key] = rec.fields[key]
    rec.fields = ordered
    rec.number = rec.number or rec.fields.get("Request No", "")


async def resolve_request_links(db: Any, records: list[FormRecord]) -> None:
    """Find the workflow request each form entry belongs to.

    The Inbox_/Sent_/Completed_{workflow} tables carry formEntryId next to
    workflowId and workflowInstanceId, so a click can open the real request
    instead of only the form's entries list. Best effort; mutates `records`.
    """
    wanted = {
        str(r.link["formEntryId"]).replace("-", "").lower(): r
        for r in records
        if r.link.get("formEntryId") and r.link.get("formId") and not r.link.get("instanceId")
    }
    if not wanted:
        return
    await _links_from_process_form(db, wanted)
    for schema, table in await _find_tables_by_prefixes(db, ("inbox_", "sent_", "completed_"), limit=60):
        if not wanted:
            break
        try:
            by_lower, _t = await fetch_columns(db, schema, table)
        except Exception:
            continue
        entry = _col(by_lower, "formentryid", "form_entry_id")
        inst = _col(by_lower, "workflowinstanceid", "workflow_instance_id", "instanceid", "instance_id")
        wf = _col(by_lower, "workflowid", "workflow_id")
        ref = _col(by_lower, "referencenumber", "reference_number")
        if not entry or not inst:
            continue
        cols = [f"CAST({quote_ident(entry)} AS text) AS entry", f"CAST({quote_ident(inst)} AS text) AS inst"]
        cols.append(f"CAST({quote_ident(wf)} AS text) AS wf" if wf else "'' AS wf")
        cols.append(f"CAST({quote_ident(ref)} AS text) AS ref" if ref else "'' AS ref")
        sql = (
            f"SELECT {', '.join(cols)} FROM {qualified(schema, table)} "
            f"WHERE lower(replace(CAST({quote_ident(entry)} AS text), '-', '')) = ANY($1::text[])"
        )
        try:
            rows = await db.fetch(sql, list(wanted))
        except Exception:
            continue
        for row in rows or []:
            key = str(row_get(row, "entry") or "").replace("-", "").lower()
            rec = wanted.pop(key, None)
            if rec is None:
                continue
            rec.link["instanceId"] = str(row_get(row, "inst") or "")
            if row_get(row, "wf"):
                rec.link["workflowId"] = str(row_get(row, "wf"))
            if row_get(row, "ref") and not rec.link.get("requestNo"):
                rec.link["requestNo"] = str(row_get(row, "ref"))


async def query_records(
    db: Any,
    *,
    filters: list[RecordFilter],
    today: Optional[date] = None,
    limit: int = 25,
    table_limit: int = DEFAULT_TABLE_LIMIT,
    row_cap: int = DEFAULT_ROW_CAP,
) -> RecordQueryResult:
    today = today or date.today()
    workflow_filters = [f for f in filters if f.field == "workflow" and f.value]
    if workflow_filters:
        # The user named a workflow: answer from that workflow's requests (tickets), not from form rows.
        reqs, totals, req_capped = await fetch_request_records(
            db, name_filter=workflow_filters[0].value, row_cap=row_cap
        )
        # A supplier, amount or due date lives on the request's form, so read the forms before filtering on them.
        needs_form = any(f.field not in {"workflow", "status"} for f in filters)
        if needs_form:
            await enrich_request_details(db, reqs)
        matched = apply_filters(reqs, filters, today)
        widened = False
        if needs_form and not matched:
            # The workflow was probably a guess ("invoice" is not one workflow's name): look in all of them.
            others = [f for f in filters if f.field != "workflow"]
            all_reqs, all_totals, all_capped = await fetch_request_records(db, row_cap=row_cap)
            await enrich_request_details(db, all_reqs)
            found = apply_filters(all_reqs, others, today)
            if found:
                reqs, totals, req_capped, matched, filters, widened = all_reqs, all_totals, all_capped, found, others, True
        matched.sort(key=lambda r: (r.created_sort(), r.number), reverse=True)
        shown = matched[: max(1, limit)]
        if not needs_form:
            await enrich_request_details(db, shown)
        computed = summarize(matched, reqs, filters, today)
        only_workflow = all(f.field == "workflow" for f in filters)
        if only_workflow and totals:
            computed["count"] = sum(totals.values())  # exact, not limited by the row cap
        computed["by_workflow"] = totals
        if widened:
            computed["searched_all_workflows"] = True
        names = sorted({r.workflow for r in matched}) if widened else sorted(totals)
        return RecordQueryResult(
            records=shown, scanned=len(reqs), with_due_date=0, forms=names,
            capped=req_capped and not only_workflow, computed=computed, filters=list(filters),
        )
    all_records, forms, capped = await fetch_form_records(db, table_limit=table_limit, row_cap=row_cap)
    # Documents (folder metadata) join in unless the question is about due dates or money,
    # where the workflow forms are the source of truth and documents would double count.
    if not any(f.field in {"due_date", "amount"} for f in filters):
        doc_records, folders, doc_capped = await fetch_repository_records(db, row_cap=row_cap)
        all_records = all_records + doc_records
        forms = forms + [f for f in folders if f not in forms]
        capped = capped or doc_capped
    matched = apply_filters(all_records, filters, today)
    matched.sort(key=lambda r: (r.due_date or date.max, r.number))
    shown = matched[: max(1, limit)]
    await resolve_request_links(db, shown)
    return RecordQueryResult(
        records=shown,
        scanned=len(all_records),
        with_due_date=sum(1 for r in all_records if r.due_date),
        forms=forms,
        capped=capped,
        computed=summarize(matched, all_records, filters, today),
        filters=list(filters),
    )
