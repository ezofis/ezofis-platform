"""POST /api/agents/tables/draft: called by the API, never by the browser."""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.config import get_settings
from app.llm.adapter import LLMAdapter, LLMAdapterError
from app.table_agent.schemas import DraftRequest
from app.table_agent.service import TableDraftService

router = APIRouter()


@router.post("/api/agents/tables/draft")
async def draft_table(payload: DraftRequest, request: Request):
    """Design a data table from a chat message. Nothing is saved here."""
    llm = getattr(request.app.state, "llm_adapter", None) or LLMAdapter(get_settings())
    try:
        result = await TableDraftService(llm).draft(payload)
    except LLMAdapterError:
        return JSONResponse(status_code=503, content={"error": "The AI service is not available right now."})
    return result.model_dump(by_alias=True)
