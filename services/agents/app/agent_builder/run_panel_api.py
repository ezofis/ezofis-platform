"""Test sets for the run panel (Phase 4, package P4-10; contract: contracts/agent-builder/run-panel-api.md).

The evaluation runner already had test sets and cases in the tenant database (``agents.test_set`` / ``agents.test_case``) but no HTTP route to
fill them. The run panel's "Save as test case" needs exactly two, with the draft routes' trust model (reading and saving need ``edit``):

    GET   .../agents/{slug}/test-sets    the agent's test sets with their cases (name, source, tags; never the inputs or expected output)
    POST  .../agents/{slug}/test-cases   save one case; the set is created by name when it does not exist

A case stores WHAT WAS RUN (the typed message, the names of the sample files and where to find them, or the ticket it was run on) and the
expected output the builder edited. Nothing in a case is a customer-facing answer key: it belongs to the tenant's own agent.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import ENDPOINT_ROUTES, Actor
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-run-panel"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({"test_sets_list": "draft_read", "test_case_save": "draft_write"})

DEFAULT_SET = "Saved from the run panel"
MAX_NAME = 80
MAX_INPUTS_BYTES = 100_000
MAX_EXPECTED_BYTES = 400_000
MAX_TAGS = 10
_NAME = re.compile(r"^[^\x00-\x1f\x7f]{1,%d}$" % MAX_NAME)


class TestCaseBody(BaseModel):
    __test__ = False  # not a pytest class
    model_config = ConfigDict(extra="forbid")

    test_set: str = Field(default=DEFAULT_SET, description="Name of the set; created when it does not exist yet.")
    name: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    expected: Optional[dict[str, Any]] = None
    tags: list[str] = Field(default_factory=list)
    notes: Optional[str] = None
    from_run_id: Optional[str] = None


def _clean_name(value: str, what: str) -> str:
    name = (value or "").strip()
    if not _NAME.match(name):
        raise HTTPException(status_code=422, detail=f"{what} must be 1 to {MAX_NAME} characters, without control characters")
    return name


def _size(value: Any) -> int:
    return len(json.dumps(value, default=str).encode("utf-8"))


def _clean_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    """Only the shapes the panel stores: a message, sample file references (name + blob path), a ticket reference, typed fields. Anything
    else is refused so a case can never carry arbitrary payloads."""
    allowed = {"message", "files", "ticket", "fields", "form", "today", "conversation"}
    extra = sorted(set(inputs) - allowed)
    if extra:
        raise HTTPException(status_code=422, detail=f"inputs may only contain {', '.join(sorted(allowed))} (got {', '.join(extra)})")
    out: dict[str, Any] = {}
    if inputs.get("message") is not None:
        if not isinstance(inputs["message"], str):
            raise HTTPException(status_code=422, detail="inputs.message must be text")
        out["message"] = inputs["message"]
    if inputs.get("files") is not None:
        files = inputs["files"]
        if not isinstance(files, list) or len(files) > 25 or not all(isinstance(f, dict) and isinstance(f.get("name"), str) for f in files):
            raise HTTPException(status_code=422, detail="inputs.files must be a list of {name, blob_path?} (at most 25)")
        out["files"] = [{"name": f["name"][:200], **({"blob_path": f["blob_path"]} if isinstance(f.get("blob_path"), str) else {})} for f in files]
    if inputs.get("ticket") is not None:
        t = inputs["ticket"]
        if not isinstance(t, dict) or not all(isinstance(t.get(k), str) for k in ("workflow_id", "instance_id")):
            raise HTTPException(status_code=422, detail="inputs.ticket must be {workflow_id, instance_id, activity_id?}")
        out["ticket"] = {k: t[k] for k in ("workflow_id", "instance_id", "activity_id") if isinstance(t.get(k), str)}
    if isinstance(inputs.get("fields"), dict):
        out["fields"] = {str(k)[:80]: v for k, v in inputs["fields"].items() if isinstance(v, (str, int, float, bool))}
    if inputs.get("form") is not None:  # a chat case carries the form it fills
        from app.agent_builder import chat

        try:
            out["form"] = [f.model_dump(exclude_none=True) for f in chat.parse_form(inputs["form"])]
        except ValueError:
            raise HTTPException(status_code=422, detail="inputs.form is not a form description") from None
    if inputs.get("conversation") is not None:  # a chat case saved after a follow-up keeps the earlier turns
        turns = inputs["conversation"]
        if not isinstance(turns, list) or len(turns) > 20 or not all(isinstance(t, dict) and isinstance(t.get("message"), str) for t in turns):
            raise HTTPException(status_code=422, detail="inputs.conversation must be a list of {message, answer}")
        out["conversation"] = [{"message": t["message"], "answer": t.get("answer")} for t in turns]
    if isinstance(inputs.get("today"), str):
        out["today"] = inputs["today"][:10]
    if _size(out) > MAX_INPUTS_BYTES:
        raise HTTPException(status_code=413, detail="the inputs are too large to store")
    return out


async def _agent_or_404(repo: Any, slug: str) -> dict[str, Any]:
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    return agent


def _iso(value: Any) -> Optional[str]:
    return value.isoformat() if hasattr(value, "isoformat") else (str(value) if value is not None else None)


@router.get("/tenants/{tenant_id}/agents/{slug}/test-sets")
async def test_sets_list(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    agent = await _agent_or_404(repo, slug)
    sets = []
    for s in await repo.list_test_sets(str(agent["id"])):
        cases = await repo.list_test_cases(str(s["id"]))
        sets.append({"id": str(s["id"]), "name": s["name"], "description": s.get("description") or "", "case_count": len(cases),
                     "cases": [{"id": str(c["id"]), "name": c["name"], "source": c.get("source"), "tags": list(c.get("tags") or []),
                                "has_expected": c.get("expected_accepted") is not None, "created_at": _iso(c.get("created_at"))} for c in cases[:200]]})
    return {"agent": agent["slug"], "test_sets": sets}


@router.post("/tenants/{tenant_id}/agents/{slug}/test-cases")
async def test_case_save(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, TestCaseBody)
    agent = await _agent_or_404(repo, slug)
    set_name = _clean_name(body.test_set or DEFAULT_SET, "test_set")
    case_name = _clean_name(body.name, "name")
    inputs = _clean_inputs(body.inputs)
    if not inputs:
        raise HTTPException(status_code=422, detail="a test case needs an input: a message, files or a ticket")
    if body.expected is not None and _size(body.expected) > MAX_EXPECTED_BYTES:
        raise HTTPException(status_code=413, detail="the expected output is too large to store")
    tags = [t.strip()[:40] for t in body.tags if isinstance(t, str) and t.strip()][:MAX_TAGS]
    notes = (body.notes or "").strip()[:2000] or None

    target = await repo.find_test_set(str(agent["id"]), set_name)
    created_set = target is None
    if target is None:
        target = await repo.create_test_set(str(agent["id"]), name=set_name, description="", created_by=actor.id)
    existing = {c["name"] for c in await repo.list_test_cases(str(target["id"]))}
    if case_name in existing:
        raise HTTPException(status_code=409, detail={"error": "case_exists", "detail": "A test case with this name is already in the set."})
    case = await repo.add_test_case(str(target["id"]), name=case_name, inputs=inputs, expected_accepted=body.expected, tags=tags,
                                    source="run_panel", notes=notes)
    logger.info("agent_test_case_saved", extra={"tenant_id": tenant_id, "agent": agent["slug"], "actor": actor.id, "test_set_created": created_set})
    return {"test_set": {"id": str(target["id"]), "name": target["name"], "created": created_set},
            "case": {"id": str(case["id"]), "name": case["name"], "source": "run_panel"}}
