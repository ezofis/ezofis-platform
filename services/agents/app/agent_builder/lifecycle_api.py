"""Agent lifecycle for the Agents module (slice A0; contract: contracts/agent-builder/lifecycle-api.md).

All routes are under ``/internal/agent-builder/tenants/{tenant}`` and use the trust model, authorization and tenant-bound repository of ``api.py``
(route keys below; the table is configuration, ``AGENT_BUILDER_ROUTE_ACTIONS``):

    POST   agents                       create a blank agent as a DRAFT                           agent_create   (create)
    POST   agent-import[?check=true]    check a definition, or create a draft from it             agent_create   (create)
    GET    agents/{slug}/definition     export a version as YAML or JSON                          agent_export   (export)
    PATCH  agents/{slug}                rename / change the purpose                               agent_update   (edit)
    POST   agents/{slug}/archive        archived agents refuse new runs                           agent_remove   (delete)
    POST   agents/{slug}/restore                                                                  agent_remove   (delete)
    DELETE agents/{slug}                only an agent that was never live and has no runs         agent_remove   (delete)

Nothing here publishes: every path that makes an agent ends in a draft. Every write inserts one ``agents.agent_lifecycle_audit`` row (who, role,
what, short before / after values; never instructions text, documents or secrets) and a structured log line. A name that is taken is a 409 with a
free ``suggested_slug``; nothing is ever overwritten.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.agent_builder import observability
from app.agent_builder.api import _body, _iso, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-lifecycle"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({
    "agent_create": "agent_create", "agent_import": "agent_create", "agent_export": "agent_export", "agent_update": "agent_update",
    "agent_archive": "agent_remove", "agent_restore": "agent_remove", "agent_delete": "agent_remove",
    "agent_definition_put": "draft_write",
})
DEFAULT_ROUTE_ACTIONS.setdefault("agent_create", ["create"])
DEFAULT_ROUTE_ACTIONS.setdefault("agent_export", ["export"])
DEFAULT_ROUTE_ACTIONS.setdefault("agent_update", ["edit"])
DEFAULT_ROUTE_ACTIONS.setdefault("agent_remove", ["delete"])

NAME_MAX = 80
PURPOSE_MAX = 500
DEFINITION_MAX = 500_000
ACCEPTS = ("documents", "text")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


# ---------------------------------------------------------------------------------------------------------------- bodies
class CreateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    purpose: str = ""
    accepts: list[str] = Field(default_factory=lambda: ["text"])
    kind: Literal["decide", "chat"] = "decide"


class ImportBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    definition: Any
    format: Optional[str] = None


class DefinitionPutBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    definition: Any
    format: Optional[str] = None
    etag: Optional[str] = None
    note: Optional[str] = None
    # "Import a new version" in the app: a file exported from ANOTHER agent (or an older copy) is saved into this one, which keeps its own
    # id and name. Without it the definition's ``agent`` must be this agent (the coding-agent / MCP behaviour).
    adopt: StrictBool = False


class UpdateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    purpose: Optional[str] = None


# ------------------------------------------------------------------------------------------------------------------ helpers
def refuse(status: int, error: str, **extra: Any) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": error, **extra})


def invalid(path: str, message: str) -> HTTPException:
    return refuse(422, "invalid", issues=[{"path": path, "message": message}])


def clean_text(value: Optional[str], path: str, *, limit: int, required: bool) -> str:
    text = _CONTROL.sub("", (value or "")).strip()
    if required and not text:
        raise invalid(path, "Give it a name." if path == "name" else "This is required.")
    if len(text) > limit:
        raise invalid(path, f"At most {limit} characters.")
    return text


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60].strip("-") or "agent"


async def free_slug(repo: Any, wanted: str) -> str:
    """``wanted`` when no agent has it, else the first of ``wanted-2``, ``wanted-3`` ... that is free."""
    base = wanted[:60].strip("-") or "agent"
    candidate, n = base, 1
    while await repo.find_agent_by_slug(candidate) is not None:
        n += 1
        candidate = f"{base}-{n}"
        if n > 200:
            raise refuse(409, "slug_exists", detail="Pick a different name.")
    return candidate


async def agent_view(repo: Any, agent: dict[str, Any]) -> dict[str, Any]:
    number = None
    if agent.get("current_version_id"):
        try:
            number = (await repo.get_version(str(agent["current_version_id"])))["number"]
        except Exception:  # noqa: BLE001 - a dangling pointer is shown as "not live"
            number = None
    return {"slug": agent["slug"], "name": agent["name"], "purpose": agent.get("description") or "", "kind": agent["kind"], "status": agent["status"],
            "current_version": number, "current_version_id": str(agent["current_version_id"]) if agent.get("current_version_id") else None,
            "owner": agent.get("owner") or agent.get("created_by"), "updated_at": _iso(agent.get("updated_at"))}


def version_view(version: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(version["id"]), "number": version["number"], "state": version["state"]}


async def audit(repo: Any, actor: Actor, action: str, *, agent: Optional[dict[str, Any]], slug: str, before: Optional[dict[str, Any]] = None,
                after: Optional[dict[str, Any]] = None, detail: Optional[dict[str, Any]] = None) -> None:
    """One lifecycle audit row plus a log line. Short values only: names, purposes, slugs, version numbers."""
    import json

    await repo._pool.execute(  # noqa: SLF001 - same package, same tenant binding
        "INSERT INTO agents.agent_lifecycle_audit (tenant_id, agent_id, agent_slug, action, actor, actor_role, before, after, detail) "
        "VALUES ($1,$2::uuid,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb)",
        repo.tenant_id, str(agent["id"]) if agent else None, slug, action, actor.id, actor.role,
        json.dumps(before or {}), json.dumps(after or {}), json.dumps(detail or {}))
    logger.info("agent_lifecycle", extra={"tenant_id": repo.tenant_id, "agent": slug, "action": action, "actor": actor.id, "actor_role": actor.role})


def refuse_shared(actor: Actor, agent: dict[str, Any]) -> None:
    """An agent EZOFIS installed is shared: a customer edits a copy, never the agent itself (same rule as the draft routes; off by default)."""
    from app.agent_builder.store.workflow_copy_repo import is_ezofis_built
    from app.config import get_settings

    if actor.role != "staff" and getattr(get_settings(), "agent_builder_shared_agents_read_only", False) and is_ezofis_built(agent):
        raise refuse(403, "shared_agent_edit_in_copy", detail="This agent is shared by EZOFIS. Make a copy for your workflow and change that.")


async def create_with_draft(repo: Any, actor: Actor, definition: Any, *, name: str, purpose: str, note: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """The agent row (owned by the caller) and its first DRAFT version. A failure after the agent row leaves nothing behind."""
    import asyncpg

    from app.agent_builder.store import ImmutableVersionError, NotFoundError
    from app.agent_builder.store.data_tables_repo import require_admin_for_new_links

    require_admin_for_new_links(None, definition.to_dict(), "tenant_admin" if actor.tenant_admin else actor.role)
    try:
        agent = await repo.create_agent(name=name, slug=definition.agent, description=purpose, kind=definition.kind, owner=actor.id, created_by=actor.id)
    except asyncpg.UniqueViolationError:
        raise refuse(409, "slug_exists", detail="An agent with this name already exists.", suggested_slug=await free_slug(repo, definition.agent)) from None
    try:
        version = await repo.save_draft(agent["id"], definition, created_by=actor.id, note=note)
    except (ImmutableVersionError, NotFoundError, ValueError):
        await repo._pool.execute("DELETE FROM agents.agent WHERE id = $1::uuid AND tenant_id = $2", str(agent["id"]), repo.tenant_id)  # noqa: SLF001
        raise refuse(409, "conflict", detail="The agent could not be saved. Nothing was created.") from None
    await _stamp_gate(repo, agent)
    return agent, version


async def _stamp_gate(repo: Any, agent: dict[str, Any]) -> None:
    """A new agent starts with the evaluation gate on (``settings_api.stamp_new_agent``, decision 1). Covers create, import and template install.
    A failure here never loses the agent: it is a draft either way."""
    from app.agent_builder.settings_api import stamp_new_agent

    try:
        await stamp_new_agent(repo, str(agent["id"]))
    except Exception:  # noqa: BLE001
        logger.warning("agent_gate_stamp_failed", extra={"tenant_id": repo.tenant_id, "agent": agent.get("slug")})


def blank_definition(slug: str, name: str, purpose: str, accepts: list[str]) -> dict[str, Any]:
    """A small valid definition for a new agent: it decides, gives a short reason and asks a person when it is unsure."""
    documents = "documents" in accepts
    job = purpose or "Read what you are given and decide what should happen to it."
    instructions = (
        f"Your job: {job}\n\n"
        "Decide ok when you are sure, and needs_review when you are not sure or the case is unusual.\n"
        "Give a one-sentence reason a colleague can read. Never invent facts that are not in what you were given.\n"
    )
    inputs: dict[str, Any] = {"fields": ["ticket.subject", "ticket.body"]}
    tools = ["submit_output"]
    if documents:
        inputs["documents"] = ["ticket.attachments"]
        tools.insert(0, "read_document")
    return {
        "agent": slug, "name": name, "description": purpose, "kind": "decide",
        "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 4, "timeout_s": 90}},
        "instructions": instructions, "tools": tools, "inputs": inputs,
        "output": {
            "json_schema": {"type": "object", "properties": {"decision": {"type": "string", "enum": ["ok", "needs_review"]}, "reason": {"type": "string"}},
                            "required": ["decision", "reason"]},
            "routing": {"field": "decision", "map": {"ok": "DONE", "needs_review": "NEEDS_REVIEW"}},
        },
        "on_failure": {"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"},
    }


def blank_chat_definition(slug: str, name: str, purpose: str) -> dict[str, Any]:
    """A new chat agent: the platform supplies the filling instructions and the output, the builder says what the form is for."""
    job = purpose or "Help the person raise a request."
    return {
        "agent": slug, "name": name, "description": purpose, "kind": "chat",
        "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 6, "timeout_s": 90, "reasoning_effort": "low"}},
        "instructions": f"Your job: {job}\n",
        "tools": ["submit_output"],
        "chat": {"max_follow_ups": 3},
        "on_failure": {"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"},
    }


def definition_counts(d: Any) -> dict[str, int]:
    return {"skills": len(d.skills), "rules": len(d.rules), "checks": len(d.validators),
            "tools": len(d.tools) + len(d.custom_tools or []) + len(d.http_tools or []) + len(d.agent_tools or []),
            "tables": len(d.rulebooks) + len(d.resources)}


def definition_issues(exc: Any) -> list[dict[str, str]]:
    return [{"path": i.path, "message": observability.clip(i.message, 300)} for i in exc.issues][:30]


# -------------------------------------------------------------------------------------------------------------------- create
@router.post("/tenants/{tenant_id}/agents", status_code=201)
async def agent_create(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """A blank agent as a draft: ``{name, purpose, accepts}``. Nothing is live."""
    from app.agent_builder.definition import DefinitionError, load_definition
    from app.agent_builder.store.draft_repo import etag_of

    body = await _body(request, CreateBody)
    name = clean_text(body.name, "name", limit=NAME_MAX, required=True)
    purpose = clean_text(body.purpose, "purpose", limit=PURPOSE_MAX, required=False)
    accepts = list(dict.fromkeys(body.accepts or ["text"]))
    if not accepts or any(a not in ACCEPTS for a in accepts):
        raise invalid("accepts", f"Choose from {', '.join(ACCEPTS)}.")
    wanted = slugify(name)
    slug = await free_slug(repo, wanted)
    try:
        blank = blank_chat_definition(slug, name, purpose) if body.kind == "chat" else blank_definition(slug, name, purpose, accepts)
        definition = load_definition(blank)
    except DefinitionError as exc:  # a name the definition format refuses: say which part
        raise refuse(422, "invalid", issues=definition_issues(exc)) from None
    agent, version = await create_with_draft(repo, actor, definition, name=name, purpose=purpose, note="Created")
    await audit(repo, actor, "create", agent=agent, slug=slug, after={"name": name, "purpose": purpose, "accepts": accepts, "version": version["number"]})
    return {"agent": await agent_view(repo, agent), "version": version_view(version), "etag": etag_of(version)}


# -------------------------------------------------------------------------------------------------------------------- import
def _read_definition(body: ImportBody) -> Any:
    from app.agent_builder.definition import load_definition

    if body.format not in (None, "yaml", "json"):
        raise invalid("format", "Use yaml or json.")
    source = body.definition
    if not isinstance(source, (str, dict)) or not source:
        raise invalid("definition", "Paste or upload the definition (YAML or JSON).")
    if isinstance(source, str) and len(source) > DEFINITION_MAX:
        raise refuse(413, "too_large", detail=f"The definition is larger than {DEFINITION_MAX} characters.")
    return load_definition(source, body.format)  # type: ignore[arg-type]


@router.post("/tenants/{tenant_id}/agent-import")
async def agent_import(tenant_id: str, request: Request, check: bool = Query(False), actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> Any:
    """``check=true``: always 200, says what was found and what is wrong, stores nothing. Otherwise creates the agent as a draft (201), or 409
    ``slug_exists`` when the definition's agent name is taken: this screen never adds a version to an existing agent."""
    from fastapi.responses import JSONResponse

    from app.agent_builder.definition import DefinitionError, definition_warnings
    from app.agent_builder.store.draft_repo import etag_of

    body = await _body(request, ImportBody)
    try:
        definition = _read_definition(body)
    except DefinitionError as exc:
        if check:
            return {"ok": False, "slug": None, "name": None, "purpose": None, "kind": None, "found": None, "slug_taken": False, "suggested_slug": None,
                    "issues": definition_issues(exc), "warnings": []}
        raise refuse(422, "invalid_definition", issues=definition_issues(exc)) from None
    taken = await repo.find_agent_by_slug(definition.agent) is not None
    suggested = await free_slug(repo, definition.agent) if taken else None
    warnings = definition_warnings(definition)[:30]
    if check:
        return {"ok": not taken, "slug": definition.agent, "name": definition.name or definition.agent, "purpose": definition.description, "kind": definition.kind,
                "found": definition_counts(definition), "slug_taken": taken, "suggested_slug": suggested,
                "issues": [{"path": "agent", "message": "An agent with this name already exists."}] if taken else [], "warnings": warnings}
    if taken:
        raise refuse(409, "slug_exists", detail="An agent with this name already exists.", suggested_slug=suggested)
    name = definition.name or definition.agent
    agent, version = await create_with_draft(repo, actor, definition, name=name, purpose=definition.description, note="Imported")
    await audit(repo, actor, "import", agent=agent, slug=definition.agent, after={"name": name, "version": version["number"]}, detail=definition_counts(definition))
    return JSONResponse({"agent": await agent_view(repo, agent), "version": version_view(version), "etag": etag_of(version), "warnings": warnings}, status_code=201)


