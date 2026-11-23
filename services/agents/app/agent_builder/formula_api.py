"""Tools registry and formula tool routes (Phase 4, package P4-6a; contract: contracts/agent-builder/tools-api.md).

A formula tool is saved INSIDE the agent version (``custom_tools`` of the definition), so it is versioned, diffed and gated like the
instructions. All routes sit under ``/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft`` with the draft routes' trust model
(reading and testing need ``edit`` = ``draft_read``; saving and deleting need ``edit`` = ``draft_write``):

    GET    .../draft/tools                       the registry: built-in tools, formula tools, the other kinds (coming soon), editor helpers
    PUT    .../draft/tools/formula/{name}        create or replace one formula tool (ETag required); body {tool, required?, etag?, note?}
    DELETE .../draft/tools/formula/{name}        delete one (ETag in If-Match or ?etag=)
    POST   .../draft/tools/formula/test          run a tool (saved or not) on sample inputs; without ``inputs`` it only validates

A save validates twice (shape by the definition loader, then every expression type-checked in the CEL sandbox against the agent's tables)
and answers 422 ``invalid`` with path-qualified issues, storing nothing. Then it behaves exactly like the section PUT (new version,
live at once unless the tenant's evaluation gate is on).
"""
from __future__ import annotations

import copy
import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict

from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import ENDPOINT_ROUTES, Actor
from app.agent_builder.definition.formula import (
    FORBIDDEN_WORDS,
    MAX_EXPR_CHARS,
    MAX_INPUTS,
    MAX_RESULT_FIELDS,
    MAX_RULES,
    MAX_STEPS,
    MAX_TOOLS,
    SANDBOX_MESSAGE,
    VALUE_TYPES,
)
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-tools"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({"tools_get": "draft_read", "formula_test": "draft_read", "formula_put": "draft_write", "formula_delete": "draft_write"})

# Functions a formula can use, for the editor's help list: (name, how it is written, what it does). CEL's own operators and macros are in the list too.
FUNCTIONS: list[dict[str, str]] = [
    {"name": "lookup", "example": 'lookup("limits", category).limit', "help": "A value from a table row by key (an error if there is no such row; guard with has_row)."},
    {"name": "has_row", "example": 'has_row("limits", category)', "help": "True when the table has a row for the key."},
    {"name": "double", "example": "double(row.limit)", "help": "Turn a number or numeric text into a decimal number."},
    {"name": "int", "example": "int(quantity)", "help": "Turn a number or numeric text into a whole number."},
    {"name": "string", "example": "string(amount)", "help": "Turn a value into text."},
    {"name": "round2", "example": "round2(amount * 1.2)", "help": "Round half up to 2 decimals."},
    {"name": "money", "example": "money(19.99)", "help": "Dollars to whole cents (1999)."},
    {"name": "count", "example": "count(lines)", "help": "How many items a list has."},
    {"name": "sum_by", "example": 'sum_by(lines, "amount")', "help": "Sum of a numeric field over a list of items."},
    {"name": "size", "example": "size(name)", "help": "Length of a text or a list."},
    {"name": "if / else", "example": 'amount > 100 ? "review" : "ok"', "help": "Choose between two values."},
    {"name": "and / or / not", "example": "a > 1 && !(b == 2) || c", "help": "Combine conditions with && (and), || (or) and ! (not)."},
    {"name": "contains", "example": 'name.contains("rush")', "help": "Text tests: contains, startsWith, endsWith, matches."},
    {"name": "in", "example": 'category in ["travel", "software"]', "help": "Is the value one of a list."},
]
OTHER_KINDS = [
    {"kind": "http", "label": "Web service", "status": "available", "help": "Call an approved web address with a saved secret."},
    {"kind": "agent", "label": "Another agent", "status": "available", "help": "Let this agent ask another agent."},
    {"kind": "mcp", "label": "MCP server", "status": "coming_soon", "help": "Use tools offered by an MCP server."},
]


class FormulaPutBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    required: Optional[bool] = None  # the agent must call this tool before submit_output is accepted
    note: Optional[str] = None
    etag: Optional[str] = None


class FormulaTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    inputs: Optional[dict[str, Any]] = None


async def _head(repo: Any, slug: str) -> tuple[dict[str, Any], dict[str, Any]]:
    from app.agent_builder.checks_api import _head as head

    return await head(repo, slug)


def _tables_help(repo: Any, agent_id: str, definition: Any) -> Any:
    async def run() -> list[dict[str, Any]]:
        out = []
        for r in definition.resources:
            if r.kind not in ("table", "catalog"):
                continue
            pin = r.revision if isinstance(r.revision, int) else None
            entry: dict[str, Any] = {"name": r.name, "key_columns": [], "columns": []}
            try:
                info = await repo.get_lookup_table(agent_id, r.name, pin)
                entry["key_columns"] = list((info or {}).get("key_columns") or [])
                rows = await repo.list_lookup_rows(agent_id, r.name, revision=pin, limit=1)
                if rows:
                    first = rows[0]
                    data = first.get("data") if isinstance(first, dict) and "data" in first else first
                    entry["columns"] = list(data) if isinstance(data, dict) else []
            except Exception:  # noqa: BLE001 - a hint for the editor; never fail the view for it
                logger.warning("formula_table_help_failed", extra={"table": r.name})
            out.append(entry)
        return out

    return run()


