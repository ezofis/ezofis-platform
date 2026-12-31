"""Internal endpoint for EZOFIS Decide, for callers outside this service (the .NET API; the web app through the API).

    POST /internal/decide        body {"state": {...}, "questions": {...}, "caller": "email_type"}
                                 -> 200 {"answers": {...}, "model": "...", "ms": 412, "truncated": []}

Same trust model as the other ``/internal/*`` routes: the caller sends ``X-Gateway-Key`` (unset key = 404), and nginx never lets
``/internal/`` in from outside (apps/web/tests/nginx-routes.sh). ``X-Tenant-Id`` is optional and only used in the logs.

Errors are ``{"error": "<code>", "message": "..."}``: 400 for a wrong request, 503 when Decide is off or not configured, 502 when it
failed (timeout, server error, unusable answer). Callers fall back to their normal path on 502/503.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from app.integrations.decide import DecideInputError, DecideUnavailable, decide, is_enabled
from app.integrations.decide_documents import MAX_CATEGORIES, MAX_EXCLUDES, classify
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


class ExcludeBody(BaseModel):
    question: str = Field(min_length=1, max_length=2000)
    threshold: Optional[float] = Field(default=None, gt=0, le=1)


class CategoryBody(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=60)
    description: Optional[str] = Field(default=None, max_length=500)
    question: Optional[str] = Field(default=None, max_length=2000)
    threshold: Optional[float] = Field(default=None, gt=0, le=1)
    excludes: list[ExcludeBody] = Field(default_factory=list, max_length=MAX_EXCLUDES)


class FormFieldBody(BaseModel):
    label: str = Field(default="", max_length=300)
    value: Any = None


class ClassifyBody(BaseModel):
    categories: list[CategoryBody] = Field(min_length=1, max_length=MAX_CATEGORIES)
    document_text: Optional[str] = None
    file_path: Optional[str] = Field(default=None, max_length=1000)  # the ticket's file in the tenant's storage; read with OCR
    form_fields: list[FormFieldBody] = Field(default_factory=list, max_length=300)


async def _read_file(request: Request, file_path: str, tenant: str) -> dict[str, Any]:
    """OCR of the ticket's file, the same way the Prompt agent reads it."""
    from app.tools.ocr_tool import run_ocr_tool
    from app.tools.pipeline import DispatcherOcrEngine

    return await run_ocr_tool(DispatcherOcrEngine(request.app.state.dispatcher), filepath=file_path, pageno="-1", tenant_id=tenant)


@router.post("/decide/classify")
async def decide_classify_endpoint(body: ClassifyBody, request: Request) -> JSONResponse:
    """The category of a document or form entry: matched, other or unsure. 502/503 when the file cannot be read or Decide cannot
    answer (retry, then Unsure)."""
    tenant = (request.headers.get("x-tenant-id") or "").strip()[:64] or None
    text = body.document_text
    if file_path := (body.file_path or "").strip():
        if tenant is None:
            return JSONResponse(status_code=400, content={"error": "bad_request", "message": "X-Tenant-Id is needed to read a file."})
        if not is_enabled():  # no OCR for a question that cannot be asked
            return JSONResponse(status_code=503, content={"error": "decide_off", "message": "EZOFIS Decide is switched off or not configured"})
        ocr = await _read_file(request, file_path, tenant)
        if ocr.get("status") == "FAILED":
            return JSONResponse(status_code=502, content={"error": "ocr_failed", "message": "The file could not be read."})
        text = "\n".join(t for t in (text, ocr.get("text")) if t)
    try:
        result = await classify([c.model_dump() for c in body.categories], document_text=text,
                                form_fields=[f.model_dump() for f in body.form_fields], tenant_id=tenant)
    except DecideInputError as exc:
        return JSONResponse(status_code=400, content={"error": "bad_request", "message": str(exc)})
    except DecideUnavailable as exc:
        status = 503 if exc.reason in _OFF else 502
        return JSONResponse(status_code=status, content={"error": f"decide_{exc.reason}", "message": str(exc)})
    return JSONResponse(status_code=200, content=result)


class TuneBody(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    description: str = Field(min_length=10, max_length=500)
    kind: Literal["email", "document"] = "email"


@router.post("/decide/tune")
async def decide_tune_endpoint(body: TuneBody, request: Request) -> JSONResponse:
    """Tune a custom category (about half a minute): question, threshold and excludes for the email filter or, with
    ``kind: "document"``, the Classification step.
    400 when it cannot be tuned (the caller keeps asking about the description)."""
    from app.integrations.decide_tune import TuneError, tune

    tenant = (request.headers.get("x-tenant-id") or "").strip()[:64] or None
    llm = getattr(request.app.state, "llm_adapter", None)
    if llm is None:
        return JSONResponse(status_code=503, content={"error": "llm_unavailable", "message": "No LLM is configured."})
    try:
        result = await tune(llm, body.label, body.description, tenant_id=tenant, kind=body.kind)
    except TuneError as exc:
        return JSONResponse(status_code=400, content={"error": "tune_failed", "message": str(exc)})
    return JSONResponse(status_code=200, content=result)
