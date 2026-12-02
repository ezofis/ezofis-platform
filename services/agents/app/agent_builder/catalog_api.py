"""Read / catalog endpoints of the Agent Builder (Phase 2, package P2-A; contract: contracts/agent-builder/agents-service-additions.md).

    GET  /internal/agent-builder/tenants/{tenant}/agents?status=published|draft|archived
    GET  /internal/agent-builder/tenants/{tenant}/agents/{slug}
    GET  /internal/agent-builder/tenants/{tenant}/agents/{slug}/versions
    GET  /internal/agent-builder/tenants/{tenant}/agent-versions/{version_id}/summary   output schema + display + routing + inputs (no prompts)
    POST /internal/agent-builder/tenants/{tenant}/agents/import                        a definition as a DRAFT (never published)
    POST /internal/agent-builder/tenants/{tenant}/starter-agents/install               staff only: Document Preparation + FTL Qualify

Same trust model, authorization (``api.get_actor`` -> ``api_common.authorize_route``) and tenant-bound repository as ``api.py``. Nothing
here returns instructions, skills, rules or prompt text: the editor and the ticket view need the shape of the output and its routing.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app.agent_builder import observability
from app.agent_builder.api import _body, _iso, get_actor, get_repo, _version_view  # noqa: F401 - same dependencies as the run router
from app.agent_builder.api_common import Actor
from app.agent_builder.display import full_display_block
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-catalog"], dependencies=[Depends(require_key)])

LIST_STATUSES = ("published", "draft", "archived")
KIND_ICONS = {"extract": "file-text", "classify": "tags", "decide": "file-search", "generate": "sparkles"}
STARTER_SLUGS = ("document-preparation", "ftl-qualify")


# ------------------------------------------------------------------ views
async def _current_definition(repo: Any, agent: dict[str, Any]) -> tuple[Optional[dict[str, Any]], Optional[dict[str, Any]]]:
    """(version row, definition) of the agent's published version, or of its newest version when none is published."""
    from app.agent_builder.store import NotFoundError

    try:
        if agent.get("current_version_id"):
            v = await repo.get_version(str(agent["current_version_id"]))
        else:
            versions = await repo.list_versions(str(agent["id"]))
            if not versions:
                return None, None
            v = versions[0]
    except NotFoundError:
        return None, None
    return v, v.get("definition") or {}


async def released_agent_ids(repo: Any) -> set[str]:
    """Ids of the agents EZOFIS released into this tenant (releases.py), one query for the whole list. A repository without a database
    (test doubles) has none."""
    from app.agent_builder.releases import SETTING_PREFIX

    pool = getattr(repo, "_pool", None)
    if pool is None:
        return set()
    rows = await pool.fetch("SELECT key FROM agents.tenant_setting WHERE tenant_id = $1 AND key LIKE $2", repo.tenant_id, SETTING_PREFIX + "%")
    return {str(r["key"])[len(SETTING_PREFIX):] for r in rows}


async def _agent_row(repo: Any, agent: dict[str, Any], released: Optional[set[str]] = None) -> dict[str, Any]:
    if released is None:
        released = await released_agent_ids(repo)
    version, definition = await _current_definition(repo, agent)
    current = version if version is not None and agent.get("current_version_id") else None
    display = (definition or {}).get("display") or {}
    return {
        "slug": agent["slug"], "name": agent["name"], "description": agent.get("description") or "", "kind": agent["kind"],
        "status": agent["status"], "current_version": current["number"] if current else None,
        "current_version_id": str(agent["current_version_id"]) if agent.get("current_version_id") else None,
        "icon": KIND_ICONS.get(agent["kind"]), "display": {"tab_title": display["tab_title"]} if display.get("tab_title") else {},
        "updated_at": _iso(agent.get("updated_at")),
        # Released by EZOFIS: the designer shows it read-only (its instructions are not readable here).
        "managed": str(agent["id"]) in released,
    }


def _list_version_row(v: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(v["id"]), "number": v["number"], "state": v["state"], "published_at": _iso(v.get("published_at")),
            "note": v.get("note"), "content_hash": v.get("content_hash"), "meta": v.get("meta") or {}}


