"""Console routes for Agent Builder setup, per tenant (operator page: ``/console``, catalog tab).

Lives under ``/console`` so ``ConsoleAuthMiddleware`` (HTTP Basic, CONSOLE_USER / CONSOLE_PASSWORD) already protects it: no new auth, no
new permission model. The model assignment needs no route of its own: ``agent-builder`` is a seeded catalog agent, so the existing
``PUT /console/catalog/tenant-agent-models`` grid row works.

    POST /console/agent-builder/tenants/{tenant}/starter-agents/install   Document Preparation + FTL Qualify (idempotent; issues listed)
    POST /console/agent-builder/tenants/{tenant}/ftl-import               multipart: rulebook, overrides, price_book (+ embedder, publish)

Responses carry names, counts and clipped messages only, never file content, keys or connection strings.
"""
from __future__ import annotations

import logging
import tempfile
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile

from app.agent_builder.api_common import Actor, canon, tenant_pool

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/console/agent-builder", tags=["agent-builder-console"])

MAX_UPLOAD_BYTES = 25_000_000
EMBEDDERS = ("configured", "fake", "none")
# form field -> (resource name, the file name the import recipe expects)
FTL_FILES = {
    "rulebook": ("ftl-rulebook", "ftl-rulebook-v1.1.xlsx"),
    "overrides": ("ftl-overrides", "ftl-written-overrides.xlsx"),
    "price_book": ("ftl-price-book", "ftl-price-book-2026-09.xlsx"),
}
CONSOLE_ACTOR = Actor(id="console", role="staff")


async def _pool(request: Request, tenant_id: str) -> tuple[Any, str]:
    tid = canon(tenant_id)
    return await tenant_pool(request, tid), tid


@router.post("/tenants/{tenant_id}/starter-agents/install")
async def install_starter_agents(tenant_id: str, request: Request) -> dict[str, Any]:
    from app.agent_builder.catalog_api import install_starters

    from app.agent_builder.store import AgentBuilderRepository

    pool, tid = await _pool(request, tenant_id)
    out = await install_starters(AgentBuilderRepository(pool, tid), CONSOLE_ACTOR)
    logger.info("console_starter_agents_installed", extra={"tenant_id": tid, "installed": [i["slug"] for i in out["installed"]],
                                                          "skipped": [i["slug"] for i in out["skipped"]]})
    return out


@router.post("/tenants/{tenant_id}/ftl-import")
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
    given = {"rulebook": rulebook, "overrides": overrides, "price_book": price_book}
    chosen = {k: v for k, v in given.items() if v is not None and v.filename}
    if not chosen:
        raise HTTPException(status_code=422, detail="upload at least one file")
    pool, tid = await _pool(request, tenant_id)  # canon + schema gate before any file is read
    with tempfile.TemporaryDirectory(prefix="ab-import-") as tmp:
        folder = Path(tmp)
        for field, upload in chosen.items():
            data = await upload.read(MAX_UPLOAD_BYTES + 1)
            if len(data) > MAX_UPLOAD_BYTES:
                raise HTTPException(status_code=413, detail=f"{field} is larger than {MAX_UPLOAD_BYTES // 1_000_000} MB")
            (folder / FTL_FILES[field][1]).write_bytes(data)
        only = None if len(chosen) == len(FTL_FILES) else {FTL_FILES[f][0] for f in chosen}
        try:
            out = await import_ftl_qualify(pool, tid, folder, embedder_kind=embedder, publish=publish, created_by="console", only=only)
        except ValueError as exc:  # unknown embedder / unreadable definition
            raise HTTPException(status_code=422, detail=str(exc)[:300]) from None
    if only is not None and publish:
        out["issues"].append("not published: only some files were uploaded; upload all three to publish")
    logger.info("console_ftl_import", extra={"tenant_id": tid, "files": sorted(chosen), "published": out.get("published"),
                                            "ok": {k: v.get("ok") for k, v in out["resources"].items()}})
    out["resources"] = {k: {kk: vv for kk, vv in v.items() if kk in ("ok", "revision", "rows_kept", "warnings", "error")} for k, v in out["resources"].items()}
    for v in out["resources"].values():
        if isinstance(v.get("error"), str):
            v["error"] = v["error"][:300]
    return out
