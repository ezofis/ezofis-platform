"""Staff setup of Agent Builder for ONE customer, called by the API after its own platform-staff check (web: Staff console >
Tenants and models). Same family and protection as the other staff tenant routes: ``/internal/gateway/tenants/...`` behind the shared
gateway key (``require_key``); the browser never reaches them.

    POST /internal/gateway/tenants/{tenant}/agent-builder/starter-agents/install   Document Preparation (idempotent; issues listed)
    POST /internal/gateway/tenants/{tenant}/agent-builder/ftl-import               multipart: rulebook, overrides, price_book (+ embedder, publish)
    POST /internal/gateway/tenants/{tenant}/agent-builder/bundles/{bundle}/install  json {apply, overwrite_tenant_edits}: dry run, then apply
    POST /internal/gateway/tenants/{tenant}/agent-builder/releases/install          release an agent of the EZOFIS tenant into this client
    GET  /internal/gateway/tenants/{tenant}/agent-builder/releases                  the released agents of this client (releases-api.md)
    GET  /internal/gateway/tenants/{tenant}/agent-builder/releases/current          what this (source) tenant has released, at which version
    PUT  /internal/gateway/tenants/{tenant}/agent-builder/releases/current          record a release or roll-back before installing it

The customer's model for ALL these agents is the inference point ``agent-builder`` (a seeded catalog agent) of the existing
``PUT /internal/gateway/tenants/{tenant}/agents/{slug}`` route. One agent's own model: ``agent_model_api.py``.

Responses carry names, counts and clipped messages only, never file content, keys or connection strings.
"""
from __future__ import annotations

import logging
import tempfile
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from pydantic import BaseModel

from app.agent_builder.api_common import Actor, canon, tenant_pool
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/gateway/tenants", tags=["gateway-admin"], dependencies=[Depends(require_key)])

MAX_UPLOAD_BYTES = 25_000_000
EMBEDDERS = ("configured", "fake", "none")
# form field -> (resource name, the file name the import recipe expects)
FTL_FILES = {
    "rulebook": ("ftl-rulebook", "ftl-rulebook-v1.1.xlsx"),
    "overrides": ("ftl-overrides", "ftl-written-overrides.xlsx"),
    "price_book": ("ftl-price-book", "ftl-price-book-2026-09.xlsx"),
}
STAFF_ACTOR = Actor(id="staff-console", role="staff")
# What the Staff console button installs. Agents made for one customer are built and published in Agent Builder, not pushed from here.
STAFF_INSTALL_SLUGS = ("document-preparation",)


async def _pool(request: Request, tenant_id: str) -> tuple[Any, str]:
    tid = canon(tenant_id)
    return await tenant_pool(request, tid), tid


@router.post("/{tenant_id}/agent-builder/starter-agents/install")
async def install_starter_agents(tenant_id: str, request: Request) -> dict[str, Any]:
    from app.agent_builder.catalog_api import install_starters
    from app.agent_builder.store import AgentBuilderRepository

    pool, tid = await _pool(request, tenant_id)
    out = await install_starters(AgentBuilderRepository(pool, tid), STAFF_ACTOR, STAFF_INSTALL_SLUGS)
    logger.info("staff_starter_agents_installed", extra={"tenant_id": tid, "installed": [i["slug"] for i in out["installed"]],
                                                        "skipped": [i["slug"] for i in out["skipped"]]})
    return out


class BundleInstallBody(BaseModel):
    apply: bool = False  # false = dry run: read-only, says what would be created / updated / kept
    overwrite_tenant_edits: bool = False


@router.post("/{tenant_id}/agent-builder/bundles/{bundle}/install")
async def install_agent_bundle(tenant_id: str, bundle: str, body: BundleInstallBody, request: Request) -> dict[str, Any]:
    from app.agent_builder.builtin.bundles import BUNDLES, install_bundle

    spec = BUNDLES.get(bundle)
    if spec is None:
        raise HTTPException(status_code=404, detail="Unknown bundle.")
    pool, tid = await _pool(request, tenant_id)
    out = await install_bundle(pool, tid, spec, apply=body.apply, overwrite_tenant_edits=body.overwrite_tenant_edits, created_by="staff-console")
    logger.info("staff_bundle_install", extra={"tenant_id": tid, "bundle": bundle, "apply": body.apply, "overwrite": body.overwrite_tenant_edits,
                                              "summary": out.get("summary"), "issues": len(out.get("issues", []))})
    return out


