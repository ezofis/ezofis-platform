"""Changing an agent between the two types (draft section "kind")."""
import pytest
from fastapi import HTTPException

from app.agent_builder.draft_api import build_candidate
from app.agent_builder.lifecycle_api import blank_chat_definition, blank_definition


def test_a_workflow_agent_becomes_a_chat_agent_and_back():
    start = blank_definition("a-b", "A", "Help with purchases", ["text"])
    chat = build_candidate(start, "kind", "chat")
    assert chat["kind"] == "chat" and chat["chat"] == {"max_follow_ups": 3}
    assert not chat.get("output") or not chat["output"].get("json_schema")
    assert chat["instructions"] == start["instructions"]

    back = build_candidate(chat, "kind", "workflow")
    assert back["kind"] == "decide" and not back.get("chat")
    assert back["inputs"]["fields"] == ["ticket.subject", "ticket.body"]
    assert back["output"]["routing"]["field"] == "decision"


def test_the_same_type_changes_nothing_and_others_are_refused():
    chat = build_candidate(blank_chat_definition("a-b", "A", ""), "kind", "chat")
    assert chat["kind"] == "chat"
    with pytest.raises(HTTPException) as refused:
        build_candidate(chat, "kind", "decide")
    assert refused.value.status_code == 422
