"""No request numbers in the chat; never ask again for a repository or workflow the user
named or that is the only one; a file sent without words gets a question.

Fakes only: no real LLM, no network, nothing saved.
"""
from __future__ import annotations

import asyncio

from app.chatbot.hide_request_no import hide_request_numbers
from tests.test_chatbot_router import TENANT, FakeDispatcher, ScriptedLLM, _agent, _turn


def test_request_numbers_are_taken_out_everywhere():
    packed = {
        "reply": "REQ-12 is in the Approval stage.",
        "chatbot_result": {
            "conversation": [{"role": "assistant", "content": "REQ-12 is in the Approval stage."}],
            "text": {
                "blocks": [
                    {"type": "paragraph", "text": "I found AP-0042 and 12 rows."},
                    {"type": "cards", "items": [
                        {"title": "AP-0042", "type": "ticket",
                         "id": {"requestNo": "AP-0042", "workflowName": "Accounts Payable"}},
                        {"title": "INV-2026-6001.pdf", "type": "document", "id": {"itemId": "1"}},
                    ]},
                    {"type": "choices", "items": [{"label": "Open REQ-12"}]},
                ]
            },
        },
    }
    out = hide_request_numbers(packed)
    assert out["reply"] == "The request is in the Approval stage."
    assert "REQ-12" not in out["chatbot_result"]["conversation"][0]["content"]
    blocks = out["chatbot_result"]["text"]["blocks"]
    assert blocks[0]["text"] == "I found the request and 12 rows."
    assert blocks[1]["items"][0]["title"] == "Accounts Payable request"
    assert blocks[1]["items"][1]["title"] == "INV-2026-6001.pdf"
    # The id used to open the card stays; it is never displayed.
    assert blocks[1]["items"][0]["id"]["requestNo"] == "AP-0042"
    assert blocks[2]["items"][0]["label"] == "Open the request"


def _start(monkeypatch, state=None):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "false")
    agent, store = _agent(ScriptedLLM([]), FakeDispatcher())
    if state:
        asyncio.run(store.save("s-router", tenant_id=TENANT, state=state))
    return agent


def test_file_without_words_asks_what_to_do(monkeypatch):
    agent = _start(monkeypatch)
    out = _turn(
        agent, "(attached a file)", [],
        upload_file={"file_name": "inv.pdf", "content_base64": "JVBERi0=", "content_type": "application/pdf"},
    )
    assert "inv.pdf" in out["reply"] and "What would you like me to do with it" in out["reply"]
    choices = next(b for b in out["chatbot_result"]["text"]["blocks"] if b["type"] == "choices")
    assert [c["label"] for c in choices["items"]][:2] == ["Upload it to a repository", "Start a workflow with it"]


def test_only_one_workflow_is_used_without_asking(monkeypatch):
    agent = _start(monkeypatch)
    out = asyncio.run(
        agent._start_workflow_flow("start a workflow", _ctx(agent), usage=None)
    )
    assert "Which workflow" not in out["reply"]
    assert "Accounts Payable" in out["reply"]


def test_workflow_named_earlier_is_not_asked_again(monkeypatch):
    agent = _start(monkeypatch)
    ctx = _ctx(agent, history=[{"role": "user", "content": "I need to raise something in accounts payable"}])
    sources = [
        {"kind": "workflow", "id": "wf-1", "name": "Accounts Payable"},
        {"kind": "workflow", "id": "wf-2", "name": "Leave Request"},
    ]
    assert agent._remembered_source(ctx, sources, "workflow")["id"] == "wf-1"
    # Nothing named and more than one: the chat has to ask.
    assert agent._remembered_source(_ctx(agent), sources, "workflow") is None


def _ctx(agent, history=None):
    from app.agents.chatbot_agent import _TurnContext

    return _TurnContext(
        session_id="s-router", tenant_id=TENANT, specific_id="", workspace_id="",
        history=history or [], recent_hits=[], upload_file=None, pending_action_id="",
        active=None, state={},
    )


# --- workflow questions from the live chat ------------------------------------------------

def test_how_many_workflows_counts_the_workflows(monkeypatch):
    agent = _start(monkeypatch)
    for text in ("how many workfow out there", "no im aksing aout hoe many workflow is avaiable"):
        out = _turn(agent, text, [])
        assert out["reply"] == "There is 1 workflow: Accounts Payable.", text
        assert "Which workflow" not in out["reply"]


