"""Staff console → AI gateway → Master models: the model catalog (add, edit, remove), provider keys stored encrypted, and a
connection test.

Same trust model as the other gateway admin routes (``gateway_tenants``): the .NET API authenticates the person and checks
platform staff, then calls with ``X-Gateway-Key``. Reads and writes the catalog tables the Test Console already uses
(``catalog_models``), so a change made here is the same change the console would make. A key is never returned: only
"has a key", the last four characters of a long key, and whether it is stored encrypted.
"""
from __future__ import annotations

import logging
import time
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.catalog.store import CatalogConflictError, CatalogStoreUnavailableError
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.gateway_models")

router = APIRouter(prefix="/internal/gateway/models", tags=["gateway-admin"], dependencies=[Depends(require_key)])

TEST_TIMEOUT_SECONDS = 20
TEST_PROMPT = [{"role": "user", "content": "Reply with the single word OK."}]


class ModelBody(BaseModel):
    slug: str
    label: str
    model: str
    api_base: str = ""
    api_key: str = ""
    api_version: Optional[str] = None
    api_style: Literal["chat", "responses"] = "chat"
    capabilities: list[str] = ["text"]
    enabled: bool = True


class ModelPatch(BaseModel):
    label: Optional[str] = None
    model: Optional[str] = None
    api_base: Optional[str] = None
    api_key: Optional[str] = None  # empty or missing keeps the stored key
    api_version: Optional[str] = None
    capabilities: Optional[list[str]] = None
    enabled: Optional[bool] = None


class OrderBody(BaseModel):
    ids: list[str]


class ProviderKey(BaseModel):
    api_key: str


def _store(request: Request) -> Any:
    store = getattr(request.app.state, "catalog_store", None)
    if store is None:
        raise HTTPException(status_code=503, detail="The model catalog is not available.")
    return store


def _http(exc: Exception) -> HTTPException:
    if isinstance(exc, CatalogStoreUnavailableError):
        return HTTPException(status_code=503, detail="Catalog store is currently unavailable.")
    if isinstance(exc, CatalogConflictError):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, KeyError):
        return HTTPException(status_code=404, detail="Model not found.")
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    raise exc


async def _refresh(request: Request) -> None:
    """Make the running gateway use the change now (the same refresh the Test Console does)."""
    from app.main import _refresh_catalog_runtime  # imported late: main imports this module

    await _refresh_catalog_runtime(request)


def _providers(models: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    for m in models:
        p = seen.setdefault(m["provider"], {"provider": m["provider"], "models": 0, "with_key": 0})
        p["models"] += 1
        p["with_key"] += 1 if m.get("has_api_key") else 0
    return sorted(seen.values(), key=lambda p: p["provider"])


@router.get("")
async def list_models(request: Request) -> dict:
    store = _store(request)
    try:
        models = await store.list_models_with_capabilities()
        return {"models": models, "providers": _providers(models), "keys": await store.key_status()}
    except Exception as exc:
        raise _http(exc)


@router.post("")
async def create_model(body: ModelBody, request: Request) -> dict:
    store = _store(request)
    from app.catalog import key_seal

    if body.api_key and not key_seal.can_seal():
        raise HTTPException(status_code=400, detail="No master key is configured (BYO_MODEL_MASTER_KEYS), so a key cannot be stored safely.")
    try:
        model = await store.create_model(
            slug=body.slug, label=body.label, model=body.model, api_base=body.api_base, api_key=body.api_key,
            api_version=body.api_version, api_style=body.api_style, enabled=body.enabled,
        )
        await store.set_capabilities(model["id"], body.capabilities)
        if not body.api_key and not body.api_base:
            # No key typed: use the one the provider already has, so adding a model needs nothing more.
            provider = store.provider_of(body.model)
            for sib in await store.list_models_with_capabilities():
                if sib["id"] != model["id"] and sib.get("provider") == provider and sib.get("has_api_key"):
                    conn = await store.get_model_connection(sib["id"])
                    if conn and conn.get("api_key"):
                        await store.update_model(model["id"], api_key=conn["api_key"])
                        break
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"model": next(m for m in await store.list_models_with_capabilities() if m["id"] == model["id"])}


