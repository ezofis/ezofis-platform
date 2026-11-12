"""Insight for an attached file: three short points in the chat, nothing else.

Fakes only: no real LLM, no OCR, no network.
"""
from __future__ import annotations

import base64

from tests.test_chatbot_router import FakeDispatcher, ScriptedLLM, _agent, _route, _turn

FILE = {
    "file_name": "INV-7002.pdf",
    "content_type": "application/pdf",
    "content_base64": base64.b64encode(b"%PDF-1.4 fake").decode(),
}


async def _summary(**_kwargs):
    return {
        "summary_result": {
            "document_type": "Invoice",
            "document_summary": "Invoice from Bluepeak for laptops.",
            "key_facts_extracted": ["Total 4,500.00 USD", "Due 30 Nov 2026"],
            "ocr_text": "Bluepeak Invoice INV-7002 Total 4,500.00 USD Due 30 Nov 2026",
        }
    }


class InsightLLM(ScriptedLLM):
    async def chat_completion(self, messages, **kwargs):
        if messages[0]["content"].startswith("You give a business user a simple insight"):
            self.calls.append("insight")
            content = (
                "- An invoice from Bluepeak for laptops.\n"
                "- Total 4,500.00 USD, due 30 Nov 2026.\n"
                "- Due in under four weeks: check it's approved."
            )
            return {"content": content, "usage": {"total_tokens": 1}}
        return await super().chat_completion(messages, **kwargs)


def test_attached_file_insight_is_three_short_points(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = InsightLLM([_route("insight")])
    agent, _store = _agent(llm, FakeDispatcher(), summarize_file=_summary)

    out = _turn(agent, "give me insight on this", [], upload_file=FILE)
    blocks = out["chatbot_result"]["text"]["blocks"]
    assert blocks[0]["text"] == "Insight for INV-7002.pdf:"
    assert [b["text"] for b in blocks[1:]] == [
        "• An invoice from Bluepeak for laptops.",
        "• Total 4,500.00 USD, due 30 Nov 2026.",
        "• Due in under four weeks: check it's approved.",
    ]
    # Nothing else: no upload offer, no screen opened.
    assert "upload" not in out["reply"].lower()
    assert not out["chatbot_result"].get("openView")


def test_insight_without_a_file_still_asks_for_the_ticket(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = InsightLLM([_route("insight")])
    agent, _store = _agent(llm, FakeDispatcher(), summarize_file=_summary)

    out = _turn(agent, "give me the insight", [])
    assert "Which ticket" in out["reply"]
