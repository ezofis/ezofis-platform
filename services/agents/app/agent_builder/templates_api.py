"""Tenant-facing agent templates (Agents module, slice A0; contract: contracts/agent-builder/lifecycle-api.md).

    GET  /internal/agent-builder/tenants/{tenant}/templates                   the gallery                          template_read   (view)
    GET  /internal/agent-builder/tenants/{tenant}/templates/{id}              one template, with its sample text    template_read   (view)
    POST /internal/agent-builder/tenants/{tenant}/templates/{id}/install      a DRAFT copy owned by the tenant      template_install (create)

Templates are EZOFIS-written, generic sample content (``builtin/templates/<id>.yaml``): no customer rows, rule books or price lists ship. Installing
makes an ordinary agent the tenant owns and edits; a later change to a template is only ever offered as an update (``starter_updates``), never pushed. Install never overwrites: a taken name is a
409 with a free ``suggested_slug``. This is separate from the staff-only starter and bundle install, which writes one customer's data.

A template may bring invented sample data in ``builtin/templates/<id>/`` (the same for every template, no code per template):

    <table>.csv        one sample table per file, for a table the definition declares (first column = key); stored as the table's first revision
    test-cases.json    sample test cases in the format of the evaluation import (``{"cases": [...]}``), stored as the test set "Examples"

Sample tables are stored active at once: the agent is a new draft that nothing runs yet, and without its declared tables it cannot run at all (a
run fails with ``resource_missing``), so Try it and Evaluation work straight after install.
"""
from __future__ import annotations

import logging
from pathlib import Path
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
SAMPLE_CASES_FILE = "test-cases.json"
SAMPLE_SET_NAME = "Examples"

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
    "document-prep": {
        "title": "Document preparation", "category": "Documents", "accepts": ["documents"],
        "gives_back": ["The request details", "The specification document", "Files that could not be read"],
        "summary": "Reads incoming documents, pulls out the request details and reports files it could not read.",
        "what_it_does": "Use it as the first step of a workflow that receives documents. It reads the email and attachments, picks the specification, "
                        "pulls out the request details (and any you add to its instructions), and says which files could not be read. It decides nothing.",
    },
    "purchase-triage": {
        "title": "Purchase request triage", "category": "Purchasing", "accepts": ["text"],
        "gives_back": ["The decision", "Reasons", "What is missing"],
        "summary": "Approves small purchases, sends larger ones to a manager or finance, and asks for what is missing.",
        "what_it_does": "Reads a purchase request (who asks, items, amounts, vendor, reason) and checks the total against your approval limits table. "
                        "It approves within the limit, routes to a manager or finance above it, rejects categories that are not allowed, and asks "
                        "when something is missing or does not add up.",
    },
    "request-chat": {
        "title": "Request assistant", "category": "Forms", "accepts": ["text", "documents"],
        "gives_back": ["A filled-in form", "Questions about what is missing"],
        "summary": "Helps a person raise a request by chatting, and fills the form for them.",
        "what_it_does": "Use it with a conversational form. The person says what they need and can attach files; it fills in the form, asks for "
                        "what is missing one question at a time, and the person reviews the form before submitting. Publish it, then choose it on the form.",
    },
}


class InstallBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = None
    slug: Optional[str] = None


def install_note(template_id: str) -> str:
    """The version note of an installed copy; the update offer finds the template by it."""
    return f"Installed from the {TEMPLATES[template_id]['title']} template"


def load_template(template_id: str) -> dict[str, Any]:
    """The template's definition as a plain dict. 404 for an id that is not in the gallery."""
    from app.agent_builder.definition.loader import parse_document

    if template_id not in TEMPLATES:
        raise HTTPException(status_code=404, detail={"error": "template_not_found"})
    return parse_document((TEMPLATES_DIR / f"{template_id}.yaml").read_text(encoding="utf-8"), "yaml")


def sample_dir(template_id: str) -> Path:
    return TEMPLATES_DIR / template_id


def sample_tables(template_id: str, declared: set[str]) -> dict[str, dict[str, Any]]:
    """``{table name: validated editor model}`` of the template's sample CSV files, in name order. A CSV for a table the definition does not
    declare is a packaging mistake and fails loudly (a test covers every template)."""
    from app.agent_builder import data_edit as de

    out: dict[str, dict[str, Any]] = {}
    folder = sample_dir(template_id)
    for path in sorted(folder.glob("*.csv")) if folder.is_dir() else []:
        if path.stem not in declared:
            raise ValueError(f"template {template_id}: sample table {path.name} is not a table the definition declares")
        parsed = de.paste_to_rows(path.read_text(encoding="utf-8"), None)
        out[path.stem] = de.validate_table({"columns": parsed["columns"], "key_columns": [parsed["columns"][0]["name"]], "alias_columns": [], "rows": parsed["rows"]})
    return out


