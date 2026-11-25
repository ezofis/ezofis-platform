"""Tenant-facing agent templates (Agents module, slice A0; contract: contracts/agent-builder/lifecycle-api.md).

    GET  /internal/agent-builder/tenants/{tenant}/templates                   the gallery                          template_read   (view)
    GET  /internal/agent-builder/tenants/{tenant}/templates/{id}              one template, with its sample text    template_read   (view)
    POST /internal/agent-builder/tenants/{tenant}/templates/{id}/install      a DRAFT copy owned by the tenant      template_install (create)

Templates are EZOFIS-written, generic sample content (``builtin/templates/<id>.yaml``): no customer rows, rule books or price lists ship. Installing
makes an ordinary agent the tenant owns and edits; a later change to a template is never pushed into it. Install never overwrites: a taken name is a
409 with a free ``suggested_slug``. This is separate from the staff-only starter and bundle install, which writes one customer's data.
"""
from __future__ import annotations

import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor
from app.agent_builder.builtin import BUILTIN_DIR
from app.agent_builder.lifecycle_api import (NAME_MAX, agent_view, audit, clean_text, create_with_draft, definition_counts, free_slug, invalid, refuse,
                                              slugify, version_view)
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-templates"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({"templates_list": "template_read", "template_get": "template_read", "template_install": "template_install"})
DEFAULT_ROUTE_ACTIONS.setdefault("template_read", ["view"])
DEFAULT_ROUTE_ACTIONS.setdefault("template_install", ["create"])

TEMPLATES_DIR = BUILTIN_DIR / "templates"

# What the gallery shows, in plain words. The definition itself is the YAML file of the same id.
TEMPLATES: dict[str, dict[str, Any]] = {
    "message-triage": {
        "title": "Message triage", "category": "Messages", "accepts": ["text"], "gives_back": ["The decision", "A short reason"],
        "summary": "Sorts incoming messages into reply, forward or needs a person.",
        "what_it_does": "Reads a message and decides what should happen to it. When it is not sure, it asks a person.",
    },
    "document-summary": {
        "title": "Document summary", "category": "Documents", "accepts": ["documents", "text"], "gives_back": ["A summary", "Whether a person should read it"],
        "summary": "Summarises a document in a few sentences.",
        "what_it_does": "Reads the document or message and writes a short summary. When the text is empty or unreadable, it says so.",
    },
}


class InstallBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    slug: Optional[str] = None


def load_template(template_id: str) -> dict[str, Any]:
    """The template's definition as a plain dict. 404 for an id that is not in the gallery."""
    from app.agent_builder.definition.loader import parse_document

    if template_id not in TEMPLATES:
        raise HTTPException(status_code=404, detail={"error": "template_not_found"})
    return parse_document((TEMPLATES_DIR / f"{template_id}.yaml").read_text(encoding="utf-8"), "yaml")


def gallery_row(template_id: str) -> dict[str, Any]:
    t = TEMPLATES[template_id]
    return {"id": template_id, "title": t["title"], "summary": t["summary"], "category": t["category"], "accepts": list(t["accepts"]), "gives_back": list(t["gives_back"])}


@router.get("/tenants/{tenant_id}/templates")
async def templates_list(tenant_id: str, actor: Actor = Depends(get_actor)) -> dict[str, Any]:
    return {"templates": [gallery_row(i) for i in TEMPLATES]}


@router.get("/tenants/{tenant_id}/templates/{template_id}")
async def template_get(tenant_id: str, template_id: str, actor: Actor = Depends(get_actor)) -> dict[str, Any]:
    from app.agent_builder.definition import load_definition

    raw = load_template(template_id)
    d = load_definition(raw)
    return {**gallery_row(template_id), "what_it_does": TEMPLATES[template_id]["what_it_does"], "sample_content": True, "instructions": d.instructions.strip(),
            "counts": definition_counts(d), "suggested_slug": d.agent}


@router.post("/tenants/{tenant_id}/templates/{template_id}/install", status_code=201)
async def template_install(tenant_id: str, template_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.definition import load_definition
    from app.agent_builder.store.draft_repo import etag_of

    raw = load_template(template_id)
    body = await _body(request, InstallBody)
    name = clean_text(body.name, "name", limit=NAME_MAX, required=False) or TEMPLATES[template_id]["title"]
    wanted = slugify(body.slug) if body.slug else (slugify(name) if body.name else raw["agent"])
    if body.slug is not None and not body.slug.strip():
        raise invalid("slug", "Give a short name made of letters and numbers.")
    if await repo.find_agent_by_slug(wanted) is not None:
        raise refuse(409, "slug_exists", detail="An agent with this name already exists.", suggested_slug=await free_slug(repo, wanted))
    definition = load_definition({**raw, "agent": wanted, "name": name})
    agent, version = await create_with_draft(repo, actor, definition, name=name, purpose=definition.description, note=f"Installed from the {TEMPLATES[template_id]['title']} template")
    await audit(repo, actor, "install_template", agent=agent, slug=wanted, after={"name": name, "template": template_id, "version": version["number"]})
    return {"agent": await agent_view(repo, agent), "version": version_view(version), "etag": etag_of(version), "template": {"id": template_id}}
