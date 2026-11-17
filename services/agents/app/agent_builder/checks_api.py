"""Checks editor routes (Phase 4, package P4-4; contract: contracts/agent-builder/checks-api.md).

Saving checks goes through the draft API: ``PUT .../draft/sections/checks`` (``draft_api.py``; the value is the whole list of checks, see
``checks_model.py``). The routes here are the editor's helpers, all read-only and under the same prefix, route keys and trust model as the
draft routes (``draft_read``: needs ``edit``):

    GET  .../draft/checks/editor    checks of the head with their plain-language reading, the field picker, templates, operators, tables
    POST .../draft/checks/compile   builder form -> CEL + plain sentence (+ problems), nothing stored
    POST .../draft/checks/test      run one check (saved or unsaved) on a past run / saved test case / pasted output
    GET  .../draft/checks/samples   recent runs and saved test cases to test against
"""
from __future__ import annotations

import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from app.agent_builder.api import _body, _iso, get_actor, get_repo
from app.agent_builder.api_common import ENDPOINT_ROUTES, Actor
from app.agent_builder.checks_model import (
    OPERATORS,
    TEMPLATES,
    BuilderError,
    compile_builder,
    field_catalog,
    normalize_checks,
    plain_summary,
    prepare_save,
)
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-checks"], dependencies=[Depends(require_key)])

# Same route keys as the draft routes (no change to api_common.py): reading and testing need ``edit``.
ENDPOINT_ROUTES.update({"checks_editor": "draft_read", "checks_compile": "draft_read", "checks_test": "draft_read", "checks_samples": "draft_read"})

BUILTIN_DIR = Path(__file__).resolve().parent / "builtin"


@lru_cache(maxsize=1)
def shipped_explanations() -> dict[str, Any]:
    """Plain-language readings of the checks EZOFIS ships, hand-written data files ``builtin/**/check_explanations*.json``
    (``{check id: {"text": ..., "hash": <hash of when+expect the text was written for>}}``). A reading is only used while the check's
    expression still has that hash, so an edited check never shows a stale explanation."""
    out: dict[str, Any] = {}
    for f in sorted(BUILTIN_DIR.rglob("check_explanations*.json")):
        try:
            data = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            logger.warning("check_explanations_unreadable", extra={"file": f.name})
            continue
        if isinstance(data, dict):
            out.update({k: v for k, v in data.items() if isinstance(v, dict)})
    return out


class CompileBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    builder: Any


class TestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    check: dict[str, Any]
    run_id: Optional[str] = None
    test_case_id: Optional[str] = None
    output: Optional[dict[str, Any]] = None


async def _head(repo: Any, slug: str) -> tuple[dict[str, Any], dict[str, Any]]:
    from app.agent_builder.draft_api import _agent_or_404
    from app.agent_builder.store import NotFoundError
    from app.agent_builder.store.draft_repo import DraftRepository

    agent = await _agent_or_404(repo, slug)
    try:
        return agent, await DraftRepository(repo).head(str(agent["id"]))
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent has no version.") from None


def _schema_of(definition: dict[str, Any]) -> Any:
    from app.agent_builder.validators.schema_info import OutputSchema

    return OutputSchema((definition.get("output") or {}).get("json_schema"))


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/checks/editor")
async def checks_editor(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.draft_api import _version_view
    from app.agent_builder.store.draft_repo import etag_of
    from app.agent_builder.validators.adapter import known_rule_ids_and_tables
    from app.agent_builder.definition import definition_from_dict

    agent, head = await _head(repo, slug)
    schema = _schema_of(head["definition"])
    d = definition_from_dict(head["definition"])
    rule_ids, tables, _issues = await known_rule_ids_and_tables(repo, str(agent["id"]), d)
    shipped = shipped_explanations()
    checks = []
    for c in head["definition"].get("validators", []):
        view = {k: v for k, v in c.items()}
        view["plain"] = plain_summary(c, schema, shipped)
        checks.append(view)
    return {"etag": etag_of(head), "head": _version_view(head, agent.get("current_version_id")), "checks": checks, "fields": field_catalog(schema),
            "templates": TEMPLATES, "operators": OPERATORS, "tables": sorted(tables), "rule_ids": sorted(rule_ids)[:500],
            "on_failed_allow_node_loosen": bool((head["definition"].get("on_failure") or {}).get("allow_node_loosen"))}


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/checks/compile")
async def checks_compile(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Builder form -> ``{ok, when, expect, summary, applies_to}`` or ``{ok: false, issues}`` (200 either way; nothing is stored)."""
    body = await _body(request, CompileBody)
    _agent, head = await _head(repo, slug)
    try:
        comp = compile_builder(body.builder, _schema_of(head["definition"]))
    except BuilderError as exc:
        return {"ok": False, "issues": exc.issues}
    probe = {"id": "preview", "builder": body.builder}
    _checks, issues = prepare_save(head["definition"], [probe])
    return {"ok": not issues, "when": comp["when"], "expect": comp["expect"], "summary": comp["summary"], "applies_to": comp["applies_to"], "issues": issues}


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/checks/test")
async def checks_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Run one check on one sample. The check may be unsaved (it is normalized exactly as a Save would). Always 200 for a bad check or sample
    (``valid: false`` + ``issues``); 404 for an unknown agent."""
    from app.agent_builder.checks_tester import load_sample, test_check

    body = await _body(request, TestBody)
    agent, head = await _head(repo, slug)
    schema = _schema_of(head["definition"])
    raw = dict(body.check)
    raw.setdefault("id", "preview")
    checks, issues = normalize_checks([raw], schema)
    if not issues:
        checks, issues = prepare_save(head["definition"], [raw])
    if issues:
        return {"valid": False, "outcome": "errored", "passed": False, "issues": issues, "evidence": [],
                "explanation": "The check is not valid yet: " + "; ".join(i["message"] for i in issues[:5])}
    sample = {k: v for k, v in (("run_id", body.run_id), ("test_case_id", body.test_case_id), ("output", body.output)) if v not in (None, "")}
    output, described, problem = await load_sample(repo, str(agent["id"]), sample)
    if output is None:
        return {"valid": True, "outcome": "errored", "passed": False, "sample_problem": problem, "explanation": problem, "evidence": []}
    result = await test_check(repo, agent, head["definition"], checks[0], output, shipped=shipped_explanations())
    result["sample"] = described
    return result


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/checks/samples")
async def checks_samples(tenant_id: str, slug: str, limit: int = 30, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.checks_tester import list_cases

    agent, _head_row = await _head(repo, slug)
    limit = max(1, min(int(limit), 100))
    runs = await repo.list_runs(agent_id=str(agent["id"]), limit=limit)
    return {"runs": [{"id": str(r["id"]), "status": r["status"], "outcome": r.get("outcome"), "started_at": _iso(r.get("started_at")),
                      "agent_version": r.get("agent_version"), "instance_id": r.get("instance_id")} for r in runs
                     if r["status"] in ("succeeded", "review")],
            "test_cases": await list_cases(repo, str(agent["id"]), limit)}