# -------------------------------------------------------------------------------------------------------------------- export
@router.get("/tenants/{tenant_id}/agents/{slug}/definition")
async def agent_export(tenant_id: str, slug: str, version: Optional[int] = Query(None, ge=1), format: str = Query("yaml"),
                       actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.definition.loader import dump_definition
    from app.agent_builder.store import NotFoundError

    if format not in ("yaml", "json"):
        raise invalid("format", "Use yaml or json.")
    agent = await _agent_or_404(repo, slug)
    try:
        if version is not None:
            row = await repo.get_version_by_number(str(agent["id"]), version)
        else:
            versions = await repo.list_versions(str(agent["id"]))
            if not versions:
                raise NotFoundError("no version")
            row = max(versions, key=lambda v: v["number"])
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    return {"slug": slug, "version": row["number"], "format": format, "filename": f"{slug}-v{row['number']}.{'json' if format == 'json' else 'yaml'}",
            "content": dump_definition(row["definition"], format)}  # type: ignore[arg-type]


@router.put("/tenants/{tenant_id}/agents/{slug}/definition")
async def agent_definition_put(tenant_id: str, slug: str, request: Request, check: bool = Query(False), actor: Actor = Depends(get_actor),
                               repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Gap G-06: save a whole definition (YAML or JSON text, or a JSON object) as the agent's next version, for a coding agent that keeps the
    definition in a file, and "Import a new version" in the app. The same loader as import (422 ``invalid`` with every problem and its path,
    nothing stored), the head's ETag (If-Match or body ``etag``; 409 ``stale_etag``), then the same save as a section: a draft with the
    evaluation gate on, live at once with it off (and refused with 409 ``save_would_be_live`` when the caller sent ``X-Expect-Save-Mode: draft``).
    The definition's ``agent`` must be this agent, unless ``adopt``: then the file is saved into this agent, which keeps its id and name.
    ``check=true``: always 200 ``{ok, slug, name, found, changes, issues, warnings}``, no ETag needed, stores nothing."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict, definition_warnings, load_definition
    from app.agent_builder.draft_api import _etag_from, _note, commit_candidate
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository, etag_of

    body = await _body(request, DefinitionPutBody)
    expected = None if check else _etag_from(request, body.etag)
    note = _note(body.note)

    def report(issues: list[dict[str, str]], definition: Any = None, warnings: Optional[list[str]] = None, changes: Optional[dict[str, Any]] = None,
               name: Optional[str] = None) -> dict[str, Any]:
        return {"ok": not issues, "slug": slug, "name": name, "found": definition_counts(definition) if definition is not None else None,
                "changes": changes, "issues": issues[:30], "warnings": (warnings or [])[:30]}

    try:
        definition = _read_definition(ImportBody(definition=body.definition, format=body.format))
    except DefinitionError as exc:
        if check:
            return report(definition_issues(exc))
        raise refuse(422, "invalid", issues=definition_issues(exc)) from None
    if definition.agent != slug and not body.adopt:
        wrong = [{"path": "agent", "message": f"The definition is for agent {definition.agent!r}, not {slug!r}. Use agent_import for a new agent."}]
        if check:
            return report(wrong, definition)
        raise refuse(422, "invalid", issues=wrong)
    agent = await _agent_or_404(repo, slug)
    if agent.get("status") == "archived":
        if check:
            return report([{"path": "agent", "message": "This agent is archived. Restore it first."}], definition)
        raise refuse(409, "archived", detail="This agent is archived. Restore it first.")
    try:
        head = await DraftRepository(repo).head(str(agent["id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent has no version.") from None
    if not check and etag_of(head) != expected:
        raise refuse(409, "stale_etag", current_etag=etag_of(head), detail="The agent was changed by someone else since you read it. Read it again and merge.")
    raw = {k: v for k, v in definition.to_dict().items() if k != "version"}
    warnings: list[str] = []
    if body.adopt:
        kept = head["definition"].get("name")
        shown = kept or agent.get("name") or slug
        if definition.agent != slug:
            warnings.append(f"This file is for agent '{definition.agent}'. It is saved into '{slug}', which keeps its id.")
        if definition.name and definition.name != shown:
            warnings.append(f"The agent keeps its name '{shown}' (the file calls it '{definition.name}').")
        raw["agent"] = slug
        raw.pop("name", None)
        if kept:
            raw["name"] = kept
    try:
        candidate = definition_from_dict(raw).to_dict()
    except DefinitionError as exc:
        if check:
            return report(definition_issues(exc), definition)
        raise refuse(422, "invalid", issues=definition_issues(exc)) from None
    issues: list[dict[str, str]] = []
    if candidate.get("custom_tools"):  # formula expressions, as the formula-tools save checks them
        from app.agent_builder.tools.custom import check_formula_tools

        issues += [{"path": i.path, "message": observability.clip(i.message, 300)} for i in check_formula_tools(definition_from_dict(candidate))]
    if not issues and (candidate.get("http_tools") or candidate.get("agent_tools")):  # the tenant-data checks of the per-tool routes
        from app.agent_builder.connector_tools_api import tool_services
        from app.agent_builder.tools.connector_checks import check_connector_tools

        secrets = getattr(tool_services(request, repo), "secrets", None)
        issues += [{"path": i.path, "message": observability.clip(i.message, 300)}
                   for i in await check_connector_tools(repo, definition_from_dict(candidate), secrets)]
    if issues:
        if check:
            return report(issues, definition, warnings)
        raise refuse(422, "invalid", issues=issues[:30])
    warnings += await _missing_data_warnings(repo, str(agent["id"]), candidate)
    if check:
        warnings += definition_warnings(load_definition(candidate))
        try:  # the head in the same canonical form as the candidate, so an identical file says "no change"
            before = definition_from_dict({k: v for k, v in head["definition"].items() if k != "version"}).to_dict()
        except DefinitionError:
            before = head["definition"]
        return report([], definition, warnings, definition_changes(before, candidate), candidate.get("name") or agent.get("name") or slug)
    out = await commit_candidate(repo, agent, candidate, section="definition", expected=expected, note=note, actor=actor, tenant_id=tenant_id, slug=slug,
                                 default_note="Imported a new version" if body.adopt else "Saved the whole definition")
    out["found"] = definition_counts(definition)
    if warnings:
        out["warnings"] = (warnings + list(out.get("warnings") or []))[:30]
    return out


def _named(items: Any) -> list[str]:
    return [str(x["name"]) for x in (items or []) if isinstance(x, dict) and x.get("name")]


def _data_names(d: dict[str, Any]) -> tuple[list[str], list[str]]:
    """(tables, rule sets) a definition names."""
    res = [x for x in (d.get("resources") or []) if isinstance(x, dict)]
    tables = [str(x["name"]) for x in res if x.get("kind") in ("table", "catalog") and x.get("name")]
    rules = _named(d.get("rulebooks")) + [str(x["name"]) for x in res if x.get("kind") == "rulebook" and x.get("name")]
    return tables, rules


def definition_changes(before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """What a whole-definition save changes, by name: tools (built-in and the agent's own), tables, rule sets and skills, and the instructions."""
    def tools(d: dict[str, Any]) -> list[str]:
        return [str(t) for t in (d.get("tools") or [])] + [n for k in ("custom_tools", "http_tools", "agent_tools") for n in _named(d.get(k))]

    def delta(a: list[str], b: list[str]) -> dict[str, list[str]]:
        return {"added": [n for n in b if n not in a], "removed": [n for n in a if n not in b]}

    (ta, ra), (tb, rb) = _data_names(before), _data_names(after)
    plain = {k: v for k, v in before.items() if k != "version"}
    return {"tools": delta(tools(before), tools(after)), "tables": delta(ta, tb), "rule_sets": delta(ra, rb),
            "skills": delta(_named(before.get("skills")), _named(after.get("skills"))),
            "instructions_changed": before.get("instructions") != after.get("instructions"),
            "changed": plain != {k: v for k, v in after.items() if k != "version"}}


async def _missing_data_warnings(repo: Any, agent_id: str, candidate: dict[str, Any]) -> list[str]:
    """A table or rule set the definition names that has no data yet: the agent cannot run until it is added (Tables, Skills > Rule sets)."""
    from app.agent_builder.store.data_repo import DataRepository

    tables, rules = _data_names(candidate)
    if not tables and not rules:
        return []
    data = DataRepository(repo)
    out =[f"Table '{n}' has no data yet. Add it under Tables before the agent runs." for n in tables if await data.newest_number(agent_id, n) == 0]
    out += [f"Rule set '{n}' has no rules yet. Add them under Rule sets before the agent runs." for n in rules if await data.newest_number(agent_id, n) == 0]
    return out


async def _agent_or_404(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


# -------------------------------------------------------------------------------------------------- update / archive / restore
@router.patch("/tenants/{tenant_id}/agents/{slug}")
async def agent_update(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Name and purpose only. Versions keep the text they were saved with."""
    body = await _body(request, UpdateBody)
    if body.name is None and body.purpose is None:
        raise invalid("name", "Give a new name or a new purpose.")
    agent = await _agent_or_404(repo, slug)
    refuse_shared(actor, agent)
    changes: dict[str, Any] = {}
    if body.name is not None:
        changes["name"] = clean_text(body.name, "name", limit=NAME_MAX, required=True)
    if body.purpose is not None:
        changes["description"] = clean_text(body.purpose, "purpose", limit=PURPOSE_MAX, required=False)
    before = {"name": agent["name"], "purpose": agent.get("description") or ""}
    updated = await repo.update_agent(str(agent["id"]), updated_by=actor.id, **changes)
    await audit(repo, actor, "update", agent=updated, slug=slug, before=before, after={"name": updated["name"], "purpose": updated.get("description") or ""})
    return {"agent": await agent_view(repo, updated)}


@router.post("/tenants/{tenant_id}/agents/{slug}/archive")
async def agent_archive(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Archived agents refuse new runs. (The .NET API asks first when workflows use the agent.)"""
    agent = await _agent_or_404(repo, slug)
    refuse_shared(actor, agent)
    if agent["status"] != "archived":
        updated = await repo.update_agent(str(agent["id"]), updated_by=actor.id, status="archived")
        await audit(repo, actor, "archive", agent=updated, slug=slug, before={"status": agent["status"]}, after={"status": "archived"})
        agent = updated
    return {"agent": await agent_view(repo, agent)}


@router.post("/tenants/{tenant_id}/agents/{slug}/restore")
async def agent_restore(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent_or_404(repo, slug)
    refuse_shared(actor, agent)
    if agent["status"] == "archived":
        status = "active" if agent.get("current_version_id") else "draft"
        updated = await repo.update_agent(str(agent["id"]), updated_by=actor.id, status=status)
        await audit(repo, actor, "restore", agent=updated, slug=slug, before={"status": "archived"}, after={"status": status})
        agent = updated
    return {"agent": await agent_view(repo, agent)}


# ------------------------------------------------------------------------------------------------------------------- delete
@router.delete("/tenants/{tenant_id}/agents/{slug}")
async def agent_delete(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Only an agent that was never live (its versions are drafts) and has no runs. Anything with history is archived instead: published versions
    are immutable and a run points at its version."""
    import asyncpg

    agent = await _agent_or_404(repo, slug)
    refuse_shared(actor, agent)
    pool, tenant = repo._pool, repo.tenant_id  # noqa: SLF001
    history = await pool.fetchval(
        "SELECT (SELECT count(*) FROM agents.agent_version WHERE agent_id = $1::uuid AND state <> 'draft') "
        "+ (SELECT count(*) FROM agents.run r JOIN agents.agent_version v ON v.id = r.agent_version_id WHERE v.agent_id = $1::uuid)", str(agent["id"]))
    if history:
        raise refuse(409, "has_history", detail="This agent has been live or has runs on record. Archive it instead of deleting it.")
    try:
        await pool.execute("DELETE FROM agents.agent WHERE id = $1::uuid AND tenant_id = $2", str(agent["id"]), tenant)
    except (asyncpg.ForeignKeyViolationError, asyncpg.RestrictViolationError):
        raise refuse(409, "has_history", detail="This agent is still in use. Archive it instead of deleting it.") from None
    await audit(repo, actor, "delete", agent=None, slug=slug, before={"name": agent["name"], "status": agent["status"]})
    return {"deleted": True, "slug": slug}