def _view(tool: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {**tool, "required": tool["name"] in required}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/tools")
async def tools_get(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.draft_api import _version_view
    from app.agent_builder.store.draft_repo import etag_of
    from app.agent_builder.tools import ALL_TOOLS, IMPLEMENTED

    agent, head = await _head(repo, slug)
    d = definition_from_dict(head["definition"])
    raw = d.to_dict()
    by_name = {t.name: t for t in ALL_TOOLS}
    builtin = [{"name": n, "kind": "builtin", "enabled": True, "implemented": n in IMPLEMENTED, "required": n in d.required_tools,
                "description": by_name[n].description if n in by_name else ""} for n in d.tools if not n.startswith(("agent:", "http:", "mcp:"))]
    from app.agent_builder.connector_tools_api import registry_extras

    extra = await registry_extras(request, repo, agent, d)
    editor_extra = extra.pop("editor_connectors")
    return {"etag": etag_of(head), "head": _version_view(head, agent.get("current_version_id")), "builtin": builtin,
            "formula": [_view(t, d.required_tools) for t in raw.get("custom_tools") or []], "other_kinds": OTHER_KINDS, **extra,
            "editor": {"value_types": list(VALUE_TYPES), "step_kinds": ["calc", "lookup", "rules"], "rule_modes": ["first", "all"], "functions": FUNCTIONS,
                       "tables": await _tables_help(repo, str(agent["id"]), d), "sandbox": SANDBOX_MESSAGE, "refused_words": sorted(FORBIDDEN_WORDS),
                       "limits": {"tools": MAX_TOOLS, "inputs": MAX_INPUTS, "steps": MAX_STEPS, "rules": MAX_RULES, "result_fields": MAX_RESULT_FIELDS,
                                  "expression_chars": MAX_EXPR_CHARS}, **editor_extra}}


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/tools/formula/test")
async def formula_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Always 200 for a bad tool or bad inputs (``valid: false`` + ``issues``, or ``ok: false`` + ``error``); 404 for an unknown agent."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.formula_tester import test_formula, validate_tool

    body = await _body(request, FormulaTestBody)
    agent, head = await _head(repo, slug)
    d = definition_from_dict(head["definition"])
    tool, issues = validate_tool(body.tool, d)
    if tool is None:
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    if body.inputs is None:
        return {"valid": True, "ran": False, "issues": []}
    return {"issues": [], **await test_formula(repo, str(agent["id"]), d, tool, body.inputs)}


def _etag_ok(head: dict[str, Any], expected: str) -> None:
    from app.agent_builder.draft_api import _refuse
    from app.agent_builder.store.draft_repo import etag_of

    if etag_of(head) != expected:
        raise _refuse(409, "stale_etag", current_etag=etag_of(head), detail="The agent was changed by someone else since you opened it. Reload to see their change.")


@router.put("/tenants/{tenant_id}/agents/{slug}/draft/tools/formula/{name}")
async def formula_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Create (``name`` is new) or replace (``name`` exists; ``tool.name`` may rename it) one formula tool."""
    from app.agent_builder.draft_api import _etag_from, _issue, _note, _refuse, build_candidate, commit_candidate

    body = await _body(request, FormulaPutBody)
    expected = _etag_from(request, body.etag)
    note = _note(body.note)
    agent, head = await _head(repo, slug)
    _etag_ok(head, expected)
    new_name = body.tool.get("name") if isinstance(body.tool.get("name"), str) else name
    tools = copy.deepcopy(head["definition"].get("custom_tools") or [])
    idx = next((i for i, t in enumerate(tools) if t.get("name") == name), None)
    if new_name != name and any(t.get("name") == new_name for t in tools):
        raise _refuse(422, "invalid", issues=[_issue("tool.name", f"there is already a formula tool named {new_name!r}")])
    if idx is None:
        tools.append(body.tool)
    else:
        tools[idx] = body.tool
    raw = copy.deepcopy(head["definition"])
    required = [new_name if r == name and new_name != name else r for r in raw.get("required_tools", [])]
    if body.required is not None:
        required = [r for r in required if r != new_name] + ([new_name] if body.required else [])
    raw["required_tools"] = required
    candidate = build_candidate(raw, "formula_tools", tools)
    out = await commit_candidate(repo, agent, candidate, section="formula_tools", expected=expected, note=note, actor=actor, tenant_id=tenant_id, slug=slug,
                                 default_note=f"{'Added' if idx is None else 'Edited'} formula tool {new_name}")
    out["tool"] = next((t for t in candidate.get("custom_tools") or [] if t["name"] == new_name), None)
    return out


@router.delete("/tenants/{tenant_id}/agents/{slug}/draft/tools/formula/{name}")
async def formula_delete(tenant_id: str, slug: str, name: str, request: Request, etag: Optional[str] = Query(None), actor: Actor = Depends(get_actor),
                         repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.draft_api import _etag_from, build_candidate, commit_candidate

    expected = _etag_from(request, etag)
    agent, head = await _head(repo, slug)
    _etag_ok(head, expected)
    tools = copy.deepcopy(head["definition"].get("custom_tools") or [])
    if not any(t.get("name") == name for t in tools):
        raise HTTPException(status_code=404, detail="Formula tool not found.")
    candidate = build_candidate(head["definition"], "formula_tools", [t for t in tools if t.get("name") != name])
    return await commit_candidate(repo, agent, candidate, section="formula_tools", expected=expected, note=None, actor=actor, tenant_id=tenant_id, slug=slug,
                                  default_note=f"Deleted formula tool {name}")