class ReleaseInstallBody(BaseModel):
    source_tenant_id: str  # EZOFIS's own tenant, where the agent is built and tested (the API sends its configured release source)
    source_slug: str
    target_slug: str  # one fixed slug per released agent in every client (``ap-invoice``)
    name: Optional[str] = None  # the name clients see ("AP Invoice"); default = the source agent's name
    description: Optional[str] = None  # the description clients read; default = the source agent's own description
    version: Optional[int] = None  # None = the source's published version; a number = that version (a roll-back)
    apply: bool = False  # false = dry run: read-only, says what would happen
    overwrite_tenant_edits: bool = False
    released_by: str = "staff-console"


@router.post("/{tenant_id}/agent-builder/releases/install")
async def install_agent_release(tenant_id: str, body: ReleaseInstallBody, request: Request) -> Any:
    """Release one agent of the source tenant into this (client) tenant (``releases.install_release``). The definition is read here, straight
    from the source tenant's database: it never travels through the API or the browser."""
    from fastapi.responses import JSONResponse

    from app.agent_builder.definition.schema import SLUG_RE
    from app.agent_builder.releases import ReleaseError, install_release
    from app.agent_builder.store import AgentBuilderRepository

    if not SLUG_RE.match(body.target_slug or "") or not SLUG_RE.match(body.source_slug or ""):
        raise HTTPException(status_code=422, detail="source_slug and target_slug must be agent slugs.")
    if body.name is not None and not (1 <= len(body.name.strip()) <= 80):
        raise HTTPException(status_code=422, detail="name must be 1 to 80 characters.")
    if body.description is not None and len(body.description.strip()) > 1000:
        raise HTTPException(status_code=422, detail="description must be at most 1000 characters.")
    src_pool, src_tid = await _pool(request, body.source_tenant_id)
    pool, tid = await _pool(request, tenant_id)
    try:
        out = await install_release(
            AgentBuilderRepository(src_pool, src_tid), AgentBuilderRepository(pool, tid), source_slug=body.source_slug,
            target_slug=body.target_slug, name=(body.name or "").strip() or None, version=body.version, apply=body.apply,
            overwrite_tenant_edits=body.overwrite_tenant_edits, released_by=(body.released_by or "staff-console")[:120],
            description=(body.description or "").strip() or None)
    except ReleaseError as exc:
        return JSONResponse({"error": exc.code, "detail": str(exc)}, status_code=exc.status)
    logger.info("staff_agent_release", extra={"tenant_id": tid, "source_tenant_id": src_tid, "agent": body.target_slug, "apply": body.apply,
                                             "state": out.get("state"), "action": out.get("action"), "issues": len(out.get("issues", []))})
    return out


@router.get("/{tenant_id}/agent-builder/agents")
async def list_tenant_agents(tenant_id: str, request: Request) -> dict[str, Any]:
    """This customer's agents with their state (names, slugs and versions only), for the staff Agents tab."""
    from app.agent_builder.store import AgentBuilderRepository

    pool, tid = await _pool(request, tenant_id)
    rows = await AgentBuilderRepository(pool, tid).list_agents()
    return {"agents": [{"slug": a["slug"], "name": a["name"], "status": ("published" if a.get("current_version_id") and a["status"] != "archived" else a["status"]),
                        "updated_at": a["updated_at"].isoformat() if a.get("updated_at") else None} for a in rows]}


@router.get("/{tenant_id}/agent-builder/byo-models")
async def list_tenant_byo_models(tenant_id: str, request: Request) -> dict[str, Any]:
    """The models this customer added themselves in Agent Builder, for staff to verify. Read only: the public columns, never a key."""
    from app.agent_builder.byo.repo import ByoModelRepository

    pool, tid = await _pool(request, tenant_id)
    # No secret box: listing never decrypts.
    models = await ByoModelRepository(pool, tid, None).list()
    keep = ("id", "label", "provider", "endpoint", "deployment", "has_key", "key_hint", "is_default", "enabled", "last_test_ok", "last_test_at")
    return {"models": [{k: m.get(k) for k in keep} for m in models]}


@router.get("/{tenant_id}/agent-builder/releases")
async def list_agent_releases(tenant_id: str, request: Request) -> dict[str, Any]:
    """The released agents of this tenant and the release each came from (for the staff status list)."""
    from app.agent_builder.releases import list_released
    from app.agent_builder.store import AgentBuilderRepository

    pool, tid = await _pool(request, tenant_id)
    return {"agents": await list_released(AgentBuilderRepository(pool, tid))}


class CurrentReleaseBody(BaseModel):
    source_slug: str
    target_slug: str
    name: Optional[str] = None
    description: Optional[str] = None
    version: Optional[int] = None  # None = the source's published version (stored as its number)
    released_by: str = "staff-console"


