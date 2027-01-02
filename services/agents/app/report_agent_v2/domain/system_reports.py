"""Default (system) reports: fixed, tenant-wide, read-only reports installed per tenant.

Unlike agent reports these never call the LLM. Each template is hand-written SQL over V6
system tables (workflow instances, SLA, login/audit logs, repository history, credit ledger).
Per-workflow / per-repository tables (workflow_instances_<8 hex>, items_<8 hex>_history, ...)
are discovered from information_schema, validated by name pattern, and quoted with
sql.Identifier; every value is a bind parameter. Queries run through executor.run_compiled, so
they get the same READ ONLY transaction and statement_timeout as agent reports.

Saved in reporting."ReportAiDefinitions" like any other AI definition, with
agentSpec = {"kind": "system", "template": <key>} instead of an executable spec.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from typing import Awaitable, Callable

from psycopg import AsyncConnection, sql

from app.report_agent_v2.domain.compiler import ColumnMeta, CompiledQuery

SYSTEM_KIND = "system"
_TABLE_SUFFIX = re.compile(r"^[0-9a-f]{8}$")
_ITEMS_TABLE = re.compile(r"^items_[0-9a-f]{8}$")
# workflow_instances_<x>.status (compiler._STATUS_LABELS order)
_STATUS_LABELS = ["Pending", "Running", "Paused", "Completed", "Failed", "Cancelled"]
_OPEN_STATUSES = (0, 1, 2)


@dataclass(frozen=True)
class Col:
    label: str
    dtype: str = "text"  # text | number | date
    role: str = "dimension"  # dimension | measure | value | link (hidden row id)
    total: bool = False
    # Built-in highlight: (value, color) pills, plus the color of every other value.
    colors: tuple[tuple[str, str], ...] = ()
    color_default: str | None = None


@dataclass(frozen=True)
class Template:
    key: str
    name: str
    description: str
    report_type: str
    window_days: int
    columns: tuple[Col, ...]
    build: Callable[["_Ctx"], Awaitable[tuple[sql.Composable, list[str]]]]

    def column_meta(self) -> list[ColumnMeta]:
        return [
            ColumnMeta(key=c.label, label=c.label, ref=f"c{i}", dtype=c.dtype, role=c.role,
                       is_calculated=c.role == "measure", total=c.total)
            for i, c in enumerate(self.columns)
        ]


@dataclass
class _Ctx:
    conn: AsyncConnection
    tenant_id: uuid.UUID
    since: datetime
    until: datetime
    as_of: date
    limit: int
    params: dict
    # Credits charged through V6 billing (catalog DB): (activity, sub activity, credit, created_at, remarks, identify)
    billing: list = field(default_factory=list)
    # On-demand per-workflow reports (agent activity): the workflow the report is for.
    workflow_id: uuid.UUID | None = None

    def bind(self, value: object, cast: str | None = None) -> sql.Composable:
        name = f"p{len(self.params)}"
        self.params[name] = value
        ph = sql.Placeholder(name)
        return sql.SQL("{}::{}").format(ph, sql.SQL(cast)) if cast else ph


def _t(schema: str, table: str) -> sql.Composable:
    return sql.SQL(".").join([sql.Identifier(schema), sql.Identifier(table)])


async def _columns(conn: AsyncConnection, schema: str, table: str) -> set[str]:
    cur = await conn.execute(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = %s AND table_name = %s", (schema, table)
    )
    return {r[0] for r in await cur.fetchall()}


async def _workflow_tables(ctx: _Ctx, prefix: str, required: set[str]) -> list[tuple[str, str, set[str]]]:
    """[(workflow name, table name, columns)] for workflow.<prefix><8 hex> tables of live workflows."""
    if not {"Id", "Name", "TenantId", "IsDeleted"} <= await _columns(ctx.conn, "workflow", "Workflows"):
        return []
    cur = await ctx.conn.execute(
        """SELECT "Id", "Name" FROM workflow."Workflows" WHERE "TenantId" = %s AND "IsDeleted" = false ORDER BY "Name" """,
        (ctx.tenant_id,),
    )
    out = []
    for wf_id, name in await cur.fetchall():
        suffix = str(wf_id).replace("-", "")[:8].lower()
        if not _TABLE_SUFFIX.match(suffix):
            continue
        table = f"{prefix}{suffix}"
        cols = await _columns(ctx.conn, "workflow", table)
        if cols and required <= cols:
            out.append((name, table, cols))
    return out


def _empty(columns: tuple[Col, ...]) -> sql.Composable:
    pg = {"text": "text", "number": "numeric", "date": "timestamptz"}
    return sql.SQL("SELECT {} WHERE false").format(
        sql.SQL(", ").join(sql.SQL("NULL::{} AS {}").format(sql.SQL(pg[c.dtype]), sql.Identifier(f"c{i}")) for i, c in enumerate(columns))
    )


_REQUEST_LINKS = (Col("instanceId", role="link"), Col("workflowId", role="link"))
_FILE_LINKS = (Col("itemId", role="link"), Col("repositoryId", role="link"))


def _status_label(expr: sql.Composable) -> sql.Composable:
    whens = sql.SQL(" ").join(sql.SQL("WHEN {} THEN {}").format(sql.Literal(i), sql.Literal(lbl)) for i, lbl in enumerate(_STATUS_LABELS))
    return sql.SQL("(CASE {} {} ELSE ({})::text END)").format(expr, whens, expr)


# ---------------------------------------------------------------------------------------------
# Templates
# ---------------------------------------------------------------------------------------------

# Source: the request's workflow, or the folder of a repository file (OCR, intelligent upload, AI summary).
# Agent: the AP skill or AI activity that used the credits.
_CREDIT_COLS = (Col("Request No"), Col("Source"), Col("Agent"), Col("Billing Status"),
                Col("Credits", "number", "measure", True),
                Col("Last Used", "date", "value")) + _REQUEST_LINKS + _FILE_LINKS


# Skill names initcap() would get wrong; the rest read as "Extract Invoice", "Vendor Validate", ...
_SKILL_LABELS = {"po_match": "PO Match", "backorder_detect": "BackOrder Detect"}

_GUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
# Remark prefixes the V6 API writes before the file name (ActivityCreditTypes / RepositoriesController).
_REMARK_PREFIX = re.compile(r"^(OCR on upload:|OCR:|Intelligent upload|AI summary for item)\s*", re.I)
# The upload screen OCRs a working copy ("receipt_v4.pdf") and saves the file as "receipt.pdf":
# names match without a trailing _vN, case-insensitively (same rule in SQL below).
_VERSION_SUFFIX = re.compile(r"_v[0-9]+(\.[^.]*)?$")
_VERSION_SUFFIX_SQL = r"_v[0-9]+(\.[^.]*)?$"


def _match_name(name: str) -> str:
    return _VERSION_SUFFIX.sub(lambda m: m.group(1) or "", name).lower()


def _billing_entry(row: tuple) -> tuple:
    """(activity, file name, item id, repository id, credit, at) from a billing ledger row. identifyTable
    is repository.items/{repositoryId}/{itemId} (older rows: just repository.items, item in the remark)."""
    activity, sub, credit, at, remarks, identify = (tuple(row) + ("",))[:6]
    parts = (identify or "").split("/")
    repo = parts[1] if len(parts) > 1 and _GUID.fullmatch(parts[1]) else None
    item = parts[2] if len(parts) > 2 and _GUID.fullmatch(parts[2]) else None
    remark = (remarks or "").strip()
    if not item and remark.lower().startswith("ai summary for item"):
        found = _GUID.search(remark)
        item = found.group(0) if found else None
    name = _REMARK_PREFIX.sub("", remark).strip() or None
    if name and _GUID.fullmatch(name):
        name = None
    return activity or sub or "AI credit", name, item and item.lower(), repo and repo.lower(), int(credit or 0), at


async def _billing_rows(ctx: _Ctx) -> sql.Composable:
    """V6 billing charges (AI summary, OCR, intelligent upload, ...) read from the catalog DB, one row per
    activity and file, in the same columns as the AP ledger rows. The file is found by its item id, else by
    name (in its folder when known, nearest upload time), so the row can open it. Only successful charges
    are written to that ledger, so they are all "Charged"."""
    if not ctx.billing:
        return sql.SQL(
            "SELECT NULL::text AS c0, NULL::text AS c1, NULL::text AS c2, NULL::text AS c3, 0::bigint AS c4, "
            "NULL::timestamptz AS c5, NULL::text AS c6, NULL::text AS c7, NULL::text AS c8, "
            "NULL::text AS c9 WHERE false")
    entries = [_billing_entry(r) for r in ctx.billing]
    item_ids = sorted({e[2] for e in entries if e[2]})
    names = sorted({_match_name(e[1]) for e in entries if e[1]})

    file_parts = []
    if (item_ids or names) and {"Id", "Name", "ItemsTableName", "TenantId", "IsDeleted"} <= await _columns(
            ctx.conn, "repository", "Repositories"):
        cur = await ctx.conn.execute(
            """SELECT "Id", "Name", "ItemsTableName" FROM repository."Repositories" WHERE "TenantId" = %s AND "IsDeleted" = false""",
            (ctx.tenant_id,),
        )
        ids_param, names_param = ctx.bind(item_ids, "text[]"), ctx.bind(names, "text[]")
        for repo_id, repo_name, items_table in await cur.fetchall():
            if not (items_table and _ITEMS_TABLE.match(items_table)):
                continue
            cols = await _columns(ctx.conn, "repository", items_table)
            if not {"id", "file_name"} <= cols:
                continue
            created = sql.SQL("i.created_at_utc") if "created_at_utc" in cols else sql.SQL("NULL::timestamptz")
            file_parts.append(sql.SQL(
                "SELECT * FROM (SELECT lower(i.id::text) AS id, {repo}::text AS repo_id, {repo_name}::text AS repo_name, "
                "i.file_name::text AS file_name, lower(regexp_replace(i.file_name, {suffix}, '\\1')) AS match_name, "
                "{created} AS created_at FROM {t} i) x WHERE x.id = ANY({ids}) OR x.match_name = ANY({names})"
            ).format(repo=ctx.bind(str(repo_id).lower()), repo_name=ctx.bind(repo_name), created=created,
                     suffix=sql.Literal(_VERSION_SUFFIX_SQL), t=_t("repository", items_table), ids=ids_param, names=names_param))
    files = sql.SQL(" UNION ALL ").join(file_parts) if file_parts else sql.SQL(
        "SELECT NULL::text AS id, NULL::text AS repo_id, NULL::text AS repo_name, NULL::text AS file_name, "
        "NULL::text AS match_name, NULL::timestamptz AS created_at WHERE false")
    values = sql.SQL(", ").join(
        sql.SQL("({}, {}, {}, {}, {}, {}, {})").format(
            ctx.bind(activity, "text"), ctx.bind(name, "text"), ctx.bind(name and _match_name(name), "text"),
            ctx.bind(item, "text"), ctx.bind(repo, "text"), ctx.bind(credit, "bigint"), ctx.bind(at, "timestamptz"))
        for activity, name, item, repo, credit, at in entries
    )
    return sql.SQL(
        """WITH files AS ({files}), v(activity, fname, mname, item, repo, credit, at) AS (VALUES {values})
           SELECT COALESCE(f.file_name, v.fname, '-') AS c0, f.repo_name AS c1, v.activity AS c2, 'Charged'::text AS c3,
                  SUM(v.credit)::bigint AS c4, MAX(v.at) AS c5, NULL::text AS c6, NULL::text AS c7,
                  f.id AS c8, f.repo_id AS c9
           FROM v
           LEFT JOIN LATERAL (
               SELECT * FROM files f
               WHERE (v.item IS NOT NULL AND f.id = v.item)
                  OR (v.item IS NULL AND f.match_name = v.mname AND (v.repo IS NULL OR f.repo_id = v.repo))
               ORDER BY (f.id = v.item) DESC NULLS LAST,
                        abs(extract(epoch FROM (COALESCE(f.created_at, v.at) - v.at)))
               LIMIT 1) f ON true
           GROUP BY 1, 2, 3, f.id, f.repo_id"""
    ).format(files=files, values=values)


async def _ai_credit_consumption(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    """Credits per request and skill. A charge belongs to an AP run (run_id); the run's item_key is
    the repository item of the invoice, whose workflow_instance_id is the request. Runs on direct
    uploads have no request: they show the invoice number (identify) instead, without a link."""
    ledger_cols = await _columns(ctx.conn, "public", "ap_credit_ledger")
    has_ledger = {"tenant_id", "skill_id", "credits", "status", "created_at"} <= ledger_cols
    if not has_ledger and not ctx.billing:
        return _empty(_CREDIT_COLS), ["This organization has no AI credit ledger yet."]
    billing = await _billing_rows(ctx)
    if not has_ledger:
        return sql.SQL("SELECT * FROM ({billing}) b ORDER BY c5 DESC, c0, c2 LIMIT {limit}").format(
            billing=billing, limit=sql.Literal(ctx.limit)), []
    tid = ctx.bind(str(ctx.tenant_id))
    has_runs = {"id", "item_key"} <= await _columns(ctx.conn, "public", "ap_runs") and "run_id" in ledger_cols

    # repository item -> request id, for the items the AP runs processed
    item_parts = []
    if has_runs and {"Id", "ItemsTableName", "TenantId", "IsDeleted"} <= await _columns(ctx.conn, "repository", "Repositories"):
        cur = await ctx.conn.execute(
            """SELECT "ItemsTableName" FROM repository."Repositories" WHERE "TenantId" = %s AND "IsDeleted" = false""",
            (ctx.tenant_id,),
        )
        for (items_table,) in await cur.fetchall():
            if items_table and _ITEMS_TABLE.match(items_table) and {"id", "workflow_instance_id"} <= await _columns(
                    ctx.conn, "repository", items_table):
                item_parts.append(sql.SQL(
                    "SELECT (i.id)::text AS item_key, (i.workflow_instance_id)::text AS wi_id FROM {t} i "
                    "WHERE i.workflow_instance_id IS NOT NULL AND (i.id)::text IN (SELECT r0.item_key FROM public.ap_runs r0)"
                ).format(t=_t("repository", items_table)))
    # request id -> Request No / workflow
    inst_parts = []
    for name, table, cols in await _workflow_tables(ctx, "workflow_instances_", {"id"}):
        ref = sql.SQL("w.reference_number::text") if "reference_number" in cols else sql.SQL("(w.id)::text")
        wf = sql.SQL("(w.workflow_id)::text") if "workflow_id" in cols else sql.SQL("NULL::text")
        inst_parts.append(sql.SQL("SELECT (w.id)::text AS wi_id, {ref} AS ref, {wf} AS wf_id, {name}::text AS wf_name FROM {t} w").format(
            ref=ref, wf=wf, name=ctx.bind(name), t=_t("workflow", table)))

    items = sql.SQL(" UNION ALL ").join(item_parts) if item_parts else sql.SQL(
        "SELECT NULL::text AS item_key, NULL::text AS wi_id WHERE false")
    insts = sql.SQL(" UNION ALL ").join(inst_parts) if inst_parts else sql.SQL(
        "SELECT NULL::text AS wi_id, NULL::text AS ref, NULL::text AS wf_id, NULL::text AS wf_name WHERE false")
    runs_join = sql.SQL("LEFT JOIN public.ap_runs r ON r.id = l.run_id") if has_runs else sql.SQL(
        "LEFT JOIN (SELECT NULL::uuid AS id, NULL::text AS item_key WHERE false) r ON false")
    identify = sql.SQL("NULLIF(btrim(l.identify), '')") if "identify" in ledger_cols else sql.SQL("NULL::text")
    # The ledger status is the outcome of the charge to V6 billing (/billing/credits/update),
    # not of the skill: "failed" means the skill ran but the credit was not deducted.
    # AP skill ids (backorder_detect) as readable names (BackOrder Detect).
    skill = sql.SQL("(CASE lower(l.skill_id) {} ELSE initcap(replace(l.skill_id, '_', ' ')) END)").format(
        sql.SQL(" ").join(sql.SQL("WHEN {} THEN {}").format(sql.Literal(k), sql.Literal(v)) for k, v in _SKILL_LABELS.items()))
    billing_status = sql.SQL(
        "(CASE lower(l.status) WHEN 'charged' THEN 'Charged' WHEN 'failed' THEN 'Not charged (billing call failed)' "
        "WHEN 'mocked' THEN 'Not charged (test mode)' ELSE l.status END)")
    q = sql.SQL(
        """WITH items AS ({items}), insts AS ({insts})
           SELECT COALESCE(i.ref, {identify}, r.item_key, 'Not linked') AS c0, i.wf_name AS c1, {skill} AS c2,
                  {billing_status} AS c3, COALESCE(SUM(l.credits), 0) AS c4, MAX(l.created_at) AS c5,
                  i.wi_id AS c6, i.wf_id AS c7, NULL::text AS c8, NULL::text AS c9
           FROM public.ap_credit_ledger l
           {runs_join}
           LEFT JOIN items it ON it.item_key = r.item_key
           LEFT JOIN insts i ON i.wi_id = it.wi_id
           WHERE lower(l.tenant_id) = lower({tid}) AND l.created_at >= {since} AND l.created_at < {until}
           GROUP BY 1, 2, 3, 4, i.wi_id, i.wf_id
           UNION ALL
           SELECT * FROM ({billing}) b
           ORDER BY c5 DESC, c0, c2 LIMIT {limit}"""
    ).format(items=items, insts=insts, identify=identify, skill=skill, billing_status=billing_status, billing=billing,
             runs_join=runs_join, tid=tid,
             since=ctx.bind(ctx.since), until=ctx.bind(ctx.until), limit=sql.Literal(ctx.limit))
    return q, []


_PORTAL_COLS = (Col("Workflow"), Col("Month"), Col("Submitted", "number", "measure", True),
                Col("Completed", "number", "measure", True), Col("Pending", "number", "measure", True),
                Col("Failed / Cancelled", "number", "measure", True), Col("Completion %", "number", "measure"),
                Col("Avg Hours to Complete", "number", "measure"))


async def _portal_submission_performance(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    tables = await _workflow_tables(ctx, "workflow_instances_", {"status", "created_at_utc"})
    if not tables:
        return _empty(_PORTAL_COLS), ["No workflow requests found."]
    parts = []
    for name, table, cols in tables:
        completed = sql.Identifier("completed_at_utc") if "completed_at_utc" in cols else sql.SQL("NULL::timestamptz")
        tenant = sql.SQL(" AND tenant_id = {}").format(ctx.bind(ctx.tenant_id)) if "tenant_id" in cols else sql.SQL("")
        parts.append(sql.SQL("SELECT {wf}::text AS wf, status, created_at_utc AS created, {done} AS done FROM {t} "
                             "WHERE created_at_utc >= {since} AND created_at_utc < {until}{tenant}").format(
            wf=ctx.bind(name), done=completed, t=_t("workflow", table), since=ctx.bind(ctx.since), until=ctx.bind(ctx.until), tenant=tenant))
    q = sql.SQL(
        """SELECT wf AS c0, to_char(date_trunc('month', created), 'YYYY-MM') AS c1, COUNT(*) AS c2,
                  COUNT(*) FILTER (WHERE status = 3) AS c3,
                  COUNT(*) FILTER (WHERE status IN (0, 1, 2)) AS c4,
                  COUNT(*) FILTER (WHERE status IN (4, 5)) AS c5,
                  round(100.0 * COUNT(*) FILTER (WHERE status = 3) / NULLIF(COUNT(*), 0), 1) AS c6,
                  round((AVG(EXTRACT(EPOCH FROM (done - created)) / 3600.0) FILTER (WHERE status = 3 AND done IS NOT NULL))::numeric, 1) AS c7
           FROM ({u}) s GROUP BY 1, 2 ORDER BY c1 DESC, c0 LIMIT {limit}"""
    ).format(u=sql.SQL(" UNION ALL ").join(parts), limit=sql.Literal(ctx.limit))
    return q, ["Every workflow request is counted, whether it came from the app, a portal or email."]


# Raised By: who submitted the request. Pending With: who has to act on it now (its open transactions'
# users / groups, as in their Inbox).
_SLA_STATUS_COLORS = (("Within SLA", "green"), ("Breached", "red"))
_PENDING_COLS = (Col("Workflow"), Col("Request No"),
                 Col("Status", colors=(("Running", "blue"), ("Pending", "orange"), ("Paused", "gray"))),
                 Col("Stage", color_default="purple"),
                 Col("Priority", colors=(("Low", "gray"), ("Normal", "blue"), ("High", "orange"), ("Critical", "red"),
                                         ("Emergency", "red"))),
                 Col("Raised By"), Col("Raised On", "date", "value"),
                 Col("Pending With"), Col("Pending Since", "date", "value"), Col("With User For"),
                 Col("Last Acted On", "date", "value"), Col("Last Acted Stage"), Col("First Actioner"),
                 Col("Response Due", "date", "value"), Col("Response Time (Hrs)", "number", "value"),
                 Col("Response Status", colors=_SLA_STATUS_COLORS),
                 Col("Resolution Due", "date", "value"), Col("Resolution Time (Hrs)", "number", "value"),
                 Col("Resolution Status", colors=_SLA_STATUS_COLORS),
                 Col("Escalated", colors=(("Yes", "red"),)),
                 Col("Days Pending", "number", "value"), Col("Open For"), Col("Month")) + _REQUEST_LINKS


def _elapsed_text(since: sql.Composable) -> sql.Composable:
    """'2 Days 3 Hours' / '5 Hours' / '54 Minutes' from a timestamp until now (like V5's Days Open)."""
    return sql.SQL(
        "(CASE WHEN {s} IS NULL THEN NULL "
        "WHEN now() - {s} >= interval '1 day' THEN extract(day FROM now() - {s})::int || ' Days ' "
        "|| extract(hour FROM now() - {s})::int || ' Hours' "
        "WHEN now() - {s} >= interval '1 hour' THEN extract(hour FROM now() - {s})::int || ' Hours' "
        "ELSE greatest(extract(minute FROM now() - {s})::int, 0) || ' Minutes' END)").format(s=since)


def _user_email(user_id: sql.Composable) -> sql.Composable:
    """users."Users".Email for a user id stored as uuid or text (NULL when unknown — never the raw id)."""
    return sql.SQL('(SELECT u."Email" FROM users."Users" u WHERE (u."Id")::text = NULLIF(btrim(({})::text), \'\') LIMIT 1)').format(user_id)


def _nonblank(expr: sql.Composable) -> sql.Composable:
    return sql.SQL("NULLIF(btrim(({})::text), '')").format(expr)


async def _pending_workflow_requests(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    tables = await _workflow_tables(ctx, "workflow_instances_", {"id", "status", "created_at_utc"})
    if not tables:
        return _empty(_PENDING_COLS), ["No workflow requests found."]
    has_users = {"Id", "Email"} <= await _columns(ctx.conn, "users", "Users")
    has_groups = {"Id", "Name"} <= await _columns(ctx.conn, "users", "Groups")
    has_timers = {"workflow_instance_id", "scope", "status", "due_at_utc", "transaction_id", "outcome"} <= await _columns(
        ctx.conn, "workflow", "sla_timers")
    parts = []
    for name, table, cols in tables:
        suffix = table.rsplit("_", 1)[1]
        inbox = f"inbox_{suffix}"
        inbox_cols = await _columns(ctx.conn, "workflow", inbox)
        tx_table = f"transaction_{suffix}"
        tx_cols = await _columns(ctx.conn, "workflow", tx_table)
        pf_cols = await _columns(ctx.conn, "workflow", f"process_form_{suffix}")

        # Latest inbox row of the request: its stage, and who acted last (email preferred).
        if "workflow_instance_id" in inbox_cols:
            order = [c for c in ("started_at_utc", "created_at_utc", "transaction_created_at") if c in inbox_cols]
            order_sql = (sql.SQL(" ORDER BY COALESCE({}) DESC NULLS LAST").format(sql.SQL(", ").join(sql.Identifier("mb", c) for c in order))
                         if order else sql.SQL(""))
            latest = sql.SQL("FROM {ib} mb WHERE (mb.workflow_instance_id)::text = (wi.id)::text{o} LIMIT 1").format(
                ib=_t("workflow", inbox), o=order_sql)
            stage = sql.SQL("(SELECT mb.stage::text {})").format(latest) if "stage" in inbox_cols else sql.SQL("NULL::text")
            who = [_nonblank(sql.Identifier("mb", c)) for c in ("activity_user_email", "transaction_created_by_email") if c in inbox_cols]
            if has_users:
                who += [_user_email(sql.Identifier("mb", c)) for c in ("transaction_created_by", "user_id") if c in inbox_cols]
            if "created_by_name" in inbox_cols:
                who.append(_nonblank(sql.Identifier("mb", "created_by_name")))
            action_by = (sql.SQL("(SELECT COALESCE({w}) {l})").format(w=sql.SQL(", ").join(who), l=latest) if who
                         else sql.SQL("NULL::text"))
        else:
            stage = action_by = sql.SQL("NULL::text")

        # Pending With: the users / groups of the request's open transactions (action_status 0, not at
        # an END stage) -- the same rows that put it in their Inbox. Without a transaction table, fall
        # back to the latest inbox row's user.
        if {"workflow_instance_id", "action_status"} <= tx_cols and ("activity_user_id" in tx_cols or "activity_group_id" in tx_cols):
            assignee = []
            if has_users and "activity_user_id" in tx_cols:
                assignee.append(_user_email(sql.SQL("tx.activity_user_id")))
            if has_groups and "activity_group_id" in tx_cols:
                assignee.append(sql.SQL(
                    "(SELECT g.\"Name\" FROM users.\"Groups\" g "
                    "WHERE (g.\"Id\")::text = NULLIF(btrim((tx.activity_group_id)::text), '') LIMIT 1)"))
            not_deleted = sql.SQL(" AND COALESCE(tx.is_deleted, false) = false") if "is_deleted" in tx_cols else sql.SQL("")
            not_end = (sql.SQL(" AND upper(btrim(COALESCE(tx.stage_type::text, ''))) <> 'END'") if "stage_type" in tx_cols
                       else sql.SQL(""))
            pending_with = (sql.SQL(
                "(SELECT string_agg(DISTINCT w, ', ') FROM (SELECT COALESCE({who}) AS w FROM {tx} tx "
                "WHERE (tx.workflow_instance_id)::text = (wi.id)::text AND tx.action_status = 0{nd}{ne}) a WHERE w IS NOT NULL)"
            ).format(who=sql.SQL(", ").join(assignee), tx=_t("workflow", tx_table), nd=not_deleted, ne=not_end)
                if assignee else sql.SQL("NULL::text"))
        else:
            pending_with = action_by

        # Request creator: the user who started it, else the one who created its form entry.
        creators = []
        if has_users and "started_by" in cols:
            creators.append(_user_email(sql.SQL("wi.started_by")))
        if has_users and {"workflow_instance_id", "created_by"} <= pf_cols:
            creators.append(sql.SQL("(SELECT {e} FROM {pf} pf WHERE pf.workflow_instance_id = wi.id LIMIT 1)").format(
                e=_user_email(sql.SQL("pf.created_by")), pf=_t("workflow", f"process_form_{suffix}")))
        created_by = sql.SQL("COALESCE({})").format(sql.SQL(", ").join(creators)) if creators else sql.SQL("NULL::text")

        modified = sql.SQL("wi.last_activity_at_utc") if "last_activity_at_utc" in cols else sql.SQL("NULL::timestamptz")
        ref = sql.SQL("wi.reference_number::text") if "reference_number" in cols else sql.SQL("(wi.id)::text")
        tenant = sql.SQL(" AND wi.tenant_id = {}").format(ctx.bind(ctx.tenant_id)) if "tenant_id" in cols else sql.SQL("")

        # SlaPriority on the request: 0 Low, 1 Normal, 2 High, 3 Critical, 4 Emergency (text kept as-is).
        priority = (sql.SQL("(CASE btrim(wi.priority::text) WHEN '0' THEN 'Low' WHEN '1' THEN 'Normal' WHEN '2' THEN 'High' "
                            "WHEN '3' THEN 'Critical' WHEN '4' THEN 'Emergency' ELSE NULLIF(btrim(wi.priority::text), '') END)")
                    if "priority" in cols else sql.SQL("NULL::text"))
        if "started_by" in cols:  # a starter no longer in Users reads "Unknown user", not an empty cell
            created_by = sql.SQL("COALESCE({}, CASE WHEN wi.started_by IS NOT NULL THEN 'Unknown user' END)").format(created_by)

        # The request's steps (transactions): the open one (pending since), the last completed one, the first actioner.
        tx = _t("workflow", tx_table)
        mine = sql.SQL("(x.workflow_instance_id)::text = (wi.id)::text") + (
            sql.SQL(" AND COALESCE(x.is_deleted, false) = false") if "is_deleted" in tx_cols else sql.SQL(""))
        is_open = sql.SQL(" AND x.action_status = 0") + (
            sql.SQL(" AND upper(btrim(COALESCE(x.stage_type::text, ''))) <> 'END'") if "stage_type" in tx_cols else sql.SQL(""))
        if {"workflow_instance_id", "action_status", "created_at"} <= tx_cols:
            pending_since = sql.SQL("(SELECT MIN(x.created_at) FROM {tx} x WHERE {m}{o})").format(tx=tx, m=mine, o=is_open)
            acted_at = sql.SQL("COALESCE(x.modified_at, x.created_at)") if "modified_at" in tx_cols else sql.SQL("x.created_at")
            last_done = sql.SQL("FROM {tx} x WHERE {m} AND x.action_status <> 0 ORDER BY {a} DESC LIMIT 1").format(
                tx=tx, m=mine, a=acted_at)
            last_on = sql.SQL("COALESCE((SELECT {a} {l}), {mod})").format(a=acted_at, l=last_done, mod=modified)
            last_stage = (sql.SQL("(SELECT x.stage_name::text {})").format(last_done) if "stage_name" in tx_cols
                          else sql.SQL("NULL::text"))
            not_start = (sql.SQL(" AND upper(btrim(COALESCE(x.stage_type::text, ''))) <> 'START'") if "stage_type" in tx_cols
                         else sql.SQL(""))
            first_actioner = (sql.SQL(
                "(SELECT {e} FROM {tx} x WHERE {m} AND x.activity_user_id IS NOT NULL{ns} ORDER BY x.created_at, x.id LIMIT 1)"
            ).format(e=_user_email(sql.SQL("x.activity_user_id")), tx=tx, m=mine, ns=not_start)
                if has_users and "activity_user_id" in tx_cols else sql.SQL("NULL::text"))
        else:
            pending_since = sql.SQL("NULL::timestamptz")
            last_stage = first_actioner = sql.SQL("NULL::text")
            last_on = modified

        # SLA (V6 SLA timers): response = the current step's rules, resolution = the request's; the earliest
        # rule is the deadline, and any fired rule means it was breached.
        if has_timers:
            open_steps = (sql.SQL("(SELECT x.id FROM {tx} x WHERE {m}{o})").format(tx=tx, m=mine, o=is_open)
                          if {"workflow_instance_id", "action_status", "id"} <= tx_cols else sql.SQL("(SELECT NULL::int WHERE false)"))
            sla = sql.SQL(
                "LEFT JOIN LATERAL (SELECT "
                "MIN(st.due_at_utc) FILTER (WHERE st.scope LIKE '%%response' AND st.transaction_id IN {open}) AS resp_due, "
                "bool_or(st.status = 1) FILTER (WHERE st.scope LIKE '%%response' AND st.transaction_id IN {open}) AS resp_fired, "
                "MIN(st.due_at_utc) FILTER (WHERE st.scope LIKE '%%resolution') AS res_due, "
                "bool_or(st.status = 1) FILTER (WHERE st.scope LIKE '%%resolution') AS res_fired, "
                "bool_or(st.status = 1 AND (st.outcome LIKE '%%reassigned to %%' OR st.outcome LIKE '%%moved to stage %%')) "
                "AS escalated "
                "FROM workflow.sla_timers st WHERE (st.workflow_instance_id)::text = (wi.id)::text AND st.status IN (0, 1)) sla ON true"
            ).format(open=open_steps)
        else:
            sla = sql.SQL("LEFT JOIN LATERAL (SELECT NULL::timestamptz AS resp_due, NULL::boolean AS resp_fired, "
                          "NULL::timestamptz AS res_due, NULL::boolean AS res_fired, NULL::boolean AS escalated) sla ON true")

        parts.append(sql.SQL(
            "SELECT {wf}::text AS wf, {ref} AS ref, {status} AS status, {stage} AS stage, {priority} AS priority, "
            "{created_by} AS raised, wi.created_at_utc AS raised_on, "
            "{pending_with} AS pending_with, {pending_since} AS pending_since, {last_on} AS last_on, {last_stage} AS last_stage, "
            "{first_actioner} AS first_actioner, sla.resp_due, sla.resp_fired, sla.res_due, sla.res_fired, sla.escalated, "
            "({asof} - (wi.created_at_utc AT TIME ZONE 'UTC')::date) AS days, (wi.id)::text AS inst, {wf_id} AS wf_id "
            "FROM {t} wi {sla} WHERE wi.status IN (0, 1, 2){tenant}").format(
            wf=ctx.bind(name), ref=ref, status=_status_label(sql.SQL("wi.status")), stage=stage,
            priority=priority, created_by=created_by,
            pending_with=pending_with, pending_since=pending_since, last_on=last_on, last_stage=last_stage,
            first_actioner=first_actioner, sla=sla, asof=ctx.bind(ctx.as_of, "date"), t=_t("workflow", table), tenant=tenant,
            wf_id=sql.SQL("(wi.workflow_id)::text") if "workflow_id" in cols else sql.SQL("NULL::text")))

    def hours_left(due: sql.Composable) -> sql.Composable:
        # Hours to the deadline: positive = still within it, negative = overdue (like V5's +16 / -3).
        return sql.SQL("round((extract(epoch FROM ({d} - now())) / 3600)::numeric)").format(d=due)

    def status_of(due: sql.Composable, fired: sql.Composable) -> sql.Composable:
        return sql.SQL("(CASE WHEN {d} IS NULL THEN NULL WHEN {f} OR {d} < now() THEN 'Breached' ELSE 'Within SLA' END)").format(
            d=due, f=fired)

    q = sql.SQL(
        "SELECT s.wf AS c0, s.ref AS c1, s.status AS c2, s.stage AS c3, s.priority AS c4, "
        "s.raised AS c5, s.raised_on AS c6, s.pending_with AS c7, s.pending_since AS c8, {with_user} AS c9, "
        "s.last_on AS c10, s.last_stage AS c11, s.first_actioner AS c12, "
        "s.resp_due AS c13, {resp_hours} AS c14, {resp_status} AS c15, "
        "s.res_due AS c16, {res_hours} AS c17, {res_status} AS c18, "
        "CASE WHEN s.escalated THEN 'Yes' WHEN s.resp_due IS NOT NULL OR s.res_due IS NOT NULL THEN 'No' END AS c19, "
        "s.days AS c20, {open_for} AS c21, to_char(s.raised_on, 'Mon') || chr(39) || to_char(s.raised_on, 'YY') AS c22, "
        "s.inst AS c23, s.wf_id AS c24 "
        "FROM ({u}) s ORDER BY s.days DESC NULLS LAST, s.wf LIMIT {limit}"
    ).format(with_user=_elapsed_text(sql.SQL("s.pending_since")), open_for=_elapsed_text(sql.SQL("s.raised_on")),
             resp_hours=hours_left(sql.SQL("s.resp_due")), resp_status=status_of(sql.SQL("s.resp_due"), sql.SQL("s.resp_fired")),
             res_hours=hours_left(sql.SQL("s.res_due")), res_status=status_of(sql.SQL("s.res_due"), sql.SQL("s.res_fired")),
             u=sql.SQL(" UNION ALL ").join(parts), limit=sql.Literal(ctx.limit))
    return q, []


# One row per SLA event: a request's response SLA at a stage, or its resolution SLA, for one rule.
# SLA, Result and Stage come first: with Workflow they are the inline filters (short value lists).
_SLA_COLS = (Col("Workflow"), Col("Request No"), Col("SLA"),
             Col("Result", colors=(("Breached", "red"), ("Met", "green"), ("In Progress", "blue"),
                                   ("Skipped (late)", "orange"), ("Failed", "orange"), ("Cancelled", "gray"))),
             Col("Stage", color_default="purple"), Col("Raised By"), Col("Raised On", "date", "value"),
             Col("Due At", "date", "value"), Col("Breached On", "date", "value"), Col("Handled On", "date", "value"),
             Col("Overdue By (Hrs)", "number", "value"),
             Col("Request Status", colors=(("Running", "blue"), ("Pending", "orange"), ("Paused", "gray"),
                                           ("Completed", "green"), ("Failed", "red"), ("Cancelled", "gray"))),
             Col("Pending With"), Col("Escalated To"), Col("Notified"),
             Col("Notifications Sent", "number", "measure"), Col("Notifications Failed", "number", "measure")
             ) + _REQUEST_LINKS

# Outcomes the V6 SLA timer writes (WorkflowSlaTimerService). A cancelled timer met its SLA only when the
# request was handled in time; other reasons (rule removed, workflow unpublished, moved by an earlier rule)
# are "Cancelled". A fired timer's outcome names its escalation: "reassigned to <user id>" / "moved to stage <id>".
_SLA_MET = ("ticket was already acted on%", "ticket is already resolved%")
_SLA_REASSIGNED = r"reassigned to ([0-9A-Fa-f-]{36})"
_SLA_MOVED = r"moved to stage ([^;]+)"
# The timer skips a rule it reaches long after its due time (the SLA job was not running): nobody was notified.
_SLA_SKIPPED = "skipped:%"


async def _workflow_sla_compliance(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    """Every SLA event of the period from the V6 SLA timers (workflow.sla_timers), with the request, who raised
    it, the stage, the result, who it was escalated to and who was notified (workflow.sla_notification_outbox).
    Advanced (SLA Master) SLAs create no timers, so they do not appear."""
    timer_cols = await _columns(ctx.conn, "workflow", "sla_timers")
    if not {"workflow_id", "workflow_instance_id", "scope", "status", "outcome", "created_at_utc", "due_at_utc",
            "transaction_id"} <= timer_cols:
        return _empty(_SLA_COLS), ["No workflow SLA has run yet (no SLA timers)."]
    has_users = {"Id", "Email"} <= await _columns(ctx.conn, "users", "Users")
    has_groups = {"Id", "Name"} <= await _columns(ctx.conn, "users", "Groups")
    has_outbox = {"timer_id", "status", "address"} <= await _columns(ctx.conn, "workflow", "sla_notification_outbox")
    breached_on = sql.SQL("s.processed_at_utc") if "processed_at_utc" in timer_cols else sql.SQL("NULL::timestamptz")

    parts = []
    for name, table, cols in await _workflow_tables(ctx, "workflow_instances_", {"id"}):
        suffix = table.rsplit("_", 1)[1]
        tx_cols = await _columns(ctx.conn, "workflow", f"transaction_{suffix}")
        tx = _t("workflow", f"transaction_{suffix}")
        stage = (sql.SQL("(SELECT x.stage_name::text FROM {tx} x WHERE x.id = t.transaction_id LIMIT 1)").format(tx=tx)
                 if {"id", "stage_name"} <= tx_cols else sql.SQL("NULL::text"))
        # Resolution SLAs cover the whole request: show where it is now (its open step), else the stage it ended at.
        if {"workflow_instance_id", "stage_name", "action_status", "created_at"} <= tx_cols:
            mine = sql.SQL("(x.workflow_instance_id)::text = (t.workflow_instance_id)::text AND x.stage_name IS NOT NULL")
            current_stage = sql.SQL(
                "COALESCE((SELECT x.stage_name::text FROM {tx} x WHERE {m} AND x.action_status = 0 ORDER BY x.created_at DESC LIMIT 1), "
                "(SELECT x.stage_name::text FROM {tx} x WHERE {m} ORDER BY x.created_at DESC, x.id DESC LIMIT 1))").format(
                tx=tx, m=mine)
        else:
            current_stage = sql.SQL("NULL::text")
        moved = (sql.SQL("(SELECT x.stage_name::text FROM {tx} x WHERE x.activity_id::text = substring(t.outcome from {re}) "
                         "AND x.stage_name IS NOT NULL LIMIT 1)").format(tx=tx, re=ctx.bind(_SLA_MOVED))
                 if {"activity_id", "stage_name"} <= tx_cols else sql.SQL("NULL::text"))
        # Raised By: who started the request, else who created its form entry (a started_by user can be gone).
        pf_cols = await _columns(ctx.conn, "workflow", f"process_form_{suffix}")
        raisers = []
        if has_users and "started_by" in cols:
            raisers.append(_user_email(sql.SQL("i.started_by")))
        if has_users and {"workflow_instance_id", "created_by"} <= pf_cols:
            raisers.append(sql.SQL("(SELECT {e} FROM {pf} pf WHERE pf.workflow_instance_id = t.workflow_instance_id LIMIT 1)").format(
                e=_user_email(sql.SQL("pf.created_by")), pf=_t("workflow", f"process_form_{suffix}")))
        # A starter no longer in Users (user removed) reads "Unknown user", not an empty cell.
        if "started_by" in cols:
            raisers.append(sql.SQL("CASE WHEN i.started_by IS NOT NULL THEN 'Unknown user' END"))
        raised = sql.SQL("COALESCE({})").format(sql.SQL(", ").join(raisers)) if raisers else sql.SQL("NULL::text")

        # Handled On: a response SLA's step was acted on (its transaction closed); a resolution SLA's request completed.
        acted_at = sql.SQL("COALESCE(x.modified_at, x.created_at)") if "modified_at" in tx_cols else sql.SQL("x.created_at")
        step_done = (sql.SQL("(SELECT {a} FROM {tx} x WHERE x.id = t.transaction_id AND x.action_status <> 0 LIMIT 1)").format(
            a=acted_at, tx=tx) if {"id", "action_status", "created_at"} <= tx_cols else sql.SQL("NULL::timestamptz"))
        completed = sql.SQL("i.completed_at_utc") if "completed_at_utc" in cols else sql.SQL("NULL::timestamptz")
        handled = sql.SQL("(CASE WHEN t.scope LIKE '%%response' THEN {step} ELSE {done} END)").format(step=step_done, done=completed)
        # Pending With: who has the request now (its open steps' users / groups), while it is still open.
        assignee = []
        if has_users and "activity_user_id" in tx_cols:
            assignee.append(_user_email(sql.SQL("x.activity_user_id")))
        if has_groups and "activity_group_id" in tx_cols:
            assignee.append(sql.SQL(
                "(SELECT g.\"Name\" FROM users.\"Groups\" g WHERE (g.\"Id\")::text = NULLIF(btrim((x.activity_group_id)::text), '') "
                "LIMIT 1)"))
        not_end = (sql.SQL(" AND upper(btrim(COALESCE(x.stage_type::text, ''))) <> 'END'") if "stage_type" in tx_cols
                   else sql.SQL(""))
        pending_with = (sql.SQL(
            "(SELECT string_agg(DISTINCT w, ', ') FROM (SELECT COALESCE({who}) AS w FROM {tx} x "
            "WHERE (x.workflow_instance_id)::text = (t.workflow_instance_id)::text AND x.action_status = 0{ne}) a "
            "WHERE w IS NOT NULL)").format(who=sql.SQL(", ").join(assignee), tx=tx, ne=not_end)
            if assignee and {"workflow_instance_id", "action_status"} <= tx_cols else sql.SQL("NULL::text"))
        req_status = _status_label(sql.SQL("i.status")) if "status" in cols else sql.SQL("NULL::text")
        raised_on = sql.SQL("i.created_at_utc") if "created_at_utc" in cols else sql.SQL("NULL::timestamptz")
        parts.append(sql.SQL(
            "SELECT {wf}::text AS wf, t.*, {ref} AS ref, {raised} AS raised, {stage} AS stage, {moved} AS moved_stage, "
            "{raised_on} AS raised_on, {handled} AS handled_on, {req_status} AS req_status, {pending_with} AS pending_with, "
            "{current_stage} AS current_stage "
            "FROM workflow.sla_timers t LEFT JOIN {inst} i ON i.id = t.workflow_instance_id "
            "WHERE left(replace((t.workflow_id)::text, '-', ''), 8) = {suffix} "
            "AND t.created_at_utc >= {since} AND t.created_at_utc < {until}").format(
            wf=ctx.bind(name), inst=_t("workflow", table), stage=stage, moved=moved,
            ref=sql.SQL("i.reference_number::text") if "reference_number" in cols else sql.SQL("(t.workflow_instance_id)::text"),
            raised=raised, raised_on=raised_on, handled=handled, req_status=req_status, pending_with=pending_with,
            current_stage=current_stage,
            suffix=ctx.bind(suffix),
            since=ctx.bind(ctx.since), until=ctx.bind(ctx.until)))
    if not parts:
        return _empty(_SLA_COLS), ["No workflow SLA has run yet (no SLA timers)."]

    notified = (sql.SQL(
        "(SELECT string_agg(DISTINCT COALESCE(NULLIF(o.address, ''), '-'), ', ') FROM workflow.sla_notification_outbox o "
        "WHERE o.timer_id = s.id)") if has_outbox else sql.SQL("NULL::text"))
    sent, failed = ((sql.SQL("(SELECT COUNT(*) FROM workflow.sla_notification_outbox o WHERE o.timer_id = s.id AND o.status = {})").format(
        sql.Literal(v)) for v in (1, 2)) if has_outbox else (sql.SQL("0::bigint"), sql.SQL("0::bigint")))
    escalated_user = (_user_email(sql.SQL("substring(s.outcome from {})").format(ctx.bind(_SLA_REASSIGNED)))
                      if has_users else sql.SQL("substring(s.outcome from {})").format(ctx.bind(_SLA_REASSIGNED)))
    q = sql.SQL(
        """SELECT s.wf AS c0, s.ref AS c1,
                  CASE s.scope WHEN 'response' THEN 'Response' WHEN 'resolution' THEN 'Resolution'
                       WHEN 'adv-response' THEN 'Response (Advanced)' WHEN 'adv-resolution' THEN 'Resolution (Advanced)'
                       ELSE s.scope END AS c2,
                  CASE s.status WHEN 1 THEN 'Breached' WHEN 0 THEN 'In Progress' WHEN 3 THEN 'Failed'
                       ELSE CASE WHEN s.outcome LIKE {met1} OR s.outcome LIKE {met2} THEN 'Met'
                                 WHEN s.outcome LIKE {skipped} THEN 'Skipped (late)' ELSE 'Cancelled' END END AS c3,
                  CASE WHEN s.scope LIKE '%%response' THEN s.stage ELSE s.current_stage END AS c4,
                  s.raised AS c5, s.raised_on AS c6,
                  s.due_at_utc AS c7, CASE WHEN s.status = 1 THEN {breached_on} END AS c8, s.handled_on AS c9,
                  -- Overdue By: how late a breach is, until it was handled or until now while still open.
                  CASE WHEN s.status = 1 THEN round((extract(epoch FROM (COALESCE(s.handled_on, now()) - s.due_at_utc)) / 3600)::numeric, 1)
                       END AS c10,
                  s.req_status AS c11,
                  CASE WHEN s.req_status IN ('Pending', 'Running', 'Paused') THEN s.pending_with END AS c12,
                  CASE WHEN s.status = 1 THEN COALESCE(
                       {escalated_user},
                       'Stage: ' || COALESCE(s.moved_stage, substring(s.outcome from {moved_re}))) END AS c13,
                  {notified} AS c14, {sent} AS c15, {failed} AS c16,
                  (s.workflow_instance_id)::text AS c17, (s.workflow_id)::text AS c18
           FROM ({u}) s
           ORDER BY s.due_at_utc DESC, s.wf, s.ref LIMIT {limit}"""
    ).format(met1=ctx.bind(_SLA_MET[0]), met2=ctx.bind(_SLA_MET[1]), skipped=ctx.bind(_SLA_SKIPPED),
             escalated_user=escalated_user, breached_on=breached_on,
             moved_re=ctx.bind(_SLA_MOVED), notified=notified, sent=sent, failed=failed,
             u=sql.SQL(" UNION ALL ").join(parts), limit=sql.Literal(ctx.limit))
    return q, []


_LOGIN_COLS = (Col("User"), Col("Logins", "number", "measure", True), Col("Web", "number", "measure", True),
               Col("Mobile", "number", "measure", True), Col("Last Login", "date", "value"), Col("Failed Logins", "number", "measure", True),
               Col("Warnings", "number", "measure", True), Col("Permission Changes", "number", "measure", True))


async def _user_login_security(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    has_login = {"Email", "LoggedFrom", "IpAddress", "CreatedAtUtc", "TenantId"} <= await _columns(ctx.conn, "auth", "LoginHistory")
    event_cols = await _columns(ctx.conn, "activitylog", "EventLogs")
    has_events = {"UserEmail", "Category", "Severity", "EventType", "CreatedAtUtc", "TenantId"} <= event_cols
    # Failed Logins: security events of a rejected sign-in ("Failed login attempt", or a 401 on a login path).
    failed = [""""EventTitle" ILIKE '%%failed login%%'""" if "EventTitle" in event_cols else None,
              """("StatusCode" = 401 AND "Path" ILIKE '%%login%%')""" if {"StatusCode", "Path"} <= event_cols else None]
    failed_login = sql.SQL(" OR ".join(f for f in failed if f) or "false")
    if not (has_login or has_events):
        return _empty(_LOGIN_COLS), ["No login or activity logs found."]
    login = sql.SQL(
        """SELECT lower("Email") AS email, COUNT(*) AS logins, COUNT(*) FILTER (WHERE "LoggedFrom" = 'WEB') AS web,
                  COUNT(*) FILTER (WHERE "LoggedFrom" = 'MOBILE') AS mobile, MAX("CreatedAtUtc") AS last_login
           FROM auth."LoginHistory" WHERE "TenantId" = {tid} AND "CreatedAtUtc" >= {since} AND "CreatedAtUtc" < {until} GROUP BY 1"""
    ) if has_login else sql.SQL(
        "SELECT NULL::text AS email, 0::bigint AS logins, 0::bigint AS web, 0::bigint AS mobile, NULL::timestamptz AS last_login WHERE false")
    events = sql.SQL(
        """SELECT lower("UserEmail") AS email, COUNT(*) FILTER (WHERE "Category" = 'Security' AND ({failed_login})) AS sec,
                  COUNT(*) FILTER (WHERE "Severity" = 'Warning') AS warn,
                  COUNT(*) FILTER (WHERE "EventType" = 'Permission Changed') AS perm
           FROM activitylog."EventLogs" WHERE "TenantId" = {tid} AND "CreatedAtUtc" >= {since} AND "CreatedAtUtc" < {until}
             AND "UserEmail" IS NOT NULL GROUP BY 1"""
    ) if has_events else sql.SQL(
        "SELECT NULL::text AS email, 0::bigint AS sec, 0::bigint AS warn, 0::bigint AS perm WHERE false")
    args = {"tid": ctx.bind(ctx.tenant_id), "since": ctx.bind(ctx.since), "until": ctx.bind(ctx.until)}
    q = sql.SQL(
        """WITH l AS ({login}), e AS ({events})
           SELECT COALESCE(l.email, e.email) AS c0, COALESCE(l.logins, 0) AS c1, COALESCE(l.web, 0) AS c2, COALESCE(l.mobile, 0) AS c3,
                  l.last_login AS c4, COALESCE(e.sec, 0) AS c5,
                  COALESCE(e.warn, 0) AS c6, COALESCE(e.perm, 0) AS c7
           FROM l FULL JOIN e ON e.email = l.email
           ORDER BY c5 DESC, c1 DESC, c0 LIMIT {limit}"""
    ).format(login=login.format(**args), events=events.format(failed_login=failed_login, **args), limit=sql.Literal(ctx.limit))
    return q, ["Sign-ins are recorded in your live workspace, so a sandbox shows none."]


_DOC_COLS = (Col("Document"), Col("Repository"), Col("Updated On", "date", "value"), Col("Activity"),
             Col("Details"), Col("Action By")) + _FILE_LINKS

# Built-in columns of a repository items table; every other column is an index (metadata) field.
_ITEM_BUILTIN = {
    "id", "tenant_id", "repository_id", "folder_id", "storage_provider_id", "file_path", "file_name", "file_type",
    "file_size", "total_pages", "is_verified", "status", "ocr_score", "ai_status", "ocr_text", "ocr_json",
    "summary_json", "workflow_instance_id", "active_item", "created_at_utc", "modified_at_utc", "created_by",
    "modified_by", "is_deleted", "file_version", "Month", "Year", "Date",
}
_HISTORY_COLS = {"history_id", "history_operation", "history_recorded_at"}
_MAX_INDEX_FIELDS = 60  # index fields compared per repository


def _doc_change_part(
    ctx: _Ctx, repo_id: uuid.UUID, repo_name: str, items_table: str, cols: set[str], labels: dict[str, str],
    has_folders: bool,
) -> sql.Composable:
    """Activity rows of one repository from its items_<x>_history table.

    The history trigger stores a document's values *before* each change (operation U) or before
    deletion (D). So a history row is the "before" picture; the "after" picture is the item's next
    history row, or the current item when there is none. Comparing the two names what was done.
    """
    def old(c: str) -> sql.Composable:
        return sql.SQL("(h.{})::text").format(sql.Identifier(c))

    def new(c: str) -> sql.Composable:
        return sql.SQL("(CASE WHEN h.next_hid IS NULL THEN (c.{c})::text ELSE (nx.{c})::text END)").format(c=sql.Identifier(c))

    def norm(expr: sql.Composable) -> sql.Composable:
        # JSON values (e.g. extracted line items) are re-serialized with different spacing; ignore it.
        return sql.SQL(r"(CASE WHEN {e} ~ '^\s*[\[{{]' THEN regexp_replace({e}, '\s+', '', 'g') ELSE {e} END)").format(e=expr)

    def changed(*names: str) -> sql.Composable:
        present = [n for n in names if n in cols]
        if not present:
            return sql.SQL("false")
        return sql.SQL(" OR ").join(sql.SQL("({} IS DISTINCT FROM {})").format(norm(old(n)), norm(new(n))) for n in present)

    index_fields = [c for c in sorted(cols) if c not in _ITEM_BUILTIN and c not in _HISTORY_COLS][:_MAX_INDEX_FIELDS]

    def folder_name(expr: sql.Composable) -> sql.Composable:
        if not has_folders:
            return sql.SQL("NULL::text")
        return sql.SQL('(SELECT f."Name" FROM repository."Folders" f WHERE (f."Id")::text = {})').format(expr)

    actions = [
        sql.SQL("CASE WHEN {} THEN CASE WHEN {} = 'true' THEN 'Deleted' ELSE 'Restored' END END").format(
            changed("is_deleted"), new("is_deleted")) if "is_deleted" in cols else None,
        sql.SQL("CASE WHEN {} THEN CASE WHEN {} IS NULL THEN 'Unlinked from request' ELSE 'Linked to request' END END").format(
            changed("workflow_instance_id"), new("workflow_instance_id")) if "workflow_instance_id" in cols else None,
        sql.SQL("CASE WHEN {} THEN 'Moved' END").format(changed("folder_id")),
        sql.SQL("CASE WHEN {} THEN 'Renamed' END").format(changed("file_name")),
        sql.SQL("CASE WHEN {} THEN 'New version' END").format(changed("file_version", "file_size")),
        sql.SQL("CASE WHEN {} THEN 'Text extracted (OCR)' END").format(changed("ocr_text", "ocr_json")),
        sql.SQL("CASE WHEN {} THEN 'AI summary generated' END").format(changed("summary_json")),
        sql.SQL("CASE WHEN {} THEN 'Status changed' END").format(changed("status", "ai_status", "is_verified", "ocr_score")),
        # First time the index fields get values (after upload / archive): "Indexed"; later edits: "Index updated".
        sql.SQL("CASE WHEN {} THEN CASE WHEN {} THEN 'Indexed' ELSE 'Index updated' END END").format(
            changed(*index_fields),
            sql.SQL(" AND ").join(sql.SQL("NULLIF(btrim({}), '') IS NULL").format(old(f)) for f in index_fields))
        if index_fields else None,
    ]
    details = [
        sql.SQL("CASE WHEN {ch} AND {n} IS NOT NULL THEN 'Request ' || COALESCE((SELECT r.ref FROM insts r WHERE r.wi_id = {n}), {n}) END").format(
            ch=changed("workflow_instance_id"), n=new("workflow_instance_id")) if "workflow_instance_id" in cols else None,
        sql.SQL("CASE WHEN {} THEN 'to ' || COALESCE({}, '-') END").format(changed("folder_id"), folder_name(new("folder_id")))
        if "folder_id" in cols else None,
        sql.SQL("CASE WHEN {} THEN 'from ' || COALESCE({}, '-') END").format(changed("file_name"), old("file_name"))
        if "file_name" in cols else None,
        sql.SQL("CASE WHEN {} THEN 'status ' || COALESCE({}, '-') || ' -> ' || COALESCE({}, '-') END").format(
            changed("status"), old("status"), new("status")) if "status" in cols else None,
    ] + [
        sql.SQL(r"CASE WHEN {ch} THEN {lbl} || CASE WHEN {n} ~ '^\s*[\[{{]' THEN ': updated' ELSE ': ' || "
                "COALESCE(NULLIF(left({o}, 40), ''), '-') || ' -> ' || COALESCE(NULLIF(left({n}, 40), ''), '-') END END").format(
            ch=changed(f), lbl=ctx.bind(labels.get(f.lower(), f)), o=old(f), n=new(f))
        for f in index_fields
    ]
    activity = sql.SQL("concat_ws(', ', {})").format(sql.SQL(", ").join(a for a in actions if a is not None))
    detail = sql.SQL("concat_ws('; ', {})").format(sql.SQL(", ").join(d for d in details if d is not None) or sql.SQL("NULL"))
    by = (sql.SQL("COALESCE(CASE WHEN h.next_hid IS NULL THEN c.modified_by ELSE nx.modified_by END, h.modified_by, h.created_by)")
          if {"modified_by", "created_by"} <= cols else sql.SQL("NULL::uuid"))
    hist = _t("repository", f"{items_table}_history")
    return sql.SQL(
        "SELECT h.history_recorded_at AS at, {repo}::text AS repo, {folder} AS folder, h.file_name::text AS doc, "
        "CASE WHEN upper(btrim(h.history_operation::text)) IN ('D', 'DELETE') THEN 'Deleted' "
        "ELSE COALESCE(NULLIF({activity}, ''), 'Saved (no changes)') END AS activity, "
        "CASE WHEN upper(btrim(h.history_operation::text)) IN ('D', 'DELETE') THEN NULL ELSE NULLIF(left({detail}, 500), '') END AS details, "
        "{by} AS by_id, (h.id)::text AS item_id, {rid}::text AS repo_id "
        "FROM (SELECT x.*, lead(x.history_id) OVER (PARTITION BY x.id ORDER BY x.history_recorded_at, x.history_id) AS next_hid "
        "      FROM {hist} x WHERE x.history_recorded_at >= {since} AND x.history_recorded_at < {until}) h "
        "LEFT JOIN {hist} nx ON nx.history_id = h.next_hid "
        "LEFT JOIN {items} c ON h.next_hid IS NULL AND c.id = h.id"
    ).format(
        repo=ctx.bind(repo_name), folder=folder_name(sql.SQL("(h.folder_id)::text")), activity=activity, detail=detail,
        by=by, rid=ctx.bind(str(repo_id)), hist=hist, items=_t("repository", items_table),
        since=ctx.bind(ctx.since), until=ctx.bind(ctx.until),
    )


async def _document_recent_activity(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    if not {"Id", "Name", "ItemsTableName", "TenantId", "IsDeleted"} <= await _columns(ctx.conn, "repository", "Repositories"):
        return _empty(_DOC_COLS), ["This organization has no document repositories."]
    cur = await ctx.conn.execute(
        """SELECT "Id", "Name", "ItemsTableName" FROM repository."Repositories"
           WHERE "TenantId" = %s AND "IsDeleted" = false ORDER BY "Name" """,
        (ctx.tenant_id,),
    )
    repos = await cur.fetchall()
    has_folders = bool(await _columns(ctx.conn, "repository", "Folders"))
    has_users = bool(await _columns(ctx.conn, "users", "Users"))
    has_field_names = {"RepositoryId", "Name", "SqlColumnName"} <= await _columns(ctx.conn, "repository", "RepositoryFields")

    parts = []
    for repo_id, repo_name, items_table in repos:
        if not items_table or not _ITEMS_TABLE.match(items_table):
            continue
        item_cols = await _columns(ctx.conn, "repository", items_table)
        hist_cols = await _columns(ctx.conn, "repository", f"{items_table}_history")
        if not {"id", "file_name"} <= item_cols:
            continue
        # New documents: the item's own creation (the history trigger only records changes). A file
        # moved in from the upload & index screen was archived (its stage row points to the item);
        # anything else was uploaded straight into the folder.
        stage_table = f"{items_table}_stage"
        archived = (sql.SQL("EXISTS (SELECT 1 FROM {} s WHERE s.promoted_item_id = c.id)").format(_t("repository", stage_table))
                    if "promoted_item_id" in await _columns(ctx.conn, "repository", stage_table) else sql.SQL("false"))
        if "created_at_utc" in item_cols:
            parts.append(sql.SQL(
                "SELECT c.created_at_utc AS at, {repo}::text AS repo, {folder} AS folder, c.file_name::text AS doc, "
                "CASE WHEN {archived} THEN 'Archived' ELSE 'Uploaded' END AS activity, {ftype} AS details, {by} AS by_id, "
                "(c.id)::text AS item_id, {rid}::text AS repo_id "
                "FROM {items} c WHERE c.created_at_utc >= {since} AND c.created_at_utc < {until}").format(
                repo=ctx.bind(repo_name), archived=archived,
                folder=(sql.SQL('(SELECT f."Name" FROM repository."Folders" f WHERE f."Id" = c.folder_id)')
                        if has_folders and "folder_id" in item_cols else sql.SQL("NULL::text")),
                ftype=sql.SQL("c.file_type::text") if "file_type" in item_cols else sql.SQL("NULL::text"),
                by=sql.SQL("c.created_by") if "created_by" in item_cols else sql.SQL("NULL::uuid"),
                rid=ctx.bind(str(repo_id)), items=_t("repository", items_table),
                since=ctx.bind(ctx.since), until=ctx.bind(ctx.until)))
        if {"history_id", "history_operation", "history_recorded_at"} <= hist_cols:
            labels: dict[str, str] = {}
            if has_field_names:
                rows = await (await ctx.conn.execute(
                    'SELECT "SqlColumnName", "Name" FROM repository."RepositoryFields" WHERE "RepositoryId" = %s',
                    (repo_id,))).fetchall()
                labels = {str(c).lower(): str(n) for c, n in rows if c and n}
            parts.append(_doc_change_part(ctx, repo_id, repo_name, items_table, item_cols & hist_cols, labels,
                                          has_folders))
    if not parts:
        return _empty(_DOC_COLS), ["No document activity is recorded for this organization."]

    # request id -> Request No, for "Linked to request" details
    inst_parts = [
        sql.SQL("SELECT (w.id)::text AS wi_id, {ref} AS ref FROM {t} w").format(
            ref=sql.SQL("w.reference_number::text") if "reference_number" in cols else sql.SQL("(w.id)::text"),
            t=_t("workflow", table))
        for _, table, cols in await _workflow_tables(ctx, "workflow_instances_", {"id"})
    ]
    insts = sql.SQL(" UNION ALL ").join(inst_parts) if inst_parts else sql.SQL(
        "SELECT NULL::text AS wi_id, NULL::text AS ref WHERE false")
    user = (sql.SQL('COALESCE((SELECT u."Email" FROM users."Users" u WHERE (u."Id")::text = (s.by_id)::text), (s.by_id)::text)')
            if has_users else sql.SQL("(s.by_id)::text"))
    q = sql.SQL(
        "WITH insts AS ({insts}) "
        "SELECT s.doc AS c0, s.repo AS c1, s.at AS c2, s.activity AS c3, s.details AS c4, {user} AS c5, "
        "s.item_id AS c6, s.repo_id AS c7 FROM ({u}) s ORDER BY s.at DESC LIMIT {limit}"
    ).format(insts=insts, user=user, u=sql.SQL(" UNION ALL ").join(parts), limit=sql.Literal(ctx.limit))
    return q, []


# ---------------------------------------------------------------------------------------------
# Drill-down: one user's logins and security events (User Login and Security Activity)
# ---------------------------------------------------------------------------------------------

_BROWSERS = (("Edg/", "Edge"), ("OPR/", "Opera"), ("Chrome/", "Chrome"), ("Firefox/", "Firefox"), ("Safari/", "Safari"))
_SYSTEMS = (("Windows", "Windows"), ("Android", "Android"), ("iPhone", "iOS"), ("iPad", "iOS"), ("Mac OS X", "macOS"),
            ("Linux", "Linux"))
# The mobile app's own HTTP clients (no browser): iOS sends CFNetwork / Darwin, Android okhttp / Dalvik.
_APP_SYSTEMS = (("CFNetwork", "iOS"), ("Darwin", "iOS"), ("okhttp", "Android"), ("Dalvik", "Android"))


def device_label(user_agent: str | None) -> str | None:
    """'Chrome on Windows' from a user-agent; the raw text (short) when it is not a browser (a mobile app)."""
    ua = (user_agent or "").strip()
    if not ua:
        return None
    browser = next((name for token, name in _BROWSERS if token in ua), None)
    system = next((name for token, name in _SYSTEMS if token in ua), None)
    if browser and system:
        return f"{browser} on {system}"
    app_system = next((name for token, name in _APP_SYSTEMS if token in ua), None)
    if not browser and app_system:
        return f"App on {app_system}"
    return browser or system or ua[:60]


async def user_login_activity(conn: AsyncConnection, tenant_id: uuid.UUID, email: str, *, as_of: date,
                              limit: int = 500, include_actions: bool = False) -> dict:
    """Every login and security event of one user in the report's window (the User Login and Security
    Activity report counts them per user; this lists them). IP addresses are not returned.
    include_actions: also every activity-log entry of the window (for the export), oldest first."""
    template = TEMPLATES["user_login_security"]
    until = datetime.combine(as_of + timedelta(days=1), time.min, tzinfo=timezone.utc)
    since = until - timedelta(days=template.window_days)
    who = email.strip().lower()
    logins: list[dict] = []
    if {"Email", "LoggedFrom", "IpAddress", "CreatedAtUtc", "TenantId"} <= await _columns(conn, "auth", "LoginHistory"):
        agent = 'NULLIF(btrim("UserAgent"), \'\')' if "UserAgent" in await _columns(conn, "auth", "LoginHistory") else "NULL"
        cur = await conn.execute(
            f"""SELECT "CreatedAtUtc", "LoggedFrom", {agent} FROM auth."LoginHistory"
                WHERE "TenantId" = %s AND lower("Email") = %s AND "CreatedAtUtc" >= %s AND "CreatedAtUtc" < %s
                ORDER BY "CreatedAtUtc" DESC LIMIT %s""",
            (tenant_id, who, since, until, limit),
        )
        logins = [
            {"at": at.isoformat() if at else None,
             "channel": {"WEB": "Web", "MOBILE": "Mobile"}.get(str(channel or "").upper(), channel),
             "device": device_label(ua)}
            for at, channel, ua in await cur.fetchall()
        ]
    events: list[dict] = []
    if {"UserEmail", "Category", "Severity", "EventType", "CreatedAtUtc", "TenantId"} <= await _columns(
            conn, "activitylog", "EventLogs"):
        cols = await _columns(conn, "activitylog", "EventLogs")
        title = '"EventTitle"' if "EventTitle" in cols else '"EventType"'
        # The same events the report counts: Security, Warning and permission changes.
        cur = await conn.execute(
            f"""SELECT "CreatedAtUtc", {title}, "EventType", "Category", "Severity" FROM activitylog."EventLogs"
                WHERE "TenantId" = %s AND lower("UserEmail") = %s AND "CreatedAtUtc" >= %s AND "CreatedAtUtc" < %s
                  AND ("Category" = 'Security' OR "Severity" = 'Warning' OR "EventType" = 'Permission Changed')
                ORDER BY "CreatedAtUtc" DESC LIMIT %s""",
            (tenant_id, who, since, until, limit),
        )
        events = [
            {"at": at.isoformat() if at else None, "event": ttl or etype, "type": etype, "category": cat,
             "severity": sev}
            for at, ttl, etype, cat, sev in await cur.fetchall()
        ]
    result = {"email": who, "since": since.isoformat(), "until": until.isoformat(), "logins": logins, "events": events}
    if include_actions:
        result["actions"] = await _user_actions(conn, tenant_id, who, since, until, limit=5000)
    return result


async def _user_actions(conn: AsyncConnection, tenant_id: uuid.UUID, who: str, since: datetime, until: datetime,
                        *, limit: int) -> list[dict]:
    """Every activity-log entry of a user between two times, oldest first (no IP)."""
    cols = await _columns(conn, "activitylog", "EventLogs")
    if not {"UserEmail", "CreatedAtUtc", "TenantId"} <= cols:
        return []

    def col(name: str) -> str:
        return f'"{name}"' if name in cols else "NULL"
    cur = await conn.execute(
        f"""SELECT "CreatedAtUtc", {col("EventTitle")}, {col("EventType")}, {col("Category")}, {col("Severity")},
                   {col("HttpMethod")}, {col("Path")}, {col("StatusCode")}
            FROM activitylog."EventLogs"
            WHERE "TenantId" = %s AND lower("UserEmail") = %s AND "CreatedAtUtc" >= %s AND "CreatedAtUtc" < %s
            ORDER BY "CreatedAtUtc" LIMIT %s""",
        (tenant_id, who, since, until, limit),
    )
    return [
        {"at": at.isoformat() if at else None, "event": title or etype, "type": etype, "category": cat,
         "severity": sev, "method": method, "path": path, "status": status}
        for at, title, etype, cat, sev, method, path, status in await cur.fetchall()
    ]


# A login "session" lasts until the user's next login, at most this long (no logout is recorded).
_SESSION_MAX = timedelta(hours=8)


async def user_login_session(conn: AsyncConnection, tenant_id: uuid.UUID, email: str, *, login_at: datetime,
                             limit: int = 300) -> dict:
    """What a user did in one login session: every activity-log entry from that login until their next login
    (at most 8 hours), oldest first."""
    who = email.strip().lower()
    until = login_at + _SESSION_MAX
    if {"Email", "CreatedAtUtc", "TenantId"} <= await _columns(conn, "auth", "LoginHistory"):
        cur = await conn.execute(
            """SELECT MIN("CreatedAtUtc") FROM auth."LoginHistory"
               WHERE "TenantId" = %s AND lower("Email") = %s AND "CreatedAtUtc" > %s""",
            (tenant_id, who, login_at),
        )
        nxt = (await cur.fetchone())[0]
        if nxt is not None and nxt < until:
            until = nxt
    actions = await _user_actions(conn, tenant_id, who, login_at, until, limit=limit)
    return {"email": who, "from": login_at.isoformat(), "until": until.isoformat(), "actions": actions}


TEMPLATES: dict[str, Template] = {t.key: t for t in (
    Template("ai_credit_consumption", "AI Credit Consumption",
             "AI credits used per request and skill (AP agent), plus AI summary, OCR and intelligent upload credits from billing, over the last 90 days.", "tenant", 90, _CREDIT_COLS, _ai_credit_consumption),
    Template("portal_submission_performance", "Request Submission Performance",
             "All requests submitted (app, portal and email) per workflow and month: completed, pending, failed, completion "
             "rate and average completion time (last 12 months).", "all_workflows", 365, _PORTAL_COLS, _portal_submission_performance),
    Template("user_login_security", "User Login and Security Activity",
             "Logins (web/mobile), failed login attempts, warnings and permission changes per user over the last 30 days.",
             "tenant", 30, _LOGIN_COLS, _user_login_security),
    Template("workflow_sla_compliance", "Workflow SLA Compliance",
             "Response and resolution SLA met vs breached, in progress, escalations, compliance % and SLA notifications sent "
             "per workflow (last 90 days).",
             "all_workflows", 90, _SLA_COLS, _workflow_sla_compliance),
    Template("pending_workflow_requests", "Pending Workflow Requests",
             "All open (pending, running, paused) requests across workflows with current stage and days pending.",
             "all_workflows", 0, _PENDING_COLS, _pending_workflow_requests),
    Template("document_recent_activity", "Document Recent Activity",
             "What was done to each document across all repositories and folders over the last 30 days: uploaded, "
             "index fields updated (old -> new), linked to a request, text extracted, moved, renamed, deleted...",
             "all_repositories", 30, _DOC_COLS, _document_recent_activity),
)}


# -- on-demand reports ---------------------------------------------------------------------
# Same fixed, no-LLM templates, but created only when a user asks (Report Builder quick idea),
# once per workflow. Never installed as tenant defaults.

_AGENT_COLS = (Col("Started", "date", "value"), Col("Request No"), Col("AI Agent"), Col("Workflow Step"),
               Col("Result"), Col("Moved To"), Col("Completed At", "date", "value"),
               Col("Duration (s)", "number", "measure"),
               Col("Status", colors=(("Succeeded", "green"), ("Success", "green"), ("Failed", "red")),
                   color_default="gray"),
               Col("Error")) + _REQUEST_LINKS

# Workflow step types each agent runs as (same as the API's AgentActivityStore.StageTypesOfAgent).
# Any other agent: the nearest step whose type contains AGENT.
_AGENT_STAGE_TYPES = {"classification": ["CLASSIFICATION_AGENT"], "ocr": ["OCR", "OCR_AGENT"],
                      "ramco_ocr": ["OCR", "OCR_AGENT"], "ftp": ["FTP_AGENT", "FTP"]}


def _agent_stage_match(type_expr: str) -> sql.Composable:
    """SQL: the step type (upper-cased) belongs to al.agent_name's step."""
    cases = " ".join(
        "WHEN '{}' THEN ARRAY[{}]".format(agent, ", ".join(f"'{t}'" for t in types))
        for agent, types in _AGENT_STAGE_TYPES.items())
    known = ", ".join(f"'{a}'" for a in _AGENT_STAGE_TYPES)
    return sql.SQL(
        f"(upper(coalesce({type_expr}, '')) = ANY(CASE lower(al.agent_name) {cases} ELSE ARRAY[]::text[] END)"
        f" OR (lower(al.agent_name) NOT IN ({known}) AND upper(coalesce({type_expr}, '')) LIKE '%%AGENT%%'))")


# Agent Builder run status -> the label the report shows (the built-in agents already log "Success" / "Failed").
_BUILDER_STATUS = sql.SQL(
    "CASE r.status WHEN 'succeeded' THEN 'Succeeded' WHEN 'failed' THEN 'Failed' WHEN 'review' THEN 'Needs review' "
    "WHEN 'running' THEN 'Running' WHEN 'queued' THEN 'Queued' ELSE initcap(r.status) END")
_BUILDER_RUN_COLS = {"tenant_id", "agent_version_id", "workflow_id", "instance_id", "status", "started_at",
                     "finished_at", "error"}


async def _agent_runs(ctx: _Ctx) -> sql.Composable | None:
    """SQL for one workflow's agent runs, in one shape (instance_id, agent_name, started_at_utc, finished_at_utc,
    duration_ms, status, error_type, builder): the built-in agents (ai.agent_request_logs) and the agents made in
    Agent Builder (agents.run). A table that is missing or that the report login cannot read is left out.
    None when neither can be read."""
    parts: list[sql.Composable] = []
    log_cols = await _columns(ctx.conn, "ai", "agent_request_logs")
    if {"tenant_id", "workflow_id", "instance_id", "agent_name", "started_at_utc"} <= log_cols:
        parts.append(sql.SQL(
            """SELECT l.instance_id, l.agent_name, l.started_at_utc, l.finished_at_utc, l.duration_ms,
                      l.status, l.error_type, false AS builder
               FROM ai.agent_request_logs l WHERE l.tenant_id = {tid} AND l.workflow_id = {wf}"""
        ).format(tid=ctx.bind(ctx.tenant_id), wf=ctx.bind(ctx.workflow_id)))
    if (_BUILDER_RUN_COLS <= await _columns(ctx.conn, "agents", "run")
            and {"id", "agent_id"} <= await _columns(ctx.conn, "agents", "agent_version")
            and {"id", "name"} <= await _columns(ctx.conn, "agents", "agent")):
        # workflow_id / instance_id are text here; an instance id that is not a uuid is left empty.
        parts.append(sql.SQL(
            r"""SELECT CASE WHEN r.instance_id ~* '^[0-9a-f]{{8}}-[0-9a-f]{{4}}-[0-9a-f]{{4}}-[0-9a-f]{{4}}-[0-9a-f]{{12}}$'
                            THEN r.instance_id::uuid END AS instance_id,
                       a.name::text AS agent_name, r.started_at AS started_at_utc, r.finished_at AS finished_at_utc,
                       (extract(epoch FROM (r.finished_at - r.started_at)) * 1000)::int AS duration_ms,
                       {status} AS status, NULLIF(btrim(r.error), '') AS error_type, true AS builder
                FROM agents.run r
                JOIN agents.agent_version v ON v.id = r.agent_version_id
                JOIN agents.agent a ON a.id = v.agent_id
                WHERE lower(r.tenant_id) = lower({tid}) AND lower(r.workflow_id) = lower({wf})"""
        ).format(status=_BUILDER_STATUS, tid=ctx.bind(str(ctx.tenant_id)), wf=ctx.bind(str(ctx.workflow_id))))
    if not parts:
        return None
    return sql.SQL(" UNION ALL ").join(parts)


async def _workflow_agent_activity(ctx: _Ctx) -> tuple[sql.Composable, list[str]]:
    """Every AI agent run of one workflow, newest first -- the built-in agents and the ones made in Agent Builder --
    with what the request's history says about it (the step it ran as, that step's result, where the request went
    next) -- the Agent Activity popup's view."""
    if ctx.workflow_id is None:
        return _empty(_AGENT_COLS), ["No workflow selected."]
    runs = await _agent_runs(ctx)
    if runs is None:
        return _empty(_AGENT_COLS), ["No AI agent activity has been recorded yet."]
    suffix = str(ctx.workflow_id).replace("-", "")[:8].lower()
    ok = bool(_TABLE_SUFFIX.match(suffix))
    instances, transactions, validation = (f"workflow_instances_{suffix}", f"transaction_{suffix}",
                                           f"agent_data_validation_{suffix}")

    request_no = sql.SQL("NULL::text")
    if ok and {"id", "reference_number"} <= await _columns(ctx.conn, "workflow", instances):
        request_no = sql.SQL("(SELECT wi.reference_number::text FROM {} wi WHERE wi.id = al.instance_id LIMIT 1)").format(
            _t("workflow", instances))

    step_join = sql.SQL("LEFT JOIN LATERAL (SELECT NULL::bigint AS id, NULL::text AS stage_name, NULL::text AS review) st ON true "
                        "LEFT JOIN LATERAL (SELECT NULL::text AS stage_name) nx ON true")
    if ok and {"id", "workflow_instance_id", "created_at", "stage_name", "stage_type", "review"} <= await _columns(
            ctx.conn, "workflow", transactions):
        tx = _t("workflow", transactions)
        step_join = sql.SQL(
            """LEFT JOIN LATERAL (
                 SELECT t.id, t.stage_name::text AS stage_name, NULLIF(btrim(t.review::text), '') AS review FROM {tx} t
                 WHERE t.workflow_instance_id = al.instance_id AND {match}
                 ORDER BY abs(extract(epoch FROM (t.created_at::timestamptz - al.started_at_utc))) LIMIT 1) st ON true
               LEFT JOIN LATERAL (
                 SELECT t2.stage_name::text AS stage_name FROM {tx} t2
                 WHERE t2.workflow_instance_id = al.instance_id AND t2.id > st.id ORDER BY t2.id LIMIT 1) nx ON true"""
        ).format(tx=tx, match=_agent_stage_match("t.stage_type"))

    error = sql.SQL("al.error_type")
    v_cols = await _columns(ctx.conn, "workflow", validation) if ok else set()
    if {"id", "process_id", "type", "agent_response"} <= v_cols:
        live = sql.SQL("AND NOT coalesce(v.is_deleted, false)") if "is_deleted" in v_cols else sql.SQL("")
        # The error the agent saved ("ERROR" / "ERROR CODE"), read as text so a bad JSON value cannot fail the report.
        # An Agent Builder run keeps its own error; the step's saved error is for the built-in agents.
        error = sql.SQL(
            r"""CASE WHEN al.builder THEN al.error_type ELSE COALESCE((SELECT NULLIF(btrim(substring(v.agent_response::text FROM '"ERROR(?: CODE)?"\s*:\s*"([^"]*)"')), '')
                FROM {v} v WHERE v.process_id = al.instance_id AND {match} {live}
                ORDER BY v.id DESC LIMIT 1), al.error_type) END"""
        ).format(v=_t("workflow", validation), match=_agent_stage_match("v.type"), live=live)

    q = sql.SQL(
        """SELECT al.started_at_utc AS c0, {request_no} AS c1, al.agent_name AS c2, st.stage_name AS c3,
                  st.review AS c4, nx.stage_name AS c5, al.finished_at_utc AS c6,
                  ROUND((al.duration_ms)::numeric / 1000, 2) AS c7, al.status AS c8, {error} AS c9,
                  (al.instance_id)::text AS c10, {wf}::text AS c11
           FROM ({runs}) al
           {step_join}
           ORDER BY al.started_at_utc DESC LIMIT {limit}"""
    ).format(request_no=request_no, step_join=step_join, error=error, runs=runs,
             wf=sql.Literal(str(ctx.workflow_id)), limit=sql.Literal(ctx.limit))
    return q, []


AGENT_ACTIVITY_KEY = "workflow_agent_activity"
ON_DEMAND_TEMPLATES: dict[str, Template] = {t.key: t for t in (
    Template(AGENT_ACTIVITY_KEY, "Agent Activity",
             "Every AI agent run in this workflow, including agents made in Agent Builder: when it started, request number, agent, the workflow step it ran as, "
             "its result, where the request moved to, completion time, duration, status and error, newest first.", "workflow", 0, _AGENT_COLS, _workflow_agent_activity),
)}


def find_template(key: str) -> Template | None:
    return TEMPLATES.get(key) or ON_DEMAND_TEMPLATES.get(key)


async def compile_system_report(
    conn: AsyncConnection, tenant_id: uuid.UUID, key: str, *, as_of: date, limit: int,
    billing_loader: Callable[[datetime, datetime], Awaitable[list]] | None = None,
    workflow_id: uuid.UUID | None = None,
) -> CompiledQuery:
    """billing_loader(since, until) returns V6 billing charges from the catalog DB (credit report only)."""
    template = find_template(key)
    if template is None:
        raise KeyError(key)
    until = datetime.combine(as_of + timedelta(days=1), time.min, tzinfo=timezone.utc)
    since = until - timedelta(days=template.window_days) if template.window_days else datetime(1970, 1, 1, tzinfo=timezone.utc)
    billing = list(await billing_loader(since, until)) if billing_loader and key == "ai_credit_consumption" else []
    ctx = _Ctx(conn=conn, tenant_id=tenant_id, since=since, until=until, as_of=as_of, limit=max(1, limit), params={},
               billing=billing, workflow_id=workflow_id)
    query, warnings = await template.build(ctx)
    return CompiledQuery(query=query, params=ctx.params, columns=template.column_meta(), referenced_fields=set(), warnings=warnings)
