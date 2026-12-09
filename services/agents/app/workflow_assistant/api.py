"""HTTP routes of EZOFIS AI (workflow builder).

POST   /api/workflow-assistant/chat   {workflowId, from: top|bottom|step, stepId?, message} -> {blocks}
DELETE /api/workflow-assistant/chat?workflowId=&from=&stepId=                            -> new question

The caller's own token and X-Tenant-Id go to the EZOFIS API (GET api/workflows/{id}/design), so the API decides
who may read the workflow; a request it refuses gets the same status here, and no chat history is read or written.
The user id in the memory key comes from that token only after the API accepted it.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
from typing import Any, Literal, Optional

import httpx
from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.catalog.tenant_llm import apply_tenant_agent_llm
from app.config import get_settings
from app.llm.adapter import LLMAdapterError
from app.workflow_assistant import core
from app.workflow_assistant.secrets_filter import SAFETY_REPLY, redact

logger = logging.getLogger("orchestrator.workflow_assistant")

AGENT_SLUG = "workflow_assistant"

router = APIRouter(prefix="/api/workflow-assistant", tags=["workflow-assistant"])


class ChatRequest(BaseModel):
    workflowId: str = Field(min_length=1, max_length=64)
    from_: Literal["top", "bottom", "step"] = Field(alias="from")
    stepId: Optional[str] = Field(default=None, max_length=128)
    message: str = Field(min_length=1, max_length=4000)
    # The builder canvas as the user sees it (steps with options, routes), unsaved changes included. Optional.
    canvas: Optional[dict[str, Any]] = None


def _user_id_from_token(token: str) -> str:
    """The token's user id (read only after the EZOFIS API accepted the token)."""
    try:
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        for key in ("http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier", "nameid", "sub", "oid", "userId", "uid"):
            if claims.get(key):
                return str(claims[key])
    except (IndexError, ValueError, json.JSONDecodeError):
        pass
    return "t" + hashlib.sha256(token.encode()).hexdigest()[:24]


def _bearer(authorization: Optional[str]) -> str:
    value = (authorization or "").strip()
    if not value.lower().startswith("bearer ") or not value[7:].strip():
        raise HTTPException(status_code=401, detail="Sign in first.")
    return value[7:].strip()


