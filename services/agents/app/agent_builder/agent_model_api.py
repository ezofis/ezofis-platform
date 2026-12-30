"""Routes for one agent's own model (rules: ``agent_models.py``; contract: contracts/agent-builder/agent-model-api.md).

For the customer, under ``/internal/agent-builder/tenants/{tenant}`` (trust model and authorization of ``api.py``):

    GET /agents/{slug}/model    the model the agent uses; the choices for those who may change it     agent_model_read   (view)
    PUT /agents/{slug}/model    {model_id | null}: one of the choices                                 agent_model_write  (manage + administrator)

For staff, under ``/internal/gateway/tenants/{tenant}/agent-builder`` (shared gateway key, like ``staff_setup.py``):

    GET /agent-models           every agent with its model, the usable models and the customer's list
    PUT /agent-models/{slug}    {model_id | null}: any usable model
    PUT /allowed-models         {model_ids: [...]}: what the customer's administrators may choose from; [] = only staff change models
"""
from __future__ import annotations

import logging
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.agent_builder import agent_models
from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor, canon, tenant_pool
from app.agent_builder.lifecycle_api import audit
from app.agent_builder.staff_setup import STAFF_ACTOR
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-model"], dependencies=[Depends(require_key)])
staff_router = APIRouter(prefix="/internal/gateway/tenants", tags=["gateway-admin"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({"agent_model_get": "agent_model_read", "agent_model_put": "agent_model_write"})
DEFAULT_ROUTE_ACTIONS.setdefault("agent_model_read", ["view"])
DEFAULT_ROUTE_ACTIONS.setdefault("agent_model_write", ["manage"])

MAX_ALLOWED = 100


def _uuid_text(value: str) -> str:
    return str(uuid.UUID(value))


class ModelBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model_id: Optional[str]  # required, so that an empty body never removes the agent's model

    @field_validator("model_id")
    @classmethod
    def _id(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else _uuid_text(v)


class AllowedBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model_ids: list[str] = Field(max_length=MAX_ALLOWED)

    @field_validator("model_ids")
    @classmethod
    def _ids(cls, v: list[str]) -> list[str]:
        return [_uuid_text(i) for i in v]


# ---------------------------------------------------------------------------------------------------------------------------- shared
def _catalog(request: Request) -> Any:
    store = getattr(request.app.state, "catalog_store", None)
    if store is None:
        raise HTTPException(status_code=503, detail="The model catalog is not available.")
    return store


async def own_model_label(repo: Any) -> Optional[str]:
    """The customer's own default model (Settings) when runs use it, else None. Same condition as ``api.build_runner``."""
    from app.agent_builder.byo.crypto import SecretBox, SecretKeyUnavailable
    from app.agent_builder.byo.repo import ByoModelRepository
    from app.config import get_settings

    try:
        box = SecretBox.from_settings(get_settings())
    except SecretKeyUnavailable:
        return None
    models = await ByoModelRepository(repo._pool, repo.tenant_id, box).list()  # noqa: SLF001 - same package, same tenant binding
    return next((m["label"] for m in models if m.get("is_default") and m.get("enabled")), None)


async def _overview(catalog: Any, repo: Any) -> agent_models.ModelOverview:
    return await agent_models.ModelOverview.load(catalog, repo, repo.tenant_id, await own_model_label(repo))


async def _save(catalog: Any, repo: Any, actor: Actor, agent: dict[str, Any], model_id: Optional[str], choices: list[dict[str, Any]]) -> None:
    done = await agent_models.set_model(catalog, repo.tenant_id, agent, model_id, choices)
    if done["before"] != done["after"]:
        await audit(repo, actor, "model", agent=agent, slug=agent["slug"], before={"model": done["before"]}, after={"model": done["after"]})


# -------------------------------------------------------------------------------------------------------------------------- customer
def _may_change(actor: Actor) -> bool:
    """A model costs money, so ``manage`` alone is not enough: the caller is also an administrator of the account (or staff)."""
    return "manage" in actor.perms and (actor.role in ("staff", "tenant_admin") or actor.tenant_admin)


async def _choices(catalog: Any, repo: Any, actor: Actor) -> list[dict[str, Any]]:
    """What this caller may choose: staff any usable model, an administrator the models staff opened for the account, others nothing."""
    if not _may_change(actor):
        return []
    return await agent_models.usable_models(catalog) if actor.role == "staff" else await agent_models.allowed_models(catalog, repo)


async def _agent(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Not Found")
    return agent


async def _view(catalog: Any, repo: Any, actor: Actor, agent: dict[str, Any]) -> dict[str, Any]:
    overview = await _overview(catalog, repo)
    choices = await _choices(catalog, repo, actor)
    return {"slug": agent["slug"], "chosen": overview.chosen(agent["id"]), "effective": overview.effective(agent["id"]),
            "default": overview.without_choice(agent["id"]), "can_change": bool(choices), "choices": choices}


@router.get("/tenants/{tenant_id}/agents/{slug}/model")
async def agent_model_get(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent(repo, slug)
    return await _view(_catalog(request), repo, actor, agent)


@router.put("/tenants/{tenant_id}/agents/{slug}/model")
async def agent_model_put(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    if not _may_change(actor):
        raise HTTPException(status_code=403, detail={"error": "forbidden", "detail": "Only an Admin can change the model of an agent."})
    body = await _body(request, ModelBody)
    agent = await _agent(repo, slug)
    catalog = _catalog(request)
    choices = await _choices(catalog, repo, actor)
    if not choices:
        raise HTTPException(status_code=409, detail={"error": "models_not_open", "detail": "EZOFIS manages the models of this account. Ask EZOFIS to change it."})
    try:
        await _save(catalog, repo, actor, agent, body.model_id, choices)
    except agent_models.ModelNotUsable as exc:
        raise HTTPException(status_code=422, detail={"error": "model_not_allowed", "detail": str(exc)}) from None
    return await _view(catalog, repo, actor, agent)


# ----------------------------------------------------------------------------------------------------------------------------- staff
async def staff_repo(tenant_id: str, request: Request) -> Any:
    """Tenant-bound repository for the staff routes (the API has checked platform staff). Overridable in tests."""
    from app.agent_builder.store import AgentBuilderRepository

    tid = canon(tenant_id)
    return AgentBuilderRepository(await tenant_pool(request, tid), tid)


async def _staff_view(catalog: Any, repo: Any) -> dict[str, Any]:
    overview = await _overview(catalog, repo)
    agents = await repo.list_agents()
    slugs = {str(a["id"]): a["slug"] for a in agents}
    return {
        "models": await agent_models.usable_models(catalog),
        "allowed_model_ids": [m["id"] for m in await agent_models.allowed_models(catalog, repo)],
        "own_model": overview.own_model,
        "default": overview.default,
        "agents": [{"slug": a["slug"], "name": a["name"], "status": a["status"], "copy_of": slugs.get(overview.base_of(a["id"]) or ""),
                    "chosen": overview.chosen(a["id"]), "effective": overview.effective(a["id"])} for a in agents],
    }


@staff_router.get("/{tenant_id}/agent-builder/agent-models")
async def staff_agent_models(request: Request, repo: Any = Depends(staff_repo)) -> dict[str, Any]:
    return await _staff_view(_catalog(request), repo)


@staff_router.put("/{tenant_id}/agent-builder/agent-models/{slug}")
async def staff_set_agent_model(slug: str, request: Request, repo: Any = Depends(staff_repo)) -> dict[str, Any]:
    body = await _body(request, ModelBody)
    catalog = _catalog(request)
    agent = await _agent(repo, slug)
    try:
        await _save(catalog, repo, STAFF_ACTOR, agent, body.model_id, await agent_models.usable_models(catalog))
    except agent_models.ModelNotUsable as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    return await _staff_view(catalog, repo)


@staff_router.put("/{tenant_id}/agent-builder/allowed-models")
async def staff_set_allowed_models(request: Request, repo: Any = Depends(staff_repo)) -> dict[str, Any]:
    body = await _body(request, AllowedBody)
    catalog = _catalog(request)
    try:
        await agent_models.set_allowed(catalog, repo, body.model_ids, actor=STAFF_ACTOR.id, actor_role=STAFF_ACTOR.role)
    except agent_models.ModelNotUsable as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    logger.info("staff_allowed_models_set", extra={"tenant_id": repo.tenant_id, "count": len(body.model_ids)})
    return await _staff_view(catalog, repo)