def sample_cases(template_id: str) -> list[dict[str, Any]]:
    """The template's sample test cases as stored rows ``{name, inputs, expected_accepted, tags, notes}`` (the evaluation import's cleaning)."""
    from app.agent_builder import eval_api

    path = sample_dir(template_id) / SAMPLE_CASES_FILE
    if not path.is_file():
        return []
    out = []
    for r in eval_api._rows_from_json(path.read_text(encoding="utf-8")):  # noqa: SLF001 - same package, same format as the import route
        inputs = {k: r[k] for k in ("message", "fields") if r.get(k)}
        out.append({"name": str(r["name"]), "inputs": inputs, "expected_accepted": eval_api._clean_expected(r.get("expected")),  # noqa: SLF001
                    "tags": eval_api._tags(list(r.get("tags") or []), bool(r.get("important"))), "notes": r.get("notes") or None})  # noqa: SLF001
    return out


async def install_samples(repo: Any, actor: Actor, agent: dict[str, Any], template_id: str, definition: Any) -> dict[str, Any]:
    """Store the template's sample tables (active) and sample test cases for the new agent. Returns what was added."""
    from app.agent_builder import data_edit as de
    from app.agent_builder import eval_api
    from app.agent_builder.store.data_repo import DataRepository

    declared = {r.name for r in definition.resources if r.kind in ("table", "catalog")}
    tables = sample_tables(template_id, declared)
    aid = str(agent["id"])
    if tables:
        data = DataRepository(repo)
        for name, model in tables.items():
            lookup, keys = de.to_lookup(name, model)
            meta = {"editor": {"columns": model["columns"], "key_columns": model["key_columns"], "alias_columns": model["alias_columns"]}, "template_sample": template_id}
            await data.save_revision(aid, name, "table", expected=0, activate=True, content_hash=de.hash_model({"t": model}), meta=meta, actor=actor.id,
                                     actor_role=actor.role, note="Sample rows from the template", lookup_rows=lookup, key_columns=keys,
                                     chunk_source=de.table_chunk_lines(lookup), chunk_origin="rows", audit_action="create", audit_detail={"rows": len(model["rows"])})
    cases = sample_cases(template_id)
    if cases:
        store = eval_api.store_for(repo)
        test_set = await store.create_test_set(aid, name=SAMPLE_SET_NAME, description="Sample cases from the template. Edit them to match your own requests.",
                                               created_by=actor.id)
        for c in cases:
            await store.add_test_case(str(test_set["id"]), source="template", **c)
    return {"tables": list(tables), "test_cases": len(cases)}


def gallery_row(template_id: str) -> dict[str, Any]:
    t = TEMPLATES[template_id]
    return {"id": template_id, "title": t["title"], "summary": t["summary"], "category": t["category"], "accepts": list(t["accepts"]), "gives_back": list(t["gives_back"])}


@router.get("/tenants/{tenant_id}/templates")
async def templates_list(tenant_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    have = {str(a.get("slug") or "") for a in await repo.list_agents()}
    return {"templates": [{**gallery_row(i), **({"installed": True} if i in have else {})} for i in TEMPLATES]}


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
    if not body.name:  # a second copy under a free slug gets a free display name too, so the list never shows two identical names
        taken = {str(a.get("name") or "").strip().lower() for a in await repo.list_agents()}
        if name.strip().lower() in taken:
            n = 2
            while f"{name} ({n})".lower() in taken:
                n += 1
            name = f"{name} ({n})"
    definition = load_definition({**raw, "agent": wanted, "name": name})
    agent, version = await create_with_draft(repo, actor, definition, name=name, purpose=definition.description, note=install_note(template_id))
    try:
        samples = await install_samples(repo, actor, agent, template_id, definition)
    except Exception:  # noqa: BLE001 - the draft exists either way; the person can still add the samples by hand (README of the template)
        logger.exception("agent_template_samples_failed", extra={"tenant_id": repo.tenant_id, "agent": wanted, "template": template_id})
        samples = {"tables": [], "test_cases": 0, "failed": True}
    await audit(repo, actor, "install_template", agent=agent, slug=wanted, after={"name": name, "template": template_id, "version": version["number"]},
                detail={"samples": samples})
    return {"agent": await agent_view(repo, agent), "version": version_view(version), "etag": etag_of(version), "template": {"id": template_id, "samples": samples}}