def test_misspelt_workflow_name_inside_a_sentence():
    from app.agents.chatbot_agent import _match_sources

    sources = [
        {"kind": "workflow", "id": "wf-1", "name": "Accounts Payable"},
        {"kind": "workflow", "id": "wf-2", "name": "Document Approval"},
    ]
    found = _match_sources("okay then start the workflow accounst payable", sources, "workflow")
    assert [s["id"] for s in found] == ["wf-1"]
    assert _match_sources("start a workflow", sources, "workflow") == []


def test_upload_my_file_to_workflow_asks_for_the_file_then_starts(monkeypatch):
    agent = _start(monkeypatch)
    asked = _turn(agent, "can you uplaod my file to workflwo", [])
    assert "starts from a file" in asked["reply"] and "Attach it here" in asked["reply"]
    assert "where is the file" not in asked["reply"].lower()
    started = _turn(
        agent, "(attached a file)", [],
        upload_file={"file_name": "inv.pdf", "content_base64": "JVBERi0=", "content_type": "application/pdf"},
    )
    # The fake tenant has one workflow, so it goes straight to it.
    assert "Accounts Payable" in started["reply"]
    assert "What would you like me to do" not in started["reply"]


def test_workflow_without_a_file_asks_for_one_or_the_screen(monkeypatch):
    agent = _start(monkeypatch)
    asked = asyncio.run(agent._start_workflow_flow("i need to start a workflow", _ctx(agent), usage=None))
    assert "starts from a file" in asked["reply"] and "Pick a preview file" in asked["reply"]
    assert "openView" not in asked["chatbot_result"]
    opened = _turn(agent, "Pick a preview file", [])
    assert opened["chatbot_result"]["openView"]["view"] == "newRequest"
    assert "Pick one of the preview files" in opened["reply"]


def _kinds(agent, kinds):
    """The fake tenant's workflows as ticket or form (read-only check, faked here)."""
    async def fake(ctx, workflows):
        return {str(w["id"]): kinds.get(w["name"], "") for w in workflows}
    agent._workflow_kinds = fake


def test_form_workflow_opens_its_form_without_asking_for_a_file(monkeypatch):
    agent = _start(monkeypatch)
    _kinds(agent, {"Accounts Payable": "form"})
    out = asyncio.run(agent._start_workflow_flow("start a workflow", _ctx(agent), usage=None))
    assert "starts from a file" not in out["reply"]
    assert "I'll open its form" in out["reply"] and "attach it and I'll add it" in out["reply"]


def test_file_goes_to_the_only_ticket_workflow():
    from app.agents.chatbot_agent import ChatbotAgent

    agent = ChatbotAgent.__new__(ChatbotAgent)
    agent._workflow_kind_cache = {}

    async def fake(ctx, workflows):
        return {"wf-1": "ticket", "wf-2": "form"}
    agent._workflow_kinds = fake
    sources = [
        {"kind": "workflow", "id": "wf-1", "name": "Accounts Payable"},
        {"kind": "workflow", "id": "wf-2", "name": "Document Approval"},
    ]

    async def run():
        tickets = [s for s in sources if (await agent._workflow_kinds(None, sources)).get(s["id"]) == "ticket"]
        return tickets
    assert [s["name"] for s in asyncio.run(run())] == ["Accounts Payable"]


def test_workflow_kind_reads_the_design():
    from app.chatbot.workflow_kind import workflow_kind

    assert workflow_kind({"ok": True, "workflowJson": '{"blocks":[{"type":"START"},{"type":"AP_AGENT"}]}'}) == "ticket"
    assert workflow_kind({"ok": True, "workflowJson": {"blocks": [{"type": "START"}, {"type": "APPROVAL"}]}}) == "form"
    assert workflow_kind({"ok": False}) == ""


def test_pending_approvals_matches_the_real_stage():
    from app.chatbot.builders import count_reply

    counts = {"ok": True, "inbox": 3, "sent": 1, "completed": 4,
              "stages": [{"name": "AP AGENT 1", "count": 1}, {"name": "Manager Approval", "count": 2},
                         {"name": "Review", "count": 0}]}
    assert count_reply("Accounts Payable", counts, "pending approvals") == (
        "Accounts Payable has 2 tickets in the Manager Approval stage."
    )
    assert count_reply("Accounts Payable", counts, "reviews").startswith("Accounts Payable has 0 tickets in the Review")
    assert "couldn't find a stage" in count_reply("Accounts Payable", counts, "payroll")


def test_ap_agent_stage_is_said_in_plain_words():
    from app.agents.chatbot_agent import _AP_AGENT_STAGE_RE

    assert _AP_AGENT_STAGE_RE.search("AP AGENT 1") and _AP_AGENT_STAGE_RE.search("ap_agent")
    assert not _AP_AGENT_STAGE_RE.search("Manager Approval")
