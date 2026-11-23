"""Edit scope of an agent step (contracts/agent-builder/workflow-copy-api.md): "this workflow only" is an own copy of the agent.

Routes under ``/internal/agent-builder/tenants/{tenant}`` (same trust model, authorization and tenant-bound repository as ``api.py``; route keys in
``api_common.DEFAULT_ROUTE_ACTIONS``):

    GET  /agents/{slug}/workflow-copies?workflow_id=   the live copies of the shared agent (one workflow, or all), with ``update_available``
    POST /agents/{slug}/workflow-copies                make (or return) the workflow's own copy                        body {workflow_id}
    GET  /workflow-copies/{copy_slug}                  one copy
    POST /workflow-copies/{copy_slug}/update-from-shared   write the shared agent's live version onto the copy as a DRAFT to review
    POST /workflow-copies/{copy_slug}/promote          the copy becomes a new live version of the shared agent (needs `manage`; the .NET API also requires a Tenant Admin or staff)  body {note?}
    POST /workflow-copies/{copy_slug}/clone            a copy of the copy for another workflow (workflow copy / export)  body {workflow_id}
    POST /workflow-copies/{copy_slug}/archive          retire the copy (workflow deleted, or the step goes back to the shared agent)  body {reason?}
    POST /workflow-copies/archive-for-workflow         retire every live copy of a workflow (the workflow was deleted)  body {workflow_id}

Edits to the copy itself (instructions, skills, rules, checks, tables) use the ordinary draft and data routes with the COPY's slug.
Every change writes an ``agent_edit_audit`` row (who, role, when, what).
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import Actor
from app.agent_builder.store.draft_repo import PendingDraftError, StaleEtagError
from app.agent_builder.store.repo import NotFoundError
from app.agent_builder.store.workflow_copy_repo import CopyConflictError, WorkflowCopyRepository
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-workflow-copies"], dependencies=[Depends(require_key)])

WORKFLOW_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-]{0,63}$")
NOTE_MAX = 300


class CreateBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workflow_id: str = Field(min_length=1, max_length=64)


class PromoteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    note: Optional[str] = Field(default=None, max_length=NOTE_MAX)


class ArchiveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: Optional[str] = Field(default=None, max_length=NOTE_MAX)


def _workflow_id(value: str) -> str:
    v = (value or "").strip()
    if not WORKFLOW_ID_RE.match(v):
        raise HTTPException(status_code=422, detail={"error": "invalid", "issues": [{"path": "workflow_id", "message": "not a valid workflow id"}]})
    return v


def _refuse(status: int, error: str, detail: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"error": error, "detail": detail})


async def _base(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


async def _link(copies: WorkflowCopyRepository, copy_slug: str) -> dict[str, Any]:
    link = await copies.get_by_copy_slug(copy_slug)
    if link is None:
        raise HTTPException(status_code=404, detail="Copy not found.")
    return link


@router.get("/tenants/{tenant_id}/agents/{slug}/workflow-copies")
async def copy_list(tenant_id: str, slug: str, workflow_id: Optional[str] = None, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    base = await _base(repo, slug)
    copies = WorkflowCopyRepository(repo)
    wf = _workflow_id(workflow_id) if workflow_id else None
    links = await copies.list_for_base(base["id"], workflow_id=wf)
    return {"agent": slug, "copies": [await copies.describe(link) for link in links]}


@router.post("/tenants/{tenant_id}/agents/{slug}/workflow-copies")
async def copy_create(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CreateBody)
    base = await _base(repo, slug)
    copies = WorkflowCopyRepository(repo)
    try:
        link, created = await copies.create(base["id"], _workflow_id(body.workflow_id), actor=actor.id, actor_role=actor.role)
    except CopyConflictError as exc:
        raise _refuse(409, "conflict", str(exc)) from None
    except NotFoundError as exc:
        raise _refuse(404, "not_found", str(exc)) from None
    return {"created": created, **await copies.describe(link)}


@router.get("/tenants/{tenant_id}/workflow-copies/{copy_slug}")
async def copy_get(tenant_id: str, copy_slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    copies = WorkflowCopyRepository(repo)
    return await copies.describe(await _link(copies, copy_slug))


@router.post("/tenants/{tenant_id}/workflow-copies/{copy_slug}/update-from-shared")
async def copy_update(tenant_id: str, copy_slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    copies = WorkflowCopyRepository(repo)
    link = await _link(copies, copy_slug)
    try:
        result = await copies.update_from_shared(link, actor=actor.id, actor_role=actor.role)
    except CopyConflictError as exc:
        raise _refuse(409, "conflict", str(exc)) from None
    except (StaleEtagError, PendingDraftError):
        raise _refuse(409, "stale_etag", "The copy was changed by someone else. Reload and try again.") from None
    link = await _link(copies, copy_slug)
    return {"outcome": result["outcome"], "draft_version": result["version"]["number"], **await copies.describe(link)}


@router.post("/tenants/{tenant_id}/workflow-copies/{copy_slug}/promote")
async def copy_promote(tenant_id: str, copy_slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, PromoteBody)
    copies = WorkflowCopyRepository(repo)
    link = await _link(copies, copy_slug)
    try:
        result = await copies.promote(link, actor=actor.id, actor_role=actor.role, note=(body.note or "").strip() or None)
    except CopyConflictError as exc:
        raise _refuse(409, "conflict", str(exc)) from None
    except StaleEtagError:
        raise _refuse(409, "stale_etag", "The shared agent was changed by someone else. Reload and try again.") from None
    link = await _link(copies, copy_slug)
    return {"outcome": result["outcome"], "shared_version": result["version"]["number"], **await copies.describe(link)}


@router.post("/tenants/{tenant_id}/workflow-copies/{copy_slug}/clone")
async def copy_clone(tenant_id: str, copy_slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CreateBody)
    copies = WorkflowCopyRepository(repo)
    source = await _link(copies, copy_slug)
    try:
        link, created = await copies.create(
            source["base_agent_id"], _workflow_id(body.workflow_id), actor=actor.id, actor_role=actor.role, from_copy=source["copy_agent_id"])
    except CopyConflictError as exc:
        raise _refuse(409, "conflict", str(exc)) from None
    return {"created": created, **await copies.describe(link)}


@router.post("/tenants/{tenant_id}/workflow-copies/{copy_slug}/archive")
async def copy_archive(tenant_id: str, copy_slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, ArchiveBody)
    copies = WorkflowCopyRepository(repo)
    link = await _link(copies, copy_slug)
    archived = await copies.archive(link, actor=actor.id, actor_role=actor.role, reason=(body.reason or "archived").strip() or "archived")
    return await copies.describe(archived)


@router.post("/tenants/{tenant_id}/workflow-copies/archive-for-workflow")
async def copy_archive_for_workflow(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CreateBody)
    count = await WorkflowCopyRepository(repo).archive_for_workflow(
        _workflow_id(body.workflow_id), actor=actor.id, actor_role=actor.role, reason="workflow deleted")
    return {"archived": count}
