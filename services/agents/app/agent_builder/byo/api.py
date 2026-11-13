"""Internal endpoints for tenant BYO model settings.

Same trust model as the gateway admin routes (``app/llm/gateway_tenants.py``): the .NET API authenticates the person, then
calls these with ``X-Gateway-Key`` (``GATEWAY_ADMIN_KEY``; unset/short means 404, so they cannot end up open by mistake).
Two extra headers state who is acting, and this router enforces the scope itself (defence in depth):

* ``X-Actor-Role: staff``         EZOFIS platform staff: any tenant in the path.
* ``X-Actor-Role: tenant_admin``  only the tenant named in ``X-Tenant-Id``; a different tenant in the path is 403.
* anything else / missing         403.
``X-Actor`` (user id or email) is recorded as created_by / updated_by and in the audit log line.

Responses never contain a key: only ``has_key`` and ``key_hint`` (last 4). Request bodies carry ``api_key`` only on create /
update / set-key; it is never logged, echoed or put in an error message.
"""
from __future__ import annotations

import logging
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError

from app.agent_builder.byo import service
from app.agent_builder.byo.crypto import SecretBox, SecretError, SecretKeyUnavailable
from app.agent_builder.byo.repo import ByoConflict, ByoModelRepository, ByoNotFound
from app.config import get_settings
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder.byo")

router = APIRouter(prefix="/internal/agent-builder/tenants/{tenant_id}/byo-models", tags=["agent-builder-byo"], dependencies=[Depends(require_key)])

ROLES = ("staff", "tenant_admin")


def _norm(t: str) -> str:
    return (t or "").replace("-", "").strip().lower()


class Actor(BaseModel):
    id: str
    role: str


def authorize(request: Request, tenant_id: str) -> Actor:
    role = (request.headers.get("x-actor-role") or "").strip().lower()
    actor = (request.headers.get("x-actor") or "").strip()[:120]
    if role not in ROLES or not actor:
        raise HTTPException(status_code=403, detail="Forbidden")
    if role == "tenant_admin" and (not _norm(request.headers.get("x-tenant-id") or "") or _norm(request.headers.get("x-tenant-id") or "") != _norm(tenant_id)):
        raise HTTPException(status_code=403, detail="Forbidden")
    return Actor(id=actor, role=role)


class _Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateBody(_Fields):
    label: str
    provider: Literal["azure-openai", "openai-compatible"]
    endpoint: str
    deployment: str
    api_version: str = ""
    api_style: Literal["chat", "responses"] = "chat"
    reasoning_effort: Optional[Literal["none", "low", "medium", "high"]] = None
    is_reasoning_model: Optional[StrictBool] = None
    api_key: str = Field(repr=False)
    enabled: bool = True
    make_default: bool = False


class UpdateBody(_Fields):
    label: Optional[str] = None
    provider: Optional[Literal["azure-openai", "openai-compatible"]] = None
    endpoint: Optional[str] = None
    deployment: Optional[str] = None
    api_version: Optional[str] = None
    api_style: Optional[Literal["chat", "responses"]] = None
    reasoning_effort: Optional[Literal["none", "low", "medium", "high"]] = None
    is_reasoning_model: Optional[StrictBool] = None
    enabled: Optional[bool] = None
    api_key: Optional[str] = Field(default=None, repr=False)
    clear_key: bool = False


class KeyBody(_Fields):
    api_key: str = Field(repr=False)


_CONNECTION_FIELDS = {"provider", "endpoint", "api_version"}


async def get_actor(request: Request, tenant_id: str) -> Actor:
    return authorize(request, tenant_id)


async def get_repo(request: Request, tenant_id: str, actor: Actor = Depends(get_actor)) -> ByoModelRepository:
    """Tenant pool (agents schema ensured) + the secret box built from settings. Depends on get_actor, so authorization
    always runs before any database access. Overridable in tests."""
    pools = getattr(request.app.state, "ap_tenant_pools", None)
    if pools is None:
        raise HTTPException(status_code=503, detail="Tenant databases are not available.")
    from app.agent_builder.store import ensure_schema

    pool = await pools.acquire(tenant_id)
    await ensure_schema(pool)
    try:
        box = SecretBox.from_settings(get_settings())
    except SecretKeyUnavailable:
        raise HTTPException(status_code=503, detail="BYO key storage is not configured on the server.") from None
    return ByoModelRepository(pool, tenant_id, box)