@router.patch("/{model_id}")
async def update_model(model_id: str, body: ModelPatch, request: Request) -> dict:
    store = _store(request)
    from app.catalog import key_seal

    if body.api_key and not key_seal.can_seal():
        raise HTTPException(status_code=400, detail="No master key is configured (BYO_MODEL_MASTER_KEYS), so a key cannot be stored safely.")
    try:
        await store.update_model(
            model_id, label=body.label, model=body.model, api_base=body.api_base, api_key=body.api_key,
            api_version=body.api_version, enabled=body.enabled, clear_api_version=body.api_version == "",
        )
        if body.capabilities is not None:
            await store.set_capabilities(model_id, body.capabilities)
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"model": next((m for m in await store.list_models_with_capabilities() if m["id"] == str(model_id).lower()), None)}


@router.delete("/{model_id}")
async def delete_model(model_id: str, request: Request) -> dict:
    store = _store(request)
    try:
        await store.delete_model(model_id)
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"ok": True}


@router.put("/order")
async def set_order(body: OrderBody, request: Request) -> dict:
    """The fallback order: the models in the order given (the catalog order used when Burgr does not choose)."""
    store = _store(request)
    try:
        await store.reorder_models(body.ids)
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"ok": True}


@router.put("/providers/{provider}/key")
async def set_provider_key(provider: str, body: ProviderKey, request: Request) -> dict:
    """One key for every model of a provider. Stored encrypted; the answer only says how many models now have it."""
    store = _store(request)
    try:
        changed = await store.set_provider_key(provider, body.api_key)
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"provider": provider.strip().lower(), "models": changed}


@router.post("/keys/encrypt")
async def encrypt_keys(request: Request) -> dict:
    """Seals every key still stored in plain text. Safe to repeat."""
    store = _store(request)
    try:
        sealed = await store.encrypt_plain_keys()
        status = await store.key_status()
    except Exception as exc:
        raise _http(exc)
    await _refresh(request)
    return {"encrypted": sealed, "keys": status}


def classify_failure(exc: BaseException) -> tuple[str, str]:
    """(kind, message) for a failed test call. The message never includes the provider's own text: it can quote part of a key."""
    name = type(exc).__name__
    if "Authentication" in name or "PermissionDenied" in name:
        return "bad_key", "The provider rejected the key. Check or replace it."
    if "Timeout" in name:
        return "timeout", f"No answer within {TEST_TIMEOUT_SECONDS} seconds. Check the address."
    if "NotFound" in name:
        return "model_not_found", "The provider does not know this model name or deployment."
    if "RateLimit" in name:
        return "rate_limited", "The provider is limiting calls right now. The key itself looks accepted."
    if "Connection" in name or "APIConnection" in name:
        return "unreachable", "The address could not be reached."
    return "failed", "The test call failed."


@router.post("/{model_id}/test")
async def test_connection(model_id: str, request: Request) -> dict:
    """One tiny call (a few tokens) with the model's own key. Nothing from any customer is sent."""
    store = _store(request)
    try:
        conn = await store.get_model_connection(model_id)
    except Exception as exc:
        raise _http(exc)
    if conn is None:
        raise HTTPException(status_code=404, detail="Model not found.")
    if not conn["api_key"] and not conn["api_base"]:
        return {"ok": False, "kind": "no_key", "message": "This model has no key yet. Add one first.", "ms": 0}
    import litellm

    kwargs: dict[str, Any] = {"model": conn["model"], "messages": TEST_PROMPT, "max_tokens": 16, "timeout": TEST_TIMEOUT_SECONDS}
    if conn["api_key"]:
        kwargs["api_key"] = conn["api_key"]
    if conn["api_base"]:
        kwargs["api_base"] = conn["api_base"]
    if conn["api_version"]:
        kwargs["api_version"] = conn["api_version"]
    started = time.monotonic()
    try:
        await litellm.acompletion(**kwargs)
    except Exception as exc:  # noqa: BLE001 - classified below, never echoed
        kind, message = classify_failure(exc)
        logger.info("model_test_failed", extra={"kind": kind, "model": conn["model"]})
        return {"ok": False, "kind": kind, "message": message, "ms": int((time.monotonic() - started) * 1000)}
    return {"ok": True, "kind": "ok", "message": "The model answered.", "ms": int((time.monotonic() - started) * 1000)}


