"""Internal endpoint for EZOFIS Decide, for callers outside this service (the .NET API; the web app through the API).

    POST /internal/decide        body {"state": {...}, "questions": {...}, "caller": "email_type"}
                                 -> 200 {"answers": {...}, "model": "...", "ms": 412, "truncated": []}

Same trust model as the other ``/internal/*`` routes: the caller sends ``X-Gateway-Key`` (unset key = 404), and nginx never lets
``/internal/`` in from outside (apps/web/tests/nginx-routes.sh). ``X-Tenant-Id`` is optional and only used in the logs.

Errors are ``{"error": "<code>", "message": "..."}``: 400 for a wrong request, 503 when Decide is off or not configured, 502 when it
failed (timeout, server error, unusable answer). Callers fall back to their normal path on 502/503.
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.integrations.decide import DecideInputError, DecideUnavailable, decide
from app.llm.gateway_admin import require_key

router = APIRouter(prefix="/internal", tags=["ezofis-decide"], dependencies=[Depends(require_key)])

_OFF = {"off", "not_configured"}


class DecideBody(BaseModel):
    state: dict[str, Any]
    questions: dict[str, Any]
    caller: Optional[str] = Field(default=None, max_length=64)


@router.post("/decide")
async def decide_endpoint(body: DecideBody, request: Request) -> JSONResponse:
    tenant = (request.headers.get("x-tenant-id") or "").strip()[:64] or None
    try:
        result = await decide(body.state, body.questions, tenant_id=tenant, caller=f"api:{body.caller or 'unknown'}")
    except DecideInputError as exc:
        return JSONResponse(status_code=400, content={"error": "bad_request", "message": str(exc)})
    except DecideUnavailable as exc:
        status = 503 if exc.reason in _OFF else 502
        return JSONResponse(status_code=status, content={"error": f"decide_{exc.reason}", "message": str(exc)})
    return JSONResponse(status_code=200, content=result.as_dict())


class TuneBody(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=10, max_length=500)


@router.post("/decide/tune")
async def decide_tune_endpoint(body: TuneBody, request: Request) -> JSONResponse:
    """Tune a custom email category (about half a minute): question, threshold and excludes for the email filter.
    400 when it cannot be tuned (the caller keeps asking about the description)."""
    from app.integrations.decide_tune import TuneError, tune

    tenant = (request.headers.get("x-tenant-id") or "").strip()[:64] or None
    llm = getattr(request.app.state, "llm_adapter", None)
    if llm is None:
        return JSONResponse(status_code=503, content={"error": "llm_unavailable", "message": "No LLM is configured."})
    try:
        result = await tune(llm, body.label, body.description, tenant_id=tenant)
    except TuneError as exc:
        return JSONResponse(status_code=400, content={"error": "tune_failed", "message": str(exc)})
    return JSONResponse(status_code=200, content=result)
