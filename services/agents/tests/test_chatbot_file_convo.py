"""Talking about files: other matches, picking one from the list, asking about it.

Fakes only (no real LLM, no network).
"""
from __future__ import annotations

from tests.test_chatbot_router import (
    APEX_ID,
    APEX_OLD_ID,
    FakeDispatcher,
    ScriptedLLM,
    _agent,
    _route,
    _turn,
)


def test_search_remembers_other_matches_and_shows_them(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX")])
    agent, _store = _agent(llm, FakeDispatcher())

    first = _turn(agent, "find the apex invoice", [])
    result = first["chatbot_result"]
    assert len(result["hits"]) == 1, "only the best match is shown"
    assert result["activeDocument"]["itemId"] == APEX_ID

    others = _turn(agent, "show the others", [])
    cards = next(b for b in others["chatbot_result"]["text"]["blocks"] if b["type"] == "cards")
    # The fake also returns one ticket for every search; it is named by its workflow,
    # never by its request number.
    assert [c["title"] for c in cards["items"]] == ["APEX-old.pdf", "Accounts Payable request"]
    assert "REQ-7" not in str(others["chatbot_result"]["text"]) and "REQ-7" not in others["reply"]
    assert "router" not in llm.calls[1:], "no new search or routing needed"


def test_pick_a_file_from_the_list_then_ask_about_another(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM(
        [
            _route("search", search_query="APEX"),
            _route("pick", file="APEX-old.pdf"),
            _route("ask_document", file="APEX-invoice.pdf"),
        ]
    )
    agent, _store = _agent(llm, FakeDispatcher())

    _turn(agent, "find apex", [])
    picked = _turn(agent, "the second one", [])
    assert picked["chatbot_result"]["activeDocument"]["itemId"] == APEX_OLD_ID

    asked = _turn(agent, "what is the total of the first one", [])
    assert asked["chatbot_result"]["activeDocument"]["itemId"] == APEX_ID
    assert "1,200.00" in asked["reply"]


def test_search_with_a_question_answers_it(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    llm = ScriptedLLM([_route("search", search_query="APEX", question="what is the total")])
    agent, _store = _agent(llm, FakeDispatcher())

    out = _turn(agent, "what is the total on the apex invoice", [])
    assert out["reply"].startswith("From APEX-invoice.pdf: The total is 1,200.00.")
    assert "2 other files" in out["reply"]  # APEX-old.pdf and the fake's ticket


def test_json_summary_is_never_shown_on_a_card(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "true")
    from app.global_search.types import SearchHit

    dispatcher = FakeDispatcher()
    raw = (
        '{"confidence_score":95.0,"document_type":"Invoice","document_summary":"Laptops from Bluepeak.",'
        '"fields":{"invoice_amount":"4,500.00","invoice_date":"2026-03-01"}}'
    )
    original = dispatcher.dispatch

    async def dispatch(name, payload):
        if name == "search_repo_metadata" and payload["query"] == "PO-70002":
            return [
                SearchHit(
                    type="document",
                    entity_type="document",
                    entity_id=APEX_ID,
                    entity_name="INV-7002.pdf",
                    ifileName="INV-7002.pdf",
                    description=raw,
                    matched_value=raw[:120] + "...",
                    id={"itemId": APEX_ID, "repositoryId": "r1", "repositoryName": "Accounts Payable"},
                ).model_dump()
            ]
        return await original(name, payload)

    dispatcher.dispatch = dispatch
    llm = ScriptedLLM([_route("search", search_query="PO-70002")])
    agent, _store = _agent(llm, dispatcher)

    out = _turn(agent, "i need a file with po PO-70002", [])
    cards = next(b for b in out["chatbot_result"]["text"]["blocks"] if b["type"] == "cards")
    assert cards["items"][0]["description"] == "Laptops from Bluepeak."
    assert "{" not in str(cards["items"][0]["description"])