@router.get("/{tenant_id}/agent-builder/releases/current")
async def get_current_releases(tenant_id: str, request: Request) -> dict[str, Any]:
    """The agents this (source) tenant has released to clients, and the version of each: what a new client gets at signup."""
    from app.agent_builder.releases import current_releases
    from app.agent_builder.store import AgentBuilderRepository

    pool, tid = await _pool(request, tenant_id)
    return {"releases": await current_releases(AgentBuilderRepository(pool, tid))}


@router.put("/{tenant_id}/agent-builder/releases/current")
async def put_current_release(tenant_id: str, body: CurrentReleaseBody, request: Request) -> Any:
    """Record a release (or a roll-back) in the source tenant before it is installed in the clients."""
    from fastapi.responses import JSONResponse

    from app.agent_builder.definition.schema import SLUG_RE
    from app.agent_builder.releases import ReleaseError, set_current_release
    from app.agent_builder.store import AgentBuilderRepository

    if not SLUG_RE.match(body.target_slug or "") or not SLUG_RE.match(body.source_slug or ""):
        raise HTTPException(status_code=422, detail="source_slug and target_slug must be agent slugs.")
    if body.name is not None and not (1 <= len(body.name.strip()) <= 80):
        raise HTTPException(status_code=422, detail="name must be 1 to 80 characters.")
    if body.description is not None and len(body.description.strip()) > 1000:
        raise HTTPException(status_code=422, detail="description must be at most 1000 characters.")
    pool, tid = await _pool(request, tenant_id)
    try:
        entry = await set_current_release(AgentBuilderRepository(pool, tid), source_slug=body.source_slug, target_slug=body.target_slug,
                                          name=(body.name or "").strip() or None, version=body.version,
                                          released_by=(body.released_by or "staff-console")[:120],
                                          description=(body.description or "").strip() or None)
    except ReleaseError as exc:
        return JSONResponse({"error": exc.code, "detail": str(exc)}, status_code=exc.status)
    logger.info("staff_agent_release_current", extra={"tenant_id": tid, "agent": body.target_slug, "version": entry["version"]})
    return entry


@router.post("/{tenant_id}/agent-builder/ftl-import")
async def import_ftl(
    tenant_id: str,
    request: Request,
    rulebook: Optional[UploadFile] = File(None),
    overrides: Optional[UploadFile] = File(None),
    price_book: Optional[UploadFile] = File(None),
    embedder: str = Form("configured"),
    publish: bool = Form(True),
) -> dict[str, Any]:
    from app.agent_builder.builtin.ftl_import import import_ftl_qualify

    if embedder not in EMBEDDERS:
        raise HTTPException(status_code=422, detail=f"embedder must be one of {', '.join(EMBEDDERS)}")
    chosen = {k: v for k, v in {"rulebook": rulebook, "overrides": overrides, "price_book": price_book}.items() if v is not None and v.filename}
    if not chosen:
        raise HTTPException(status_code=422, detail="upload at least one file")
    pool, tid = await _pool(request, tenant_id)  # canon + schema gate before any file is read
    with tempfile.TemporaryDirectory(prefix="ab-import-") as tmp:
        folder = Path(tmp)
        for field, upload in chosen.items():
            data = await upload.read(MAX_UPLOAD_BYTES + 1)
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail=f"{field} is larger than {MAX_UPLOAD_BYTES // 1_000_000} MB")
            (folder / FTL_FILES[field][1]).write_bytes(data)  # fixed names: nothing from the client reaches a path
        only = None if len(chosen) == len(FTL_FILES) else {FTL_FILES[f][0] for f in chosen}
        try:
            out = await import_ftl_qualify(pool, tid, folder, embedder_kind=embedder, publish=publish, created_by="staff-console", only=only)
        except ValueError as exc:  # unknown embedder / unreadable definition
            raise HTTPException(status_code=422, detail=str(exc)[:300]) from None
    if only is not None and publish:
        out["issues"].append("not published: only some files were uploaded; upload all three to publish")
    logger.info("staff_ftl_import", extra={"tenant_id": tid, "files": sorted(chosen), "published": out.get("published"),
                                          "ok": {k: v.get("ok") for k, v in out["resources"].items()}})
    out["resources"] = {k: {kk: vv for kk, vv in v.items() if kk in ("ok", "revision", "rows_kept", "warnings", "error")} for k, v in out["resources"].items()}
    for v in out["resources"].values():
        if isinstance(v.get("error"), str):
            v["error"] = v["error"][:300]
    return out
