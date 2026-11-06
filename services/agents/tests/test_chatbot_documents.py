"""Chatbot document Q&A: answer from stored OCR text, not a keyword hit list."""
import pytest

from app.chatbot.question_plan import plan_from_rules
from app.global_search.doc_text import fetch_document_texts

TENANT = "3EE0E334-CCB9-4DFF-968A-9BAAE71A5231"
REPO = "11111111-2222-3333-4444-555555555555"
ITEM = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"


def test_rules_summarise_is_documents_mode_with_clean_keyword():
    plan = plan_from_rules("summarise the contract from Apex")
    assert plan.mode == "documents"
    assert plan.keyword.lower().startswith("contract") or "apex" in plan.keyword.lower()
    assert plan_from_rules("find documents from APEX") is None


class _Db:
    def __init__(self, text):
        self.text = text

    async def fetch(self, sql, *args):
        if "information_schema.tables" in sql:
            return [{"table_schema": "repository", "table_name": "items_11111111"}]
        return [
            {"column_name": "item_id", "data_type": "uuid", "udt_name": "uuid"},
            {"column_name": "ocr_text", "data_type": "text", "udt_name": "text"},
            {"column_name": "is_deleted", "data_type": "boolean", "udt_name": "bool"},
        ]

    async def fetchrow(self, sql, *args):
        assert args == (ITEM.replace("-", ""),)
        return {"body": self.text}


async def test_fetch_document_texts_reads_and_truncates():
    docs = [{"itemId": ITEM, "repositoryId": REPO, "name": "Apex.pdf"}]
    out = await fetch_document_texts(_Db("x" * 50), docs, max_chars=10)
    assert out[0]["text"] == "x" * 10 and out[0]["truncated"] and out[0]["has_text"]
    empty = await fetch_document_texts(_Db(""), docs)
    assert empty[0]["has_text"] is False


def test_chatbot_endpoint_summarises_from_document_text(client):
    from app.global_search.types import SearchHit

    d = client.app.state.dispatcher

    async def meta(**kw):
        return [SearchHit(type="document", entity_id=ITEM, ifileName="Apex_Contract.pdf",
                          id={"itemId": ITEM, "repositoryId": REPO}).model_dump()]

    async def none(**kw):
        return []

    async def read(**kw):
        assert kw["documents"][0]["itemId"] == ITEM
        return [{"name": "Apex_Contract.pdf", "itemId": ITEM, "text": "Agreement with Apex...",
                 "truncated": False, "has_text": True}]

    d._implementations["search_repo_metadata"] = meta
    d._implementations["search_repo_rag"] = none
    d._implementations["read_documents"] = read
    r = client.post("/chat", json={"session_id": "s-doc-qa", "intent": "chatbot",
                                   "message": "summarise the contract from Apex",
                                   "payload": {"tenantId": TENANT}})
    assert r.status_code == 200, r.text
    blocks = r.json()["chatbot_result"]["text"]["blocks"]
    assert any(b["type"] == "bullets" and b["items"][0]["value"] == "Apex_Contract.pdf" for b in blocks)
    assert any(b["type"] == "suggestions" for b in blocks)