def _routing_outcomes(d: Any) -> list[dict[str, str]]:
    """Routing outcomes in a stable order: the order of the routing field's enum in the output schema, then any others. (The stored
    definition is JSONB, which does not keep the key order of the YAML.)"""
    routing = d.output.routing
    enum = (((d.output.json_schema or {}).get("properties") or {}).get(routing.field) or {}).get("enum") or []
    keys = [str(v) for v in enum if str(v) in routing.map] + [k for k in routing.map if k not in {str(v) for v in enum}]
    return [{"value": k, "outcome": routing.map[k]} for k in keys]


def build_version_summary(agent: dict[str, Any], version: dict[str, Any]) -> dict[str, Any]:
    """The ``versionSummary`` body: what the editor and the ticket view need, never a prompt, instruction or rule text."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.docprep.tools import DOCPREP_TOOL_NAMES

    d = definition_from_dict(version["definition"])
    routing = d.output.routing
    return {
        "agent": agent["slug"], "name": d.name or agent["name"], "version_id": str(version["id"]), "number": version["number"],
        "state": version["state"],
        "output_schema": d.output.json_schema if d.output.json_schema is not None else {"type": "object"},
        "display": full_display_block(d.display.model_dump(mode="json", exclude_none=True) if d.display else None),
        "routing": {"field": routing.field, "outcomes": _routing_outcomes(d)} if routing else None,
        "inputs": {"accepts_files": bool(d.inputs.documents) or bool(DOCPREP_TOOL_NAMES & set(d.tools)), "documents": bool(d.inputs.documents),
                   "fields": list(d.inputs.fields)},
        "validators": [{"id": v.id, "severity": v.severity, "applies_to": v.applies_to, "message": v.message} for v in d.validators],
        "tools": list(d.tools),
        "on_failure": {"max_repairs": d.on_failure.max_repairs, "outcome": d.on_failure.outcome},
        "model": {"source": d.model.source},
    }


async def _agent_or_404(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


# ------------------------------------------------------------------ reads
@router.get("/tenants/{tenant_id}/agents")
async def list_agents(tenant_id: str, status: str = "published", actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Default ``published``: agents with a published version that are not archived. ``draft``: agents never published. ``archived``."""
    if status not in LIST_STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(LIST_STATUSES)}")
    from app.agent_builder.store.workflow_copy_repo import copy_agent_ids_of

    copies = await copy_agent_ids_of(repo)
    agents = [a for a in await repo.list_agents() if str(a["id"]) not in copies]  # a workflow's own copy is reached through its workflow, not the picker
    if status == "published":
        agents = [a for a in agents if a.get("current_version_id") and a["status"] != "archived"]
    else:
        agents = [a for a in agents if a["status"] == status]
    released = await released_agent_ids(repo)
    return {"agents": [await _agent_row(repo, a, released) for a in agents]}