# ---- System defaults: the model and two fallbacks per inference point when a customer sets nothing ----

defaults_router = APIRouter(prefix="/internal/gateway/system-defaults", tags=["gateway-admin"], dependencies=[Depends(require_key)])


class DefaultBody(BaseModel):
    model_id: Optional[str] = None
    fallback_model_id: Optional[str] = None
    fallback2_model_id: Optional[str] = None


@defaults_router.get("")
async def list_defaults(request: Request) -> dict:
    """Every inference point with its system default (or none), what it uses today without one, and the models to choose from."""
    from app.config import get_settings
    from app.llm.gateway_tenants import system_default

    store = _store(request)
    settings = get_settings()
    try:
        agents = await store.list_agents()
        saved = {row["agent_slug"]: row for row in await store.list_system_defaults()}
        models = await store.list_models()
    except Exception as exc:
        raise _http(exc)
    points = []
    for agent in agents:
        slug = str(agent.get("slug"))
        row = saved.get(slug) or {}
        points.append({
            "slug": slug, "name": agent.get("name"), "description": agent.get("description"),
            "model_id": row.get("model_id"), "fallback_model_id": row.get("fallback_model_id"),
            "fallback2_model_id": row.get("fallback2_model_id"),
            "configured": bool(row.get("model_id")),
            "settings_default": system_default(slug, settings),
        })
    return {
        "points": points,
        "models": [{"id": m["id"], "label": m["label"], "model": m["model"], "enabled": m["enabled"], "has_api_key": m["has_api_key"]} for m in models],
    }


@defaults_router.put("/{agent_slug}")
async def set_default(agent_slug: str, body: DefaultBody, request: Request) -> dict:
    """Sets the default of one inference point. No model removes it (the settings default is used again)."""
    store = _store(request)
    try:
        await store.set_system_default(agent_slug, body.model_id, body.fallback_model_id, body.fallback2_model_id)
    except Exception as exc:
        raise _http(exc)
    return {"ok": True, "agent_slug": agent_slug}


# ---- Our own models: the models we host ourselves (private_models.json plus what staff add or switch off) ----

own_router = APIRouter(prefix="/internal/gateway/own-models", tags=["gateway-admin"], dependencies=[Depends(require_key)])

PREFIX = "private/"


class OwnBody(BaseModel):
    name: Optional[str] = None  # new models only: the entry name after "private/"
    model: Optional[str] = None
    api_base: Optional[str] = None
    api_key: Optional[str] = None  # empty or missing keeps the saved key
    enabled: Optional[bool] = None


def _own_view(key: str, entry: dict[str, Any], settings: Any) -> dict[str, Any]:
    from urllib.parse import urlparse

    from app.llm import private_models

    row = private_models.db_row(key) or {}
    host = urlparse(str(entry.get("api_base") or ""))
    has_key = bool(row.get("has_key")) or bool(str(getattr(settings, str(entry.get("api_key_setting") or ""), None) or "").strip())
    return {
        "id": key.removeprefix(PREFIX), "entry": key, "model": entry.get("model"),
        "address": f"{host.hostname}{':' + str(host.port) if host.port else ''}", "api_base": entry.get("api_base"),
        "enabled": bool(row.get("enabled", True)), "has_key": has_key, "custom": bool(row.get("custom")),
    }


def _all_own(settings: Any) -> dict[str, dict[str, Any]]:
    from app.llm import private_models

    out = {k: dict(v) for k, v in private_models.file_registry().items()}
    for key, row in private_models._db_rows.items():
        if row.get("custom") and row.get("model") and row.get("api_base"):
            out.setdefault(key, {"model": row["model"], "api_base": row["api_base"]})
    return out


async def _reload_own(store: Any) -> None:
    from app.llm import private_models

    private_models.set_db_rows(await store.list_own_model_rows())


@own_router.get("")
async def list_own(request: Request) -> dict:
    from app.config import get_settings

    settings = get_settings()
    return {"models": [_own_view(k, v, settings) for k, v in _all_own(settings).items()], "can_store_key": __import__("app.catalog.key_seal", fromlist=["can_seal"]).can_seal()}


