"""Read-only search over earlier tickets of a workflow, for the ``search_tickets`` tool.

A ticket (workflow instance) keeps its form values as an entry of the workflow's form (``dbo.ezfb_<form>_items``, read like a master form by
``records_repo``). ``workflow.process_form_<wf>`` ties each ticket to that entry (``workflow_instance_id`` -> ``form_entry_id``) and
``workflow.workflow_instances_<wf>`` has its number (``reference_number``), status and start time; ``<wf>`` is the first 8 hex digits of the
workflow id. The workflow is a ``workflow."Workflows"`` row of the run's tenant.

Same rules as ``records_repo``: the run's tenant pool, only SELECTs, values are bound parameters, names come from the catalog. The ticket the
run works on is always left out. Nothing here knows a business or a workflow by name.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Optional

from app.agent_builder.store.records_repo import (
    MAX_RECORDS,
    FormField,
    MasterForm,
    RecordSourceError,
    RecordsRepository,
    _quote,
    _tenant_key,
    json_safe,
    norm,
    record_view,
)
from app.agent_builder.store.repo import AgentBuilderRepository

STATUS_NAMES = {0: "Pending", 1: "Running", 2: "Paused", 3: "Completed", 4: "Failed", 5: "Cancelled"}
_HEX8 = re.compile(r"^[0-9a-f]{8}")


@dataclass
class WorkflowTickets:
    workflow_id: str
    name: str
    links: str  # schema-qualified, quoted process_form table
    instances: Optional[str]  # schema-qualified, quoted workflow_instances table (None: numbers and status unknown)


class TicketsRepository:
    def __init__(self, repo: AgentBuilderRepository):
        self.tenant_id = repo.tenant_id
        self._pool = repo._pool  # noqa: SLF001 - same package, same tenant binding
        self.records = RecordsRepository(repo)

    async def resolve_workflow(self, *, workflow: Optional[str], workflow_id: Optional[str]) -> WorkflowTickets:
        if workflow_id:
            rows = await self._pool.fetch(
                'SELECT "Id" AS id, "Name" AS name, "TenantId" AS tenant_id FROM workflow."Workflows" WHERE lower(CAST("Id" AS text)) = lower($1)',
                str(workflow_id).strip(),
            )
        else:
            rows = await self._pool.fetch(
                'SELECT "Id" AS id, "Name" AS name, "TenantId" AS tenant_id FROM workflow."Workflows" WHERE lower(btrim("Name")) = lower(btrim($1))',
                str(workflow or "").strip(),
            )
        mine = [dict(r) for r in rows or [] if _tenant_key(r["tenant_id"]) == _tenant_key(self.tenant_id)]
        label = workflow_id or workflow
        if not mine:
            raise RecordSourceError(f"the workflow {label!r} was not found")
        if len(mine) > 1:
            raise RecordSourceError(f"there are {len(mine)} workflows named {label!r}; use workflow_id instead")
        wid = str(mine[0]["id"])
        suffix = wid.replace("-", "").lower()[:8]
        if not _HEX8.match(suffix):
            raise RecordSourceError(f"the workflow {label!r} has an unexpected id")
        links = await self._table("workflow", f"process_form_{suffix}")
        if links is None:
            raise RecordSourceError(f"the workflow {mine[0]['name']!r} has no tickets with form data yet")
        return WorkflowTickets(workflow_id=wid, name=str(mine[0]["name"] or ""), links=links,
                               instances=await self._table("workflow", f"workflow_instances_{suffix}"))

    async def _table(self, schema: str, name: str) -> Optional[str]:
        row = await self._pool.fetchrow(
            "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema = $1 AND lower(table_name) = lower($2) "
            "AND table_type = 'BASE TABLE' LIMIT 1",
            schema, name,
        )
        return f"{_quote(row['table_schema'])}.{_quote(row['table_name'])}" if row is not None else None

    async def ticket_form(self, wf: WorkflowTickets, *, form: Optional[str]) -> Optional[MasterForm]:
        """The form the workflow's tickets keep their values in. None when the workflow has no ticket with form data yet."""
        if form:
            return await self.records.resolve_form(form=form)
        rows = await self._pool.fetch(
            f"SELECT DISTINCT w_form_id FROM {wf.links} WHERE COALESCE(is_deleted, false) = false AND w_form_id IS NOT NULL LIMIT 3"
        )
        ids = sorted({str(r["w_form_id"]).strip().lower() for r in rows or [] if str(r["w_form_id"] or "").strip()})
        if not ids:
            return None
        if len(ids) > 1:
            raise RecordSourceError(f"the tickets of {wf.name!r} use {len(ids)} forms; name the one to search with 'form'")
        return await self.records.resolve_form(form_id=ids[0])

    async def search(self, wf: WorkflowTickets, master: MasterForm, match: list[tuple[FormField, str]], *, exclude_instance: Optional[str],
                     limit: int) -> list[dict[str, Any]]:
        """Tickets of ``wf`` whose form entry has the given values (trimmed, case ignored), newest first, at most ``limit`` (+1)."""
        if not match:
            raise ValueError("match is empty")
        pk = next((c for c in master.columns if norm(c) in ("itemid", "id")), None)
        if pk is None:
            raise RecordSourceError("the ticket form has no entry id column")
        args: list[Any] = [str(v) for _, v in match]
        where = [f"lower(btrim(CAST(e.{_quote(f.column)} AS text))) = lower(btrim(${i}))" for i, (f, _) in enumerate(match, start=1)]
        deleted = next((c for c in master.columns if norm(c) == "isdeleted"), None)
        if deleted:
            where.append(f"COALESCE(CAST(e.{_quote(deleted)} AS text), 'false') NOT IN ('true', 't', '1')")
        args.append(master.form_id)
        where.append(f"lower(CAST(pf.w_form_id AS text)) = lower(${len(args)})")
        if exclude_instance:
            args.append(str(exclude_instance))
            where.append(f"lower(CAST(pf.workflow_instance_id AS text)) <> lower(${len(args)})")
        if wf.instances:
            cols = 'wi.reference_number AS "__ticket_number", wi.status AS "__ticket_status", wi.created_at_utc AS "__ticket_created"'
            join = f"LEFT JOIN {wf.instances} wi ON CAST(wi.id AS text) = CAST(pf.workflow_instance_id AS text)"
            order = "wi.created_at_utc DESC NULLS LAST, pf.id DESC"
        else:
            cols = 'NULL AS "__ticket_number", NULL AS "__ticket_status", pf.created_at AS "__ticket_created"'
            join, order = "", "pf.id DESC"
        sql = (f'SELECT e.*, CAST(pf.workflow_instance_id AS text) AS "__ticket_instance", {cols} '
               f"FROM {_quote(master.schema)}.{_quote(master.table)} e "
               f"JOIN {wf.links} pf ON lower(CAST(pf.form_entry_id AS text)) = lower(CAST(e.{_quote(pk)} AS text)) "
               f"AND COALESCE(pf.is_deleted, false) = false {join} "
               f"WHERE {' AND '.join(where)} ORDER BY {order} LIMIT {int(max(1, min(limit, MAX_RECORDS))) + 1}")
        return [dict(r) for r in await self._pool.fetch(sql, *args)]


def ticket_view(master: MasterForm, row: dict[str, Any], allowed: Optional[set[str]] = None) -> dict[str, Any]:
    """One ticket: its number, status and start time, and its form values by label (only ``allowed`` ones when given)."""
    status = row.get("__ticket_status")
    values = record_view(master, row, allowed)
    values.pop("record_id", None)
    out: dict[str, Any] = {
        "ticket": json_safe(row.get("__ticket_number")) or None,
        "instance_id": row.get("__ticket_instance"),
        "status": STATUS_NAMES.get(status, json_safe(status)) if status is not None else None,
        "created_at": json_safe(row.get("__ticket_created")),
        "fields": values,
    }
    return {k: v for k, v in out.items() if v is not None}