async def load_design(request: Request, token: str, tenant_id: str, workflow_id: str) -> dict[str, Any]:
    """GET api/workflows/{id}/design as the signed-in user. Tests replace app.state.workflow_assistant_design_loader."""
    loader = getattr(request.app.state, "workflow_assistant_design_loader", None)
    if loader is not None:
        return await loader(token, tenant_id, workflow_id)
    base = (get_settings().ezofis_api_base or "").rstrip("/")
    headers = {"Authorization": f"Bearer {token}", "X-Tenant-Id": tenant_id, "accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=get_settings().ezofis_timeout_seconds) as client:
            response = await client.get(f"{base}/workflows/{workflow_id}/design", headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("workflow_assistant_design_unreachable")
        raise HTTPException(status_code=502, detail="The workflow could not be loaded.") from exc
    if response.status_code in (401, 403, 404):
        raise HTTPException(status_code=response.status_code, detail="The workflow could not be loaded.")
    if response.status_code >= 400:
        raise HTTPException(status_code=502, detail="The workflow could not be loaded.")
    return response.json()


async def validate_changes(request: Request, token: str, tenant_id: str, workflow_id: str, changes: list[dict[str, Any]]) -> dict[str, Any]:
    """POST api/workflows/{id}/design/validate as the signed-in user: the changes are checked in memory, nothing is saved.
    Returns {"ok": bool, "issues": [...]} or {"ok": False, "message": "..."} when the API refused the changes."""
    validator = getattr(request.app.state, "workflow_assistant_validator", None)
    if validator is not None:
        return await validator(token, tenant_id, workflow_id, changes)
    base = (get_settings().ezofis_api_base or "").rstrip("/")
    headers = {"Authorization": f"Bearer {token}", "X-Tenant-Id": tenant_id, "accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=get_settings().ezofis_timeout_seconds) as client:
            response = await client.post(f"{base}/workflows/{workflow_id}/design/validate", headers=headers, json={"changes": changes})
    except httpx.HTTPError:
        logger.warning("workflow_assistant_validate_unreachable")
        return {"ok": False, "message": "This change could not be checked right now."}
    try:
        body = response.json()
    except ValueError:
        body = {}
    if response.status_code >= 400:
        return {"ok": False, "message": str(body.get("message") or "This change cannot be applied.")}
    return {"ok": True, "issues": core.issues_of(body.get("issues"))}


def _new_problems(before: list[dict[str, Any]], after: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen = {(i.get("stepId"), i.get("code")) for i in before}
    return [i for i in after if (i.get("stepId"), i.get("code")) not in seen and i.get("severity") == "error"]


async def _check_actions(request: Request, token: str, tenant: str, workflow_id: str, blocks: list[dict[str, Any]], issues: list[dict[str, Any]]) -> None:
    """Every block with changes gets a "check": can it be applied, and which new problems it would cause."""
    for block in blocks:
        changes = block.get("changes")
        if not changes:
            continue
        result = await validate_changes(request, token, tenant, workflow_id, changes)
        if "message" in result:
            block["check"] = {"canApply": False, "message": result["message"], "newIssues": []}
            continue
        new = _new_problems(issues, result.get("issues") or [])
        fixed = [i for i in issues if (i.get("stepId"), i.get("code")) not in {(a.get("stepId"), a.get("code")) for a in result.get("issues") or []}]
        block["check"] = {"canApply": not new, "newIssues": new, "fixes": len(fixed)}


async def _identity(request: Request, authorization: Optional[str], tenant_id: Optional[str], workflow_id: str):
    token = _bearer(authorization)
    tenant = (tenant_id or "").strip()
    if not tenant:
        raise HTTPException(status_code=400, detail="X-Tenant-Id is required.")
    design = await load_design(request, token, tenant, workflow_id)
    return tenant, _user_id_from_token(token), design, token


async def _ask_llm(request: Request, tenant_id: str, messages: list[dict[str, str]]) -> Optional[str]:
    """The tenant's catalog model, then its fallbacks. None when no model answered."""
    llm = request.app.state.llm_adapter
    resolved = await apply_tenant_agent_llm(getattr(request.app.state, "catalog_store", None), tenant_id, AGENT_SLUG)
    attempts = [resolved.get("overrides") or {}] + [o for o in resolved.get("fallback_chain") or [] if o]
    for overrides in attempts:
        try:
            out = await llm.chat_completion(messages, **overrides)
            return out.get("content") or ""
        except LLMAdapterError:
            logger.warning("workflow_assistant_llm_failed", extra={"model": overrides.get("model")})
    return None


@router.post("/chat")
async def chat(
    body: ChatRequest,
    request: Request,
    authorization: Optional[str] = Header(default=None),
    x_tenant_id: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    window = body.from_
    step_id = (body.stepId or "").strip() or None
    if window == "step" and not step_id:
        raise HTTPException(status_code=400, detail="stepId is required when from is step.")
    tenant, user_id, design, token = await _identity(request, authorization, x_tenant_id, body.workflowId)
    if window == "step" and core.find_step(design, step_id) is None and not body.canvas:
        raise HTTPException(status_code=404, detail="This step is not in the workflow.")

    issues = core.issues_of(design.get("issues"))
    canvas = body.canvas if isinstance(body.canvas, dict) and len(json.dumps(body.canvas, default=str)) <= 200_000 else None
    canvas_ids = {str(s.get("id")) for s in (canvas or {}).get("steps") or [] if isinstance(s, dict) and s.get("id")}
    context = (core.canvas_context(design, issues, canvas, window, step_id) if canvas
               else core.scoped_context(design, issues, window, step_id))
    step_ids = {core.step_id_of(s) for s in design.get("steps") or [] if isinstance(s, dict)}

    store = request.app.state.context_manager
    key = core.session_key(tenant, user_id, body.workflowId, window, step_id)
    message, had_secret = redact(body.message)
    if had_secret:
        # Never sent to a model; only the cleaned text is kept in the history.
        blocks = [dict(SAFETY_REPLY)]
    else:
        history = await store.get_history(key)
        raw = await _ask_llm(request, tenant, core.build_messages(window, context, history, message))
        problems: list[str] = []
        blocks = core.parse_blocks(raw, step_ids, core.connection_ids_of(design), canvas_ids, problems) if raw is not None else []
        if canvas and window == "step" and step_id:
            kept = []
            for b in blocks:
                other = core.unasked_route_change(b.get("actions") or [], step_id, canvas, message) if b.get("type") == "builder" else None
                if other:
                    problems.append(f"it would also change the routes of \"{other}\", which you did not ask for")
                else:
                    kept.append(b)
            blocks = kept
        if problems and not any(b.get("type") in ("builder", "action") for b in blocks):
            # A change was dropped by the safety check: say so instead of "Nothing to suggest".
            blocks.append({"type": "text", "text": f"I couldn't make that change: {problems[0]}. Ask again, naming the steps as they are on the canvas."})
        if not blocks:
            blocks = core.fallback_blocks(window, context)
        await _check_actions(request, token, tenant, body.workflowId, blocks, issues)

    await store.append_turn(key, "user", message)
    await store.append_turn(key, "assistant", json.dumps({"blocks": blocks}, ensure_ascii=False))
    # etag: the design version these suggestions were made on; the web app sends it as If-Match when it applies one.
    return {"blocks": blocks, "window": window, "stepId": step_id, "etag": design.get("etag")}


@router.delete("/chat")
async def new_question(
    request: Request,
    workflowId: str = Query(min_length=1, max_length=64),
    window: Literal["top", "bottom", "step"] = Query(alias="from"),
    stepId: Optional[str] = Query(default=None, max_length=128),
    authorization: Optional[str] = Header(default=None),
    x_tenant_id: Optional[str] = Header(default=None),
) -> dict[str, Any]:
    tenant, user_id, _, _ = await _identity(request, authorization, x_tenant_id, workflowId)
    key = core.session_key(tenant, user_id, workflowId, window, (stepId or "").strip() or None)
    await request.app.state.context_manager.clear(key)
    return {"cleared": True}
