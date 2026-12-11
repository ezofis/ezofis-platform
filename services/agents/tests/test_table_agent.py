"""Table design agent with a fake LLM (no real model calls)."""
import json

import pytest

from app.llm.adapter import LLMAdapterError
from app.table_agent.schemas import DraftRequest
from app.table_agent.service import MODEL_PRESET, TableDraftService


class FakeLLM:
    def __init__(self, *replies):
        self.replies = list(replies)
        self.calls = []

    async def chat_completion(self, messages, **overrides):
        self.calls.append((list(messages), overrides))
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        content = reply if isinstance(reply, str) else json.dumps(reply)
        return {"content": content, "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}


def _req(**extra):
    return DraftRequest.model_validate({"message": "Vendor list", **extra})


CURRENT = [{"id": "c1", "label": "Name", "type": "TEXT"}, {"id": "c2", "label": "Email", "type": "EMAIL"}]


@pytest.mark.asyncio
async def test_new_table_uses_the_chosen_model():
    llm = FakeLLM({"thinking": [" Vendors need a name. ", 5, ""], "reply": "Done.", "name": "Vendors", "columns": [{"id": None, "label": "Name", "type": "text"}]})
    result = await TableDraftService(llm).draft(_req())
    assert (result.name, result.columns[0].label, result.columns[0].type) == ("Vendors", "Name", "TEXT")
    assert result.usage["total_tokens"] == 15
    assert result.thinking == ["Vendors need a name."]
    assert llm.calls[0][1] == {"model": MODEL_PRESET}


@pytest.mark.asyncio
async def test_kept_columns_keep_their_id_and_invented_ids_are_new():
    llm = FakeLLM({"reply": "ok", "columns": [
        {"id": "c2", "label": "Work email", "type": "EMAIL"}, {"id": "c2", "label": "Copy", "type": "TEXT"},
        {"id": "zz", "label": "Status", "type": "TEXT"}]})
    result = await TableDraftService(llm).draft(_req(name="Vendors", columns=CURRENT))
    assert [c.id for c in result.columns] == ["c2", None, None]
    assert result.name == "Vendors"


@pytest.mark.asyncio
async def test_bad_answer_is_repaired_once():
    good = {"reply": "ok", "columns": [{"label": "A", "type": "TEXT"}]}
    llm = FakeLLM({"reply": "x", "columns": [{"label": "A", "type": "TEXT"}, {"label": "a", "type": "TEXT"}]}, good)
    result = await TableDraftService(llm).draft(_req())
    assert len(result.columns) == 1 and result.usage["total_tokens"] == 30
    with pytest.raises(LLMAdapterError):
        await TableDraftService(FakeLLM("no", "still no")).draft(_req())


@pytest.mark.asyncio
async def test_rows_only_for_known_columns_as_text():
    llm = FakeLLM({"reply": "ok", "columns": [
        {"label": "Name", "type": "TEXT"}, {"label": "Active", "type": "BOOLEAN"},
        {"label": "Lines", "type": "TABLE", "columns": [{"label": "Qty", "type": "NUMBER"}]}],
        "rows": [{"name": 5, "Active": True, "Lines": [{}], "Other": "x"}, "bad"]})
    result = await TableDraftService(llm).draft(_req())
    assert result.rows == [{"Name": "5", "Active": "Yes"}]
    assert result.columns[2].columns[0].label == "Qty"


@pytest.mark.asyncio
async def test_default_model_answers_when_the_chosen_one_cannot():
    llm = FakeLLM(LLMAdapterError("down"), {"reply": "ok", "columns": [{"label": "A", "type": "TEXT"}]})
    assert (await TableDraftService(llm).draft(_req())).columns
    assert llm.calls[1][1] == {}
    with pytest.raises(LLMAdapterError):
        await TableDraftService(FakeLLM(LLMAdapterError("a"), LLMAdapterError("b"))).draft(_req())
