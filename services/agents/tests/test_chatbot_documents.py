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
        return {"item_id": ITEM, "__ocr_body": self.text}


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


def test_select_passages_keeps_the_part_that_answers_the_question():
    from app.global_search.doc_text import select_passages

    text = ("Invoice header. " * 60) + ("filler line " * 1200) + " Shipping tracking number 381461341058 " + ("tail " * 800)
    out = select_passages(text, "what is the shipping tracking number?", max_chars=3000)
    assert "381461341058" in out and len(out) <= 3000
    short = "short text"
    assert select_passages(short, "anything") == short


def test_split_reply_json_and_plain():
    from app.chatbot.answer import _split_reply

    ans, ups = _split_reply('{"answer": "Hi there.", "follow_ups": ["Next?", "", "More?"]}')
    assert ans == "Hi there." and ups == ["Next?", "More?"]
    assert _split_reply("Just text.") == ("Just text.", [])
    assert _split_reply('{"broken": ')[0] == ""


async def test_ask_answer_uses_records_and_document_text_and_follow_ups(monkeypatch):
    from app.chatbot import answer as ans

    monkeypatch.setattr(ans, "search_llm_enabled", lambda: True)
    seen = {}

    class Llm:
        async def chat_completion(self, messages, **kw):
            import json as _j

            seen["payload"] = _j.loads(messages[-1]["content"])
            seen["system"] = messages[0]["content"]
            return {"content": '{"answer": "It is 381461341058.", "follow_ups": ["When will it arrive?"]}', "usage": None}

    docs = [{"name": "INV.pdf", "text": "Tracking 381461341058", "has_text": True}]
    recs = [{"number": "INV-1", "vendor": "APEX", "details": {"PO Date": "2026-05-20"}}]
    text, ups, _u = await ans.compose_ask_answer(Llm(), question="tracking number in the document?",
                                                 records=recs, docs=docs, terms="APEX")
    assert text == "It is 381461341058." and ups == ["When will it arrive?"]
    assert seen["payload"]["documents"][0]["passages"].startswith("Tracking")
    assert "colleague" in seen["system"]  # tone rule is part of the pack


def test_ask_fallback_is_conversational():
    from app.chatbot.answer import casual_ask_fallback

    recs = [{"number": "INV-1", "vendor": "APEX", "amount": 5.0, "due_date": "2026-11-18"}]
    text = casual_ask_fallback(recs, [{"has_text": True}], "apex")
    assert text.startswith("Yes, I found") and "due 2026-11-18" in text
    assert "couldn't find anything" in casual_ask_fallback([], [], "zzz")


def test_document_metadata_keeps_labelled_fields_and_hides_internals():
    from app.global_search.doc_text import document_metadata

    row = {"item_id": ITEM, "repositoryId": REPO, "responsible_lawyer": "T.SHANMUGAM (L.No:9140)",
           "ContractType": "PARTNER AGREEMENT-TIER1 PARTNER", "ocr_text": "x" * 50, "is_deleted": False,
           "filepath": "a/b.pdf", "notes": "", "contract_number": 1000}
    meta = document_metadata(row)
    assert meta["Responsible Lawyer"].startswith("T.SHANMUGAM")
    assert meta["Contract Type"] == "PARTNER AGREEMENT-TIER1 PARTNER"
    assert meta["Contract Number"] == "1000"
    assert not any("ocr" in k.lower() or "path" in k.lower() or k.lower().endswith("id") for k in meta)


async def test_fetch_texts_returns_metadata_even_without_ocr_text():
    class Db(_Db):
        async def fetchrow(self, sql, *args):
            return {"item_id": ITEM, "responsible_lawyer": "T.SHANMUGAM", "__ocr_body": ""}

    out = await fetch_document_texts(Db(""), [{"itemId": ITEM, "repositoryId": REPO, "name": "Active.pdf"}])
    assert out[0]["has_text"] is False
    assert out[0]["metadata"] == {"Responsible Lawyer": "T.SHANMUGAM"}


def test_ask_fallback_uses_metadata_when_no_text():
    from app.chatbot.answer import casual_ask_fallback

    docs = [{"name": "Active.pdf", "has_text": False, "metadata": {"Responsible Lawyer": "T.SHANMUGAM"}}]
    assert "Responsible Lawyer: T.SHANMUGAM" in casual_ask_fallback([], docs, "Active.pdf")


def test_chat_document_search_skips_the_slow_ticket_lookup(client):
    d = client.app.state.dispatcher
    seen = {}

    async def meta(**kw):
        seen.update(kw)
        return []

    async def none(**kw):
        return []

    for name in ("search_repo_rag", "search_tickets", "search_comments"):
        d._implementations[name] = none
    d._implementations["search_repo_metadata"] = meta
    r = client.post("/chat", json={"session_id": "s-speed", "intent": "chatbot", "message": "find documents from APEX",
                                   "payload": {"tenantId": TENANT}})
    assert r.status_code == 200, r.text
    assert seen["hydrate"] is False
