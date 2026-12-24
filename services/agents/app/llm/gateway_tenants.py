"""Staff controls per customer: its inference points, the model and fallback route each one uses, a Burgr dry run, and the
per-customer gateway policy (smart retry, governance screen, what Burgr may read, our own models).

Reads and writes the catalog tables the Test Console already uses (catalog_tenant_models, catalog_tenant_agent_models), so a
change made here is the same change the console would make. Internal routes: the API calls them after its own staff check.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.config import get_settings
from app.llm import gateway_admin, tenant_policy
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.gateway_tenants")

POLICY_REDIS_KEY = "gateway:tenant-policy"
router = APIRouter(prefix="/internal/gateway/tenants", tags=["gateway-admin"], dependencies=[Depends(require_key)])

# Fixed, generic sample requests: no customer data ever goes into a dry run.
_INVOICE = ("You extract structured fields from invoices. Reply with JSON only.",
            "Invoice INV-2041 dated 3 May 2026 from Example Supplies Ltd. Subtotal 1,100.00 CAD, tax 150.00 CAD, total 1,250.00 CAD, due in 30 days.")
_SUMMARY = ("You summarise business documents in three short bullet points.",
            "The supplier agreement renews each year on 1 January. Either side may end it with 60 days notice. Prices are fixed for the first 12 months and then follow the annual index.")
_CHAT = ("You are a helpful assistant for a workflow and document platform.",
         "How do I start a new approval request and see who has to approve it?")
_REPORT = ("You turn a question about business data into a precise, read-only report definition.",
           "Show total invoice value by supplier for the last quarter, highest first.")
SAMPLES: dict[str, tuple[str, str]] = {
    "ap": _INVOICE, "ramco_ocr": _INVOICE, "classification": _INVOICE, "ocr": _INVOICE, "document_intelligent": _INVOICE,
    "summary": _SUMMARY, "insight": _SUMMARY, "forecast": _SUMMARY,
    "chat": _CHAT, "chatbot": _CHAT, "search": _CHAT, "global_search": _CHAT, "mail": _CHAT, "prompt": _CHAT,
    "report": _REPORT, "dashboard": _REPORT,
}


def sample_for(agent_slug: str) -> list[dict[str, str]]:
    system, user = SAMPLES.get(agent_slug, _CHAT)
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def system_default(agent_slug: str, settings: Any) -> str:
    """The model an inference point uses when the catalog has nothing for the tenant (config defaults)."""
    by_agent = {"classification": settings.classification_model, "ramco_ocr": settings.ramco_ocr_model, "ocr": settings.ocr_agent_model}
    return str(by_agent.get(agent_slug) or settings.llm_model)


def _store(request: Request) -> Any:
    store = getattr(request.app.state, "catalog_store", None)
    if store is None:
        raise HTTPException(status_code=503, detail="The model catalog is not available.")
    return store


def _ref(slug: Optional[str], label: Optional[str]) -> Optional[dict[str, Optional[str]]]:
    return {"slug": slug, "label": label or slug} if slug else None


def _recent(tenant_id: str, agent_slug: str) -> Optional[dict[str, Any]]:
    for record in reversed(gateway_admin._decisions):
        if (record.get("tenant_id") or "").lower() == tenant_id.lower() and (record.get("intent") or "") == agent_slug:
            return {k: record.get(k) for k in ("ts", "ok", "model_used", "models_tried", "fell_back", "retries", "burgr_status", "total_ms")}
    return None


def _policy_view(tenant_id: str) -> list[dict[str, Any]]:
    from app.llm import burgr_route

    settings = get_settings()
    globals_ = {
        "llm_answer_check_mode": settings.llm_answer_check_mode,
        "prompt_check": burgr_route.prompt_check_enabled(),
        "burgr_content_mode": settings.burgr_content_mode,
        "burgr_private_models": settings.burgr_private_models,
        "burgr_pin_enabled": settings.burgr_pin_enabled,
    }
    mine = tenant_policy.get(tenant_id)
    forced = {t.strip().lower() for t in (settings.burgr_no_content_tenants or "").split(",") if t.strip()}
    forced_only = {t.strip().lower() for t in (settings.burgr_private_only_tenants or "").split(",") if t.strip()}
    out = []
    for name, spec in tenant_policy.EDITABLE.items():
        note = None
        if name == "burgr_content_mode" and tenant_id.lower() in forced:
            note = "Burgr never reads this customer's requests (BURGR_NO_CONTENT_TENANTS). That list wins over this setting."
        if name == "burgr_private_models" and tenant_id.lower() in forced_only:
            note = "This customer is kept on our own models (BURGR_PRIVATE_ONLY_TENANTS). That list wins over this setting."
        out.append({"name": name, **spec, "tenant_value": mine.get(name), "global_value": globals_[name], "note": note})
    return out


@router.get("")
async def list_tenants(request: Request) -> dict[str, Any]:
    store = _store(request)
    try:
        directory = await store.list_tenant_directory()
    except Exception as exc:
        logger.warning("gateway_tenants_directory_failed", extra={"error_type": type(exc).__name__})
        raise HTTPException(status_code=502, detail="Could not read the tenant list.") from exc
    policies = tenant_policy.all_policies()
    tenants = []
    for item in directory:
        tenant_id = str(item.get("id") or "").strip()
        if tenant_id:
            tenants.append({"id": tenant_id, "name": str(item.get("name") or tenant_id), "has_policy": tenant_id.lower() in policies})
    tenants.sort(key=lambda t: t["name"].lower())
    return {"tenants": tenants}


@router.get("/{tenant_id}")
async def tenant_detail(tenant_id: str, request: Request) -> dict[str, Any]:
    from app.llm import burgr_route, private_models

    store = _store(request)
    settings = get_settings()
    try:
        agents = await store.list_agents()
        models = await store.list_models()
        tenant_default = await store.get_tenant_models(tenant_id)
        per_agent = {row["agent_slug"]: row for row in await store.list_tenant_agent_models(tenant_id)}
        system_rows = {row["agent_slug"]: row for row in await store.list_system_defaults()}
    except Exception as exc:
        logger.warning("gateway_tenant_detail_failed", extra={"error_type": type(exc).__name__})
        raise HTTPException(status_code=502, detail="Could not read this tenant's models.") from exc

    points = []
    for agent in agents:
        slug = agent.get("slug")
        row = per_agent.get(slug)
        if row and row.get("model_slug"):
            source = "agent"
            model = _ref(row.get("model_slug"), row.get("model_label"))
            fallbacks = [_ref(row.get("fallback_slug") or (tenant_default or {}).get("fallback_slug"),
                              row.get("fallback_label") or (tenant_default or {}).get("fallback_label")),
                         _ref(row.get("fallback2_slug") or (tenant_default or {}).get("fallback2_slug"),
                              row.get("fallback2_label") or (tenant_default or {}).get("fallback2_label"))]
        elif tenant_default:
            source = "tenant"
            model = _ref(tenant_default.get("default_slug"), tenant_default.get("default_label"))
            fallbacks = [_ref(tenant_default.get("fallback_slug"), tenant_default.get("fallback_label")),
                         _ref(tenant_default.get("fallback2_slug"), tenant_default.get("fallback2_label"))]
        elif system_rows.get(slug) and system_rows[slug].get("model_slug"):
            source = "system"
            sys_row = system_rows[slug]
            by_slug = {m.get("slug"): m for m in models}
            model = _ref(sys_row["model_slug"], (by_slug.get(sys_row["model_slug"]) or {}).get("label"))
            fallbacks = [_ref(sys_row.get(k), (by_slug.get(sys_row.get(k)) or {}).get("label")) for k in ("fallback_slug", "fallback2_slug")]
        else:
            source = "system"
            model = {"slug": None, "label": system_default(str(slug), settings)}
            fallbacks = []
        points.append({
            "slug": slug, "name": agent.get("name"), "description": agent.get("description"),
            "source": source, "model": model, "fallbacks": [f for f in fallbacks if f],
            "own_row": bool(row and row.get("model_slug")),
            "recent": _recent(tenant_id, str(slug)),
        })

    directory = []
    try:
        directory = await store.list_tenant_directory()
    except Exception:
        pass
    name = next((str(d.get("name")) for d in directory if str(d.get("id") or "").lower() == tenant_id.lower()), tenant_id)
    ctx_private = private_models.mode(settings, tenant_id)
    return {
        "tenant": {"id": tenant_id, "name": name},
        "tenant_default": ({
            "model": _ref(tenant_default.get("default_slug"), tenant_default.get("default_label")),
            "fallbacks": [f for f in (_ref(tenant_default.get("fallback_slug"), tenant_default.get("fallback_label")),
                                      _ref(tenant_default.get("fallback2_slug"), tenant_default.get("fallback2_label"))) if f],
        } if tenant_default else None),
        "inference_points": points,
        "models": [{"id": m["id"], "slug": m["slug"], "label": m["label"], "model": m["model"], "region": m.get("region")}
                   for m in models if m.get("enabled") and m.get("has_api_key")],
        "policy": _policy_view(tenant_id),
        "effective": {
            "goal": burgr_route.goal_label(burgr_route.get_goal()),
            "burgr_configured": burgr_route.enabled(),
            "own_models": ctx_private,
        },
    }


class SampleRequest(BaseModel):
    agent_slug: str


@router.post("/{tenant_id}/sample")
async def run_sample(tenant_id: str, payload: SampleRequest, request: Request) -> dict[str, Any]:
    """Ask Burgr what it would choose for a built-in sample of this inference point. No model is called."""
    from app.llm import burgr_route

    slug = payload.agent_slug.strip()
    store = _store(request)
    if await store.get_agent_by_slug(slug) is None:
        raise HTTPException(status_code=404, detail="Unknown inference point.")
    result = await burgr_route.preview_route(sample_for(slug), tenant_id=tenant_id)
    result["agent_slug"] = slug
    result["sample"] = sample_for(slug)[1]["content"]
    return result


class AgentModelUpdate(BaseModel):
    model_id: Optional[str] = None
    fallback_model_id: Optional[str] = None
    fallback2_model_id: Optional[str] = None


@router.put("/{tenant_id}/agents/{agent_slug}")
async def set_agent_model(tenant_id: str, agent_slug: str, payload: AgentModelUpdate, request: Request) -> dict[str, Any]:
    """Set the model and fallbacks for one inference point. An empty model removes the override (the tenant default applies)."""
    store = _store(request)
    try:
        await store.upsert_tenant_agent_model(
            tenant_id=tenant_id, agent_slug=agent_slug, model_id=payload.model_id or None,
            fallback_model_id=payload.fallback_model_id or None, fallback2_model_id=payload.fallback2_model_id or None,
        )
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info("gateway_tenant_model_changed", extra={"tenant_id": tenant_id, "agent_slug": agent_slug, "removed": not payload.model_id})
    return await tenant_detail(tenant_id, request)


class TenantDefaultUpdate(BaseModel):
    model_id: str
    fallback_model_id: Optional[str] = None
    fallback2_model_id: Optional[str] = None


@router.put("/{tenant_id}/default")
async def set_tenant_default(tenant_id: str, payload: TenantDefaultUpdate, request: Request) -> dict[str, Any]:
    store = _store(request)
    try:
        await store.upsert_tenant_models(
            tenant_id=tenant_id, default_model_id=payload.model_id,
            fallback_model_id=payload.fallback_model_id or None, fallback2_model_id=payload.fallback2_model_id or None,
        )
    except (ValueError, KeyError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info("gateway_tenant_default_changed", extra={"tenant_id": tenant_id})
    return await tenant_detail(tenant_id, request)


class PolicyUpdate(BaseModel):
    policy: dict[str, Any] = {}


@router.put("/{tenant_id}/policy")
async def set_policy(tenant_id: str, payload: PolicyUpdate, request: Request) -> dict[str, Any]:
    """Change this customer's gateway policy. A null value removes the customer's own setting (the global one applies)."""
    try:
        values = tenant_policy.validate(payload.policy)
        tenant_policy.update(tenant_id, values)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    redis_client = getattr(request.app.state, "redis_client", None)
    if redis_client is not None:
        try:
            await redis_client.set(POLICY_REDIS_KEY, json.dumps(tenant_policy.all_policies()))
        except Exception as exc:
            logger.warning("gateway_tenant_policy_save_failed", extra={"error_type": type(exc).__name__})
            raise HTTPException(status_code=502, detail="Applied for now, but could not be saved; it will be lost on restart.") from exc
    logger.info("gateway_tenant_policy_changed", extra={"tenant_id": tenant_id, "names": sorted(values.keys())})
    return await tenant_detail(tenant_id, request)


async def load_saved_policy(redis_client: Any) -> None:
    try:
        raw = await redis_client.get(POLICY_REDIS_KEY)
        if raw:
            tenant_policy.set_all(json.loads(raw))
    except Exception as exc:
        logger.warning("gateway_tenant_policy_load_failed", extra={"error_type": type(exc).__name__})