@own_router.post("")
async def add_own(body: OwnBody, request: Request) -> dict:
    import re

    from app.catalog import key_seal
    from app.config import get_settings

    store = _store(request)
    name = (body.name or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,80}", name):
        raise HTTPException(status_code=400, detail="Use letters, digits, dots, hyphens or underscores for the entry name.")
    if not (body.model or "").strip() or not (body.api_base or "").strip().startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Enter the model and its address (starting with http:// or https://).")
    if body.api_key and not key_seal.can_seal():
        raise HTTPException(status_code=400, detail="No master key is configured (BYO_MODEL_MASTER_KEYS), so a key cannot be stored safely.")
    key = PREFIX + name
    if key in _all_own(get_settings()):
        raise HTTPException(status_code=409, detail="An own model with this name already exists.")
    try:
        await store.upsert_own_model(key, model=body.model.strip(), api_base=body.api_base.strip(), api_key=body.api_key or "", enabled=body.enabled if body.enabled is not None else True, custom=True)
        await _reload_own(store)
    except Exception as exc:
        raise _http(exc)
    settings = get_settings()
    return {"model": _own_view(key, _all_own(settings)[key], settings)}


@own_router.patch("/{entry_id}")
async def edit_own(entry_id: str, body: OwnBody, request: Request) -> dict:
    from app.catalog import key_seal
    from app.config import get_settings

    store = _store(request)
    settings = get_settings()
    key = PREFIX + entry_id
    entry = _all_own(settings).get(key)
    if entry is None:
        raise HTTPException(status_code=404, detail="Own model not found.")
    if body.api_key and not key_seal.can_seal():
        raise HTTPException(status_code=400, detail="No master key is configured (BYO_MODEL_MASTER_KEYS), so a key cannot be stored safely.")
    from app.llm import private_models

    custom = bool((private_models.db_row(key) or {}).get("custom"))
    if (body.model is not None or body.api_base is not None) and not custom:
        raise HTTPException(status_code=400, detail="The model and address of a built-in entry are fixed. Switch it off or change its key.")
    try:
        await store.upsert_own_model(key, model=body.model, api_base=body.api_base, api_key=body.api_key, enabled=body.enabled)
        await _reload_own(store)
    except Exception as exc:
        raise _http(exc)
    return {"model": _own_view(key, _all_own(settings)[key], settings)}


@own_router.delete("/{entry_id}")
async def remove_own(entry_id: str, request: Request) -> dict:
    from app.llm import private_models

    store = _store(request)
    key = PREFIX + entry_id
    if not (private_models.db_row(key) or {}).get("custom"):
        raise HTTPException(status_code=400, detail="A built-in entry cannot be removed. Switch it off instead.")
    try:
        await store.delete_own_model(key)
        await _reload_own(store)
    except Exception as exc:
        raise _http(exc)
    return {"ok": True}


@own_router.post("/{entry_id}/test")
async def test_own(entry_id: str, request: Request) -> dict:
    """One tiny call to the box. Nothing from any customer is sent."""
    from app.config import get_settings
    from app.llm import private_models

    settings = get_settings()
    key = PREFIX + entry_id
    entry = _all_own(settings).get(key)
    if entry is None:
        raise HTTPException(status_code=404, detail="Own model not found.")
    saved = (private_models.db_row(key) or {}).get("api_key") or ""
    secret = str(saved or getattr(settings, str(entry.get("api_key_setting") or ""), None) or "").strip()
    if not secret:
        return {"ok": False, "kind": "no_key", "message": "This model has no key yet. Add one first.", "ms": 0}
    import litellm

    started = time.monotonic()
    try:
        await litellm.acompletion(model="openai/" + str(entry["model"]), messages=TEST_PROMPT, max_tokens=16, timeout=TEST_TIMEOUT_SECONDS,
                                  api_base=entry["api_base"], api_key=secret, **({"extra_body": entry["extra_body"]} if isinstance(entry.get("extra_body"), dict) else {}))
    except Exception as exc:  # noqa: BLE001 - classified, never echoed
        kind, message = classify_failure(exc)
        return {"ok": False, "kind": kind, "message": message, "ms": int((time.monotonic() - started) * 1000)}
    return {"ok": True, "kind": "ok", "message": "The model answered.", "ms": int((time.monotonic() - started) * 1000)}