async def _body(request: Request, model: type[BaseModel]):
    """Parse the JSON body by hand: FastAPI's automatic 422 echoes the offending input, which here would include the api_key."""
    try:
        raw = await request.json()
        return model.model_validate(raw)
    except ValidationError as exc:
        problems = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
        raise HTTPException(status_code=422, detail=problems[:300]) from None
    except Exception:  # noqa: BLE001 - malformed JSON
        raise HTTPException(status_code=422, detail="body must be a JSON object") from None


def _allow_private() -> bool:
    return bool(get_settings().byo_allow_private_endpoints)


def _fail(exc: Exception) -> HTTPException:
    if isinstance(exc, ByoNotFound):
        return HTTPException(status_code=404, detail="Model not found.")
    if isinstance(exc, ByoConflict):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, service.ByoValidationError):
        return HTTPException(status_code=422, detail=str(exc))
    if isinstance(exc, SecretKeyUnavailable):
        return HTTPException(status_code=503, detail="BYO key storage is not configured on the server.")
    if isinstance(exc, SecretError):
        return HTTPException(status_code=409, detail="The stored key cannot be read; set the key again.")
    raise exc


def _audit(action: str, actor: Actor, tenant_id: str, model_id: Optional[str] = None) -> None:
    logger.info("byo_model_" + action, extra={"tenant_id": tenant_id, "model_id": model_id, "actor": actor.id, "actor_role": actor.role})


@router.get("")
async def list_models(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    return {"models": await repo.list()}


@router.post("", status_code=201)
async def create_model(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, CreateBody)
    try:
        fields = service.validate_fields(body.model_dump(exclude={"api_key", "make_default"}), allow_private=_allow_private())
        key = service.validate_api_key(body.api_key)
        model = await repo.create(actor=actor.id, api_key=key, **fields)
        if body.make_default:
            model = await repo.set_default(model["id"], actor=actor.id)
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("created", actor, tenant_id, model["id"])
    return model


@router.get("/{model_id}")
async def get_model(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    try:
        return await repo.get(model_id)
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None


@router.patch("/{model_id}")
async def update_model(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, UpdateBody)
    sent = body.model_dump(exclude={"api_key", "clear_key"}, exclude_unset=True)
    try:
        fields = service.validate_fields(sent, allow_private=_allow_private(), partial=True)
        key = service.validate_api_key(body.api_key)
        if _CONNECTION_FIELDS & set(fields):
            cur = await repo.get(model_id)
            changed = any(fields[k] != cur.get(k) for k in _CONNECTION_FIELDS & set(fields))
            if changed and not key:
                # A new endpoint with the old stored key would let whoever edits the endpoint capture the key.
                raise service.ByoValidationError("changing provider, endpoint or api_version requires sending the api_key again")
        model = await repo.update(model_id, actor=actor.id, api_key=key, clear_key=body.clear_key, **fields)
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("updated", actor, tenant_id, model_id)
    return model


@router.put("/{model_id}/key")
async def set_key(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, KeyBody)
    """Replace only the key; every other field stays."""
    try:
        model = await repo.update(model_id, actor=actor.id, api_key=service.validate_api_key(body.api_key))
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("key_replaced", actor, tenant_id, model_id)
    return model


@router.delete("/{model_id}", status_code=204, response_class=Response)
async def delete_model(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> Response:
    try:
        await repo.delete(model_id)
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("deleted", actor, tenant_id, model_id)
    return Response(status_code=204)


@router.post("/{model_id}/default")
async def make_default(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    try:
        model = await repo.set_default(model_id, actor=actor.id)
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("default_set", actor, tenant_id, model_id)
    return model


@router.post("/clear-default", status_code=204, response_class=Response)
async def clear_default(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> Response:
    """Back to the platform default model."""
    await repo.clear_default(actor=actor.id)
    _audit("default_cleared", actor, tenant_id)
    return Response(status_code=204)


@router.post("/{model_id}/test")
async def test_model(tenant_id: str, model_id: str, request: Request, actor: Actor = Depends(get_actor), repo: ByoModelRepository = Depends(get_repo)) -> dict[str, Any]:
    try:
        result = await service.test_connection(repo, model_id, allow_private=_allow_private())
    except Exception as exc:  # noqa: BLE001
        raise _fail(exc) from None
    _audit("tested", actor, tenant_id, model_id)
    return result
