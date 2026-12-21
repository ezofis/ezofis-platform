"""Prompt agent prompts: read and save the prompt a workflow's Prompt agent step uses.

One prompt per tenant, workflow and step (classification / ocr_to_json), in the catalog table prompt_agent_prompt.
Called by the API (PromptAgentPromptsController), never by the browser.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

router = APIRouter(tags=["prompt-agent"])
PROMPT_STEPS = ("classification", "ocr_to_json")
MAX_PROMPT_CHARS = 60_000


class SavePromptRequest(BaseModel):
    tenant_id: str
    workflow_id: str
    step: str
    prompt: str
    model: Optional[str] = None


def _check(tenant_id: str, workflow_id: str, step: str) -> Optional[JSONResponse]:
    if not tenant_id.strip() or not workflow_id.strip():
        return JSONResponse(status_code=400, content={"error": "tenant_id and workflow_id are required."})
    if step.strip().lower() not in PROMPT_STEPS:
        return JSONResponse(status_code=400, content={"error": f"step must be one of {', '.join(PROMPT_STEPS)}."})
    return None


@router.get("/api/agents/prompt-agent/prompt")
async def get_prompt(request: Request, tenant_id: str = "", workflow_id: str = "", step: str = ""):
    if (bad := _check(tenant_id, workflow_id, step)) is not None:
        return bad
    saved = await request.app.state.catalog_store.get_prompt_agent_prompt(tenant_id, workflow_id, step)
    return {"step": step.lower(), "prompt": (saved or {}).get("prompt") or "", "model": (saved or {}).get("model")}


@router.put("/api/agents/prompt-agent/prompt")
async def save_prompt(payload: SavePromptRequest, request: Request):
    if (bad := _check(payload.tenant_id, payload.workflow_id, payload.step)) is not None:
        return bad
    prompt = payload.prompt.strip()
    if not prompt:
        return JSONResponse(status_code=400, content={"error": "The prompt is empty."})
    if len(prompt) > MAX_PROMPT_CHARS:
        return JSONResponse(status_code=400, content={"error": "The prompt is too long."})
    model = (payload.model or "").strip() or None
    await request.app.state.catalog_store.save_prompt_agent_prompt(
        payload.tenant_id, payload.workflow_id, payload.step.lower(), prompt, model
    )
    return {"step": payload.step.lower(), "prompt": prompt, "model": model}
