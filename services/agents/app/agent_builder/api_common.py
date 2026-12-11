"""Pieces shared by the internal Agent Builder routers (BYO models, runs): actor authorization and the tenant pool.

Trust model (same as ``app/llm/gateway_tenants.py``): the .NET API authenticates the person and calls with ``X-Gateway-Key``
(checked by ``require_key``); ``X-Actor-Role`` / ``X-Actor`` / ``X-Tenant-Id`` say who acts, and this module enforces the scope.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, Request
from pydantic import BaseModel

ROLES = ("staff", "tenant_admin")  # roles of the Phase 1 routes that stay administrative (BYO models)
ALL_ROLES = ("staff", "tenant_admin", "workflow_engine", "tenant_user")
ACTIONS = ("view", "create", "edit", "delete", "approve", "export", "manage")
ANY = "any"  # required-action token: any Agent Builder action will do (publish / rollback: no extra permission, the evaluation gate applies)
STAFF_ONLY = "staff"  # required-action token: the staff role only

# Route key -> required actions (all of them). The default is the table of contracts/agent-builder/agents-service-additions.md section 2.
# ``AGENT_BUILDER_ROUTE_ACTIONS`` (JSON object, same shape) overrides single entries, so tightening later is configuration, not code.
DEFAULT_ROUTE_ACTIONS: dict[str, list[str]] = {
    "agent_read": ["view"],            # GET /agents, /agents/{slug}, /agents/{slug}/versions, /agent-versions/{id}/summary
    "agent_import": ["edit"],          # POST /agents/import (a draft, never published)
    "starter_install": [STAFF_ONLY],   # POST /starter-agents/install
    "run_create": ["create"],          # POST /agent-runs
    "run_get": ["view"],               # GET /agent-runs/{id}
    "run_list": ["view"],              # GET /agent-runs
    "run_get_full": ["view", "manage"],  # GET /agent-runs/{id}?detail=full (prompts and tool payloads)
    "publish": [ANY],                  # POST /agent-versions/{id}/publish
    "rollback": [ANY],                 # POST /agents/{slug}/rollback
    "policy_read": ["manage"],         # GET /agents/{slug}/publish-policy
    "policy_write": ["manage"],        # PUT /agents/{slug}/publish-policy
    "tenant_health": ["view"],         # GET /health (tenant)
    "draft_read": ["edit"],            # GET /agents/{slug}/draft[/sections/{s}|/history|/diff|/audit|/settings] (returns instructions, skills and rules text)
    "draft_write": ["edit"],           # PUT /agents/{slug}/draft/sections/{s}, POST /agents/{slug}/draft/rollback
    "data_read": ["edit"],             # GET /agents/{slug}/data/... (tables, rules, documents: returns customer data)
    "data_write": ["edit"],            # POST/PUT/DELETE /agents/{slug}/data/... (every Save = a new resource revision, audited)
    "settings_read": ["view"],         # GET /settings (the account's publish rules and gate; every user may read the rules their agent is judged by)
    "settings_write": ["manage"],      # PUT /settings (thresholds, minimum cases, gate; audited)
    "draft_settings_write": ["manage"],  # PUT /agents/{slug}/draft/settings (the tenant's evaluation gate for Save)
    "copy_read": ["edit"],             # GET /agents/{slug}/workflow-copies, /workflow-copies/{slug}
    "copy_write": ["edit"],            # POST /agents/{slug}/workflow-copies, /workflow-copies/{slug}/update-from-shared|clone|archive
    "copy_promote": ["manage"],        # POST /workflow-copies/{slug}/promote (changes the shared agent for every workflow; the .NET API also requires a Tenant Admin or staff)
}
ENGINE_ROUTES = frozenset({"run_create", "run_get", "run_list", "chat_fill"})  # the only routes of the workflow_engine role, whatever the table says


def norm(t: str) -> str:
    return (t or "").replace("-", "").strip().lower()


class Actor(BaseModel):
    id: str
    role: str
    perms: frozenset[str] = frozenset()
    # Gap G-14 (contracts/agent-builder/mcp-tools.md): ``draft`` when the caller sent ``X-Expect-Save-Mode: draft``. Definition and data writes
    # then refuse with 409 ``save_would_be_live`` instead of saving straight to live (draft_api.require_expected_mode).
    expect_save_mode: str | None = None
    # An administrator of the caller's own tenant (``X-Actor-Tenant-Admin: true`` from the API, only with role tenant_user). Not a role: it
    # opens no route, it only lets the caller link shared tables to an agent (data_tables_repo.require_admin_for_new_links).
    tenant_admin: bool = False


def canon(tenant_id: str) -> str:
    """The canonical (lower-case, hyphenated) form of a tenant UUID; 404 for anything else, so an arbitrary string can never
    select the fallback database or a second 'tenant' spelling of the same UUID."""
    import uuid

    try:
        return str(uuid.UUID(str(tenant_id).strip()))
    except ValueError:
        raise HTTPException(status_code=404, detail="Not Found") from None


# Endpoint function name -> route key of DEFAULT_ROUTE_ACTIONS. The router dependency resolves the key from the matched route, so an
# endpoint missing here answers 403 (fail closed) instead of running unchecked.
ENDPOINT_ROUTES: dict[str, str] = {
    "create_run": "run_create", "get_run": "run_get", "list_runs": "run_list", "publish_version": "publish", "rollback_agent": "rollback",
    "get_publish_policy": "policy_read", "set_publish_policy": "policy_write", "tenant_health": "tenant_health",
    "list_agents": "agent_read", "get_agent": "agent_read", "list_agent_versions": "agent_read", "version_summary": "agent_read",
    "import_agent": "agent_import", "install_starter_agents": "starter_install",
    "draft_get": "draft_read", "draft_get_section": "draft_read", "draft_history": "draft_read", "draft_diff": "draft_read", "draft_audit": "draft_read",
    "draft_settings_get": "draft_read", "draft_put_section": "draft_write", "draft_rollback": "draft_write", "draft_settings_put": "draft_settings_write",
    "settings_get": "settings_read", "settings_put": "settings_write",
    "data_overview": "data_read",
    "data_templates": "data_read",
    "tables_list": "data_read",
    "tables_get": "data_read",
    "tables_rows": "data_read",
    "rules_list": "data_read",
    "rules_get": "data_read",
    "data_history": "data_read",
    "data_diff": "data_read",
    "documents_list": "data_read",
    "documents_get": "data_read",
    "documents_chunks": "data_read",
    "tables_create": "data_write",
    "tables_put": "data_write",
    "tables_ops": "data_write",
    "tables_paste": "data_write",
    "tables_delete": "data_write",
    "tables_rename": "data_write",
    "rules_create": "data_write",
    "rules_put": "data_write",
    "rules_ops": "data_write",
    "rules_delete": "data_write",
    "data_rollback": "data_write",
    "data_publish": "data_write",
    "documents_upload": "data_write",
    "documents_publish": "data_write",
    "documents_delete": "data_write",
    "copy_list": "copy_read", "copy_get": "copy_read", "copy_create": "copy_write", "copy_update": "copy_write", "copy_clone": "copy_write",
    "copy_archive": "copy_write", "copy_archive_for_workflow": "copy_write", "copy_promote": "copy_promote",
    "variant_preview": "data_write",
    "variant_test": "data_write",
}


def route_key(request: Request) -> str:
    name = getattr(request.scope.get("route"), "name", "") or ""
    key = ENDPOINT_ROUTES.get(name)
    if key is None:
        raise HTTPException(status_code=403, detail="Forbidden")
    if key == "run_get" and (request.query_params.get("detail") or "").lower() == "full":
        key = "run_get_full"
    return key


def route_actions() -> dict[str, list[str]]:
    """The effective route table: defaults overridden by ``AGENT_BUILDER_ROUTE_ACTIONS``. A malformed override is ignored (logged by
    ``settings``), unknown route keys and unknown action names in it are ignored, so a typo can never open a route."""
    import json

    from app.config import get_settings

    table = {k: list(v) for k, v in DEFAULT_ROUTE_ACTIONS.items()}
    raw = (getattr(get_settings(), "agent_builder_route_actions", "") or "").strip()
    if raw:
        try:
            over = json.loads(raw)
        except ValueError:
            over = None
        if isinstance(over, dict):
            for key, val in over.items():
                vals = [val] if isinstance(val, str) else val
                if key in table and isinstance(vals, list) and vals and all(isinstance(v, str) and (v in ACTIONS or v in (ANY, STAFF_ONLY)) for v in vals):
                    table[key] = list(vals)
    return table


def _tenant_matches(request: Request, tenant_id: str) -> bool:
    given = norm(request.headers.get("x-tenant-id") or "")
    return bool(given) and given == norm(tenant_id)


def authorize(request: Request, tenant_id: str) -> Actor:
    """Administrative routes (BYO models): staff for any tenant in the path, tenant_admin only for the tenant named in X-Tenant-Id."""
    role = (request.headers.get("x-actor-role") or "").strip().lower()
    actor = (request.headers.get("x-actor") or "").strip()[:120]
    if role not in ROLES or not actor:
        raise HTTPException(status_code=403, detail="Forbidden")
    if role == "tenant_admin" and not _tenant_matches(request, tenant_id):
        raise HTTPException(status_code=403, detail="Forbidden")
    canon(tenant_id)
    return Actor(id=actor, role=role)


def authorize_route(request: Request, tenant_id: str, route: str) -> Actor:
    """The single place that maps role + permissions to a route (contracts/agent-builder/agents-service-additions.md section 1-2).

    staff: every route, any tenant. tenant_admin: every route, only the tenant of X-Tenant-Id. tenant_user: the actions of
    X-Actor-Perms (required, known names only), only the tenant of X-Tenant-Id. workflow_engine: run create/get/list only, only
    the tenant of X-Tenant-Id. A missing action, an unknown role or a tenant mismatch is 403 (never 404). ``route`` must be a key of
    ``DEFAULT_ROUTE_ACTIONS``."""
    role = (request.headers.get("x-actor-role") or "").strip().lower()
    actor = (request.headers.get("x-actor") or "").strip()[:120]
    if role not in ALL_ROLES or not actor:
        raise HTTPException(status_code=403, detail="Forbidden")
    if role != "staff" and not _tenant_matches(request, tenant_id):
        raise HTTPException(status_code=403, detail="Forbidden")
    need = route_actions()[route]
    perms: frozenset[str] = frozenset(ACTIONS)
    if STAFF_ONLY in need and role != "staff":
        raise HTTPException(status_code=403, detail="Forbidden")
    if role == "workflow_engine":
        if route not in ENGINE_ROUTES:
            raise HTTPException(status_code=403, detail="Forbidden")
        perms = frozenset()
    elif role == "tenant_user":
        given = {p.strip().lower() for p in (request.headers.get("x-actor-perms") or "").split(",") if p.strip()}
        if not given or not given <= set(ACTIONS):
            raise HTTPException(status_code=403, detail="Forbidden")
        perms = frozenset(given)
        wanted = [a for a in need if a not in (ANY, STAFF_ONLY)]
        if (ANY in need and not perms) or any(a not in perms for a in wanted):
            raise HTTPException(status_code=403, detail="Forbidden")
    canon(tenant_id)
    tenant_admin = role == "tenant_user" and (request.headers.get("x-actor-tenant-admin") or "").strip().lower() == "true"
    return Actor(id=actor, role=role, perms=perms, expect_save_mode=expected_save_mode(request), tenant_admin=tenant_admin)


def expected_save_mode(request: Request) -> str | None:
    """``X-Expect-Save-Mode`` (gap G-14): ``draft`` or ``live``; anything else is ignored (as if absent)."""
    value = (request.headers.get("x-expect-save-mode") or "").strip().lower()
    return value if value in ("draft", "live") else None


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
