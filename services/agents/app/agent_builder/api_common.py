"""Pieces shared by the internal Agent Builder routers (BYO models, runs): actor authorization and the tenant pool.

Trust model (same as ``app/llm/gateway_tenants.py``): the .NET API authenticates the person and calls with ``X-Gateway-Key``
(checked by ``require_key``); ``X-Actor-Role`` / ``X-Actor`` / ``X-Tenant-Id`` say who acts, and this module enforces the scope.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel

ROLES = ("staff", "tenant_admin")


def norm(t: str) -> str:
    return (t or "").replace("-", "").strip().lower()


class Actor(BaseModel):
    id: str
    role: str


def canon(tenant_id: str) -> str:
    """The canonical (lower-case, hyphenated) form of a tenant UUID; 404 for anything else, so an arbitrary string can never
    select the fallback database or a second 'tenant' spelling of the same UUID."""
    import uuid

    try:
        return str(uuid.UUID(str(tenant_id).strip()))
    except ValueError:
        raise HTTPException(status_code=404, detail="Not Found") from None


def authorize(request: Request, tenant_id: str) -> Actor:
    """staff: any tenant in the path. tenant_admin: only the tenant named in X-Tenant-Id. Anything else: 403."""
    role = (request.headers.get("x-actor-role") or "").strip().lower()
    actor = (request.headers.get("x-actor") or "").strip()[:120]
    if role not in ROLES or not actor:
        raise HTTPException(status_code=403, detail="Forbidden")
    if role == "tenant_admin" and (not norm(request.headers.get("x-tenant-id") or "") or norm(request.headers.get("x-tenant-id") or "") != norm(tenant_id)):
        raise HTTPException(status_code=403, detail="Forbidden")
    canon(tenant_id)
    return Actor(id=actor, role=role)


def schema_gate(request: Request) -> Any:
    """The process-wide ``TenantSchemaGate`` (created on first use from settings)."""
    gate = getattr(request.app.state, "agent_builder_schema_gate", None)
    if gate is None:
        from app.agent_builder.store.startup import TenantSchemaGate
        from app.config import get_settings

        st = get_settings()
        gate = TenantSchemaGate(getattr(st, "agent_builder_schema_mode", "lazy"), retry_after_s=getattr(st, "agent_builder_schema_retry_s", 60.0))
        request.app.state.agent_builder_schema_gate = gate
    return gate


async def tenant_pool(request: Request, tenant_id: str) -> Any:
    """Tenant database pool with schema ``agents`` ensured. A tenant whose database cannot be used gets a 503 for this
    request only; nothing else is affected. Call only after ``authorize``."""
    from app.agent_builder.store.startup import AgentBuilderUnavailable

    pools = getattr(request.app.state, "ap_tenant_pools", None)
    if pools is None:
        raise HTTPException(status_code=503, detail="Tenant databases are not available.")
    try:
        pool = await pools.acquire(tenant_id)
    except Exception:  # noqa: BLE001 - the pool layer already logged the (redacted) cause
        raise HTTPException(status_code=503, detail="The tenant database is not available.") from None
    try:
        await schema_gate(request).ensure(pool, tenant_id)
    except AgentBuilderUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return pool
