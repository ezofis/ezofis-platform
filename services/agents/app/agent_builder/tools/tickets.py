"""``search_tickets``: find earlier tickets of a workflow by their form values (duplicates, a PO that was already invoiced...).

Generic and read only. The definition lists what may be searched under ``tickets`` (a name, the workflow by name or id, or nothing for the
workflow of the ticket the run works on, an optional ``form``, ``key_fields`` and ``fields``). A search is an exact match (trimmed, case
ignored) on one to three form fields; the answer is the matching tickets, newest first, each with its number, status, start time and the
form values. The ticket the run works on is never in the answer. Same data, same answer; nothing is written.

Limits: at most 20 tickets per call (``more`` when there were more), 12,000 characters per answer (``truncated``), the tool's timeout.
A run that is not part of a ticket (a test or evaluation) searching the current workflow gets an empty answer with a ``note``.
Problems (unknown source or field, a workflow that cannot be found) are a ``ToolError``: the model gets the message and the run goes on.
"""
from __future__ import annotations

import json
from typing import Any

from app.agent_builder.store.records_repo import MAX_MATCH_FIELDS, MAX_RECORDS, RecordSourceError, norm
from app.agent_builder.store.tickets_repo import TicketsRepository, ticket_view
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_RESULT_CHARS = 12000
DEFAULT_LIMIT = 5


def _tickets_repo(ctx: ToolContext) -> TicketsRepository:
    return getattr(ctx.repo, "tickets_repository", None) or TicketsRepository(ctx.repo)


async def search_tickets(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    sources = {s.name: s for s in (ctx.definition.tickets or [])}
    name = str(args.get("source") or "").strip()
    src = sources.get(name)
    if src is None:
        raise ToolError(f"unknown source {name!r}; this agent may search: {sorted(sources)}")
    match = args.get("match")
    if not isinstance(match, dict) or not match:
        raise ToolError("match must name one to three form fields and the value each must equal, e.g. {\"Invoice Number\": \"INV-77\"}")
    if len(match) > MAX_MATCH_FIELDS:
        raise ToolError(f"match may use at most {MAX_MATCH_FIELDS} fields")
    for field_name, value in match.items():
        if isinstance(value, (dict, list, bool)) or value is None or str(value).strip() == "":
            raise ToolError(f"match[{field_name!r}] must be a single text or number value")
    limit = args.get("limit", DEFAULT_LIMIT)
    limit = max(1, min(limit if isinstance(limit, int) and not isinstance(limit, bool) else DEFAULT_LIMIT, MAX_RECORDS))

    workflow, workflow_id = src.workflow, src.workflow_id
    if not workflow and not workflow_id:
        workflow_id = ctx.workflow_id
        if not workflow_id:
            # A test, "Try it" or evaluation run has no ticket, so there are no earlier tickets to compare: an empty answer (not an error),
            # so an agent with ``required_tools: [search_tickets]`` can still finish (an error never satisfies that gate).
            return {"source": name, "found": False, "count": 0, "more": False, "tickets": [],
                    "note": "This run is not part of a ticket (a test or evaluation run), so there are no earlier tickets to compare."}

    repo = _tickets_repo(ctx)
    try:
        wf = await repo.resolve_workflow(workflow=workflow, workflow_id=workflow_id)
        master = await repo.ticket_form(wf, form=src.form)
    except RecordSourceError as exc:
        raise ToolError(f"source {name!r}: {exc}") from None
    if master is None:
        return {"source": name, "found": False, "count": 0, "more": False, "tickets": []}

    key_fields = {norm(k) for k in src.key_fields}
    pairs = []
    for field_name, value in match.items():
        f = master.field_for(field_name)
        if f is None or f.column is None:
            raise ToolError(f"source {name!r} has no field {field_name!r}; its fields are: {[x.label for x in master.fields][:40]}")
        if key_fields and norm(f.label) not in key_fields and norm(f.column) not in key_fields:
            raise ToolError(f"source {name!r} may be searched only by: {src.key_fields}")
        pairs.append((f, str(value).strip()))

    try:
        rows = await repo.search(wf, master, pairs, exclude_instance=ctx.instance_id, limit=limit)
    except RecordSourceError as exc:
        raise ToolError(f"source {name!r}: {exc}") from None

    allowed = {norm(f) for f in src.fields} or None
    tickets = [ticket_view(master, r, allowed) for r in rows[:limit]]
    result: dict[str, Any] = {"source": name, "found": bool(tickets), "count": len(tickets), "more": len(rows) > limit, "tickets": tickets}
    while tickets and len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
        tickets.pop()
        result.update(tickets=tickets, count=len(tickets), truncated=True, more=True)
    if not tickets and result.get("truncated"):
        raise ToolError(f"one ticket of source {name!r} is larger than {MAX_RESULT_CHARS} characters; list fewer 'fields' in the definition")
    return result


PARAMETERS = {
    "type": "object",
    "properties": {
        "source": {"type": "string", "description": "Name of one of this agent's ticket sources (see the definition's tickets)."},
        "match": {
            "type": "object",
            "description": "One to three form fields and the value each must equal (trimmed, case ignored), e.g. {\"Invoice Number\": \"INV-77\"}.",
            "minProperties": 1,
            "maxProperties": MAX_MATCH_FIELDS,
            "additionalProperties": {"anyOf": [{"type": "string"}, {"type": "number"}]},
        },
        "limit": {"type": "integer", "minimum": 1, "maximum": MAX_RECORDS},
    },
    "required": ["source", "match"],
    "additionalProperties": False,
}

TICKET_TOOLS = [
    Tool(
        "search_tickets",
        "Find earlier tickets of a workflow whose form fields have the given values (e.g. the same invoice number and vendor). Returns them "
        "newest first with number, status and form values, or found=false. The current ticket is never included. Read only.",
        PARAMETERS,
        search_tickets,
        20,
    ),
]