@router.get("/tenants/{tenant_id}/agents/{slug}")
async def get_agent(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent_or_404(repo, slug)
    versions = await repo.list_versions(str(agent["id"]))
    return {**await _agent_row(repo, agent), "owner": agent.get("owner"), "created_by": agent.get("created_by"), "versions": len(versions)}


@router.get("/tenants/{tenant_id}/agents/{slug}/versions")
async def list_agent_versions(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent_or_404(repo, slug)
    return {"versions": [_list_version_row(v) for v in await repo.list_versions(str(agent["id"]))]}


@router.get("/tenants/{tenant_id}/agent-versions/{version_id}/summary")
async def version_summary(tenant_id: str, version_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.api import _uuid
    from app.agent_builder.store import NotFoundError

    try:
        version = await repo.get_version(_uuid(version_id, "version id"))
        agent = await repo.get_agent(str(version["agent_id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    return build_version_summary(agent, version)


# ----------------------------------------------------------------- import
@router.post("/tenants/{tenant_id}/agents/import", status_code=201)
async def import_agent(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> Any:
    """Save a definition (YAML or JSON text, or a JSON object) as the agent's DRAFT version; a new slug creates the agent. Never
    publishes: publishing needs a passing evaluation (``POST .../publish``). 422 lists every problem with its path."""
    from pydantic import BaseModel, ConfigDict

    from app.agent_builder.definition import DefinitionError, definition_warnings, load_definition
    from app.agent_builder.store import ImmutableVersionError, NotFoundError

    class ImportBody(BaseModel):
        model_config = ConfigDict(extra="forbid")
        definition: Any
        format: Optional[str] = None

    body = await _body(request, ImportBody)
    if body.format not in (None, "yaml", "json"):
        raise HTTPException(status_code=422, detail="format must be yaml or json")
    if not isinstance(body.definition, (str, dict)) or not body.definition:
        raise HTTPException(status_code=422, detail="definition must be YAML/JSON text or an object")
    try:
        definition = load_definition(body.definition, body.format)  # type: ignore[arg-type]
        if actor.role != "staff":  # an import onto a released agent's slug would replace its draft (releases.py)
            from app.agent_builder.api import released_agent

            if await released_agent(repo, await repo.find_agent_by_slug(definition.agent)):
                raise HTTPException(status_code=403, detail={"error": "released_agent_read_only",
                                                             "detail": "This agent is provided by EZOFIS and cannot be changed here."})
        version = await repo.import_definition(body.definition, fmt=body.format, created_by=actor.id, publish=False, note="Imported")
    except DefinitionError as exc:
        raise HTTPException(status_code=422, detail={"error": "invalid_definition", "issues": [{"path": i.path, "message": observability.clip(i.message, 300)} for i in exc.issues][:30]}) from None
    except (ImmutableVersionError, NotFoundError, ValueError) as exc:
        raise HTTPException(status_code=409, detail=observability.clip(str(exc), 300)) from None
    warnings = definition_warnings(definition)
    if version["number"] == 1:  # a new agent made through the module starts with the evaluation gate on (settings_api, decision 1)
        from app.agent_builder import settings_api

        await settings_api.stamp_new_agent(repo, str(version["agent_id"]))
    logger.info("agent_definition_imported", extra={"tenant_id": tenant_id, "agent": definition.agent, "agent_version": version["number"], "actor": actor.id, "actor_role": actor.role})
    out: dict[str, Any] = {"version": _version_view(version)}
    if warnings:
        out["warnings"] = warnings[:30]
    return JSONResponse(out, status_code=201)


# ----------------------------------------------------------- starter agents
async def install_starters(repo: Any, actor: Actor, slugs: tuple[str, ...] = STARTER_SLUGS) -> dict[str, Any]:
    """Install the shipped agents. An agent whose published ``content_hash`` already equals the shipped definition is ``skipped``. Starter
    content is trusted, so publishing skips the evaluation gate (the static definition check still runs; the version's meta says
    ``starter``). A definition the static check refuses (FTL Qualify needs its rule books and price book, which are customer data and are
    imported separately) stays a DRAFT and is reported with its ``issues``."""
    from app.agent_builder.builtin import builtin_path
    from app.agent_builder.definition import load_definition
    from app.agent_builder.validators.adapter import publish_check

    installed: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for slug in slugs:
        text = builtin_path(slug).read_text(encoding="utf-8")
        shipped = load_definition(text, "yaml").content_hash()
        agent = await repo.find_agent_by_slug(slug)
        if agent is not None and agent.get("current_version_id"):
            cur = await repo.get_version(str(agent["current_version_id"]))
            if cur.get("content_hash") == shipped:
                skipped.append({"slug": slug, "version": cur["number"], "reason": "up_to_date"})
                continue
        draft = await repo.import_definition(text, fmt="yaml", created_by=actor.id, publish=False, note="Starter agent")
        item: dict[str, Any] = {"slug": slug, "version": draft["number"], "state": draft["state"]}
        try:
            published = await repo.publish_version(draft["id"], check=publish_check, expected_hash=draft.get("content_hash"),
                                                   meta={"published_by": actor.id, "published_by_role": actor.role, "starter": True, "publish_evidence": {"gate": "starter_agent"}})
            item["state"] = published["state"]
        except ValueError as exc:  # DefinitionError: static check issues; the draft stays saved
            item["issues"] = [observability.clip(line.strip(" -"), 300) for line in str(exc).splitlines() if line.strip()][:20]
        installed.append(item)
    return {"installed": installed, "skipped": skipped}


@router.post("/tenants/{tenant_id}/starter-agents/install")
async def install_starter_agents(tenant_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    out = await install_starters(repo, actor)
    logger.info("starter_agents_installed", extra={"tenant_id": tenant_id, "actor": actor.id, "installed": [i["slug"] for i in out["installed"]],
                                                    "skipped": [i["slug"] for i in out["skipped"]]})
    return out
