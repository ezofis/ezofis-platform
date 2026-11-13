"""Manual and Auto mode: Manual asks before each step, Auto runs the steps itself.

Fakes only: no real LLM, no network, nothing saved.
"""
from __future__ import annotations

import asyncio

from app.chatbot import run_mode as modes
from tests.test_chatbot_router import TENANT, FakeDispatcher, ScriptedLLM, _agent, _turn

SCHEMA = {
    "sourceName": "Invoices",
    "kpis": [{"id": "total_amount", "label": "Total Amount", "enabled": True}],
    "charts": [{"id": "by_vendor", "title": "Amount by Vendor", "enabled": True}],
}
REPORT_DRAFT = {
    "name": "Invoices last month",
    "rowCount": 12,
    "columns": [
        {"key": "vendor", "label": "Vendor", "selected": True},
        {"key": "amount", "label": "Amount", "selected": True},
        {"key": "status", "label": "Status", "selected": False},
    ],
    "filters": [],
}
WORKFLOW = {"id": "wf-1", "name": "Accounts Payable", "kind": "workflow"}


def _start(monkeypatch, state: dict):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "false")
    agent, store = _agent(ScriptedLLM([]), FakeDispatcher())
    asyncio.run(store.save("s-router", tenant_id=TENANT, state=state))
    return agent, store


def _event(agent, name, draft, **job):
    return _turn(agent, f"({name})", [], client_event=name, report_draft=draft, **job)


# --- reading the mode from what the user types --------------------------------------------


def test_typed_switches():
    for text in ("just do it", "don't ask me", "do it without asking", "switch to auto mode",
                 "no need to confirm", "go ahead and do everything"):
        assert modes.mode_from_text(text) == modes.AUTO, text
    for text in ("ask me first", "step by step please", "switch to manual mode",
                 "confirm with me", "stop auto mode"):
        assert modes.mode_from_text(text) == modes.MANUAL, text
    for text in ("find the apex invoice", "how many invoices are automatically matched", "what's the total"):
        assert modes.mode_from_text(text) == "", text


def test_only_switch_and_resolve():
    assert modes.only_switch("switch to auto mode please")
    assert modes.only_switch("just do it")
    assert not modes.only_switch("upload this to accounts payable, don't ask me")
    assert modes.resolve("hello", "auto", "manual") == ("auto", False)
    assert modes.resolve("hello", None, "auto") == ("auto", False)
    assert modes.resolve("hello", None, None) == ("manual", False)
    assert modes.resolve("ask me first", "auto", "auto") == ("manual", True)


def test_typed_switch_is_remembered_and_returned(monkeypatch):
    agent, _ = _start(monkeypatch, {})
    out = _turn(agent, "switch to auto mode", [])
    assert "Auto mode is on" in out["reply"]
    assert out["chatbot_result"]["runMode"] == "auto"
    later = _turn(agent, "switch to manual mode", [])
    assert later["chatbot_result"]["runMode"] == "manual"
    assert "Manual mode is on" in later["reply"]


# --- dashboard ------------------------------------------------------------------------------


def test_manual_dashboard_still_asks(monkeypatch):
    agent, _ = _start(monkeypatch, {"dashboard_wizard": {"step": "generating", "source": "Invoices", "widgets": []}})
    ready = _event(agent, "dashboard_schema_ready", SCHEMA)
    assert "dashboardCommand" not in ready["chatbot_result"]
    assert ready["chatbot_result"]["runMode"] == "manual"


def test_auto_dashboard_previews_then_saves(monkeypatch):
    agent, _ = _start(monkeypatch, {"dashboard_wizard": {"step": "generating", "source": "Invoices", "widgets": []}})
    ready = _event(agent, "dashboard_schema_ready", SCHEMA, run_mode="auto")
    assert ready["chatbot_result"]["dashboardCommand"] == {"type": "apply"}
    assert "Total Amount" in ready["reply"]
    preview = _event(agent, "dashboard_preview_ready", {"sourceName": "Invoices"}, run_mode="auto")
    assert preview["chatbot_result"]["dashboardCommand"] == {"type": "save"}
    saved = _event(agent, "dashboard_saved", {"sourceName": "Invoices"}, run_mode="auto")
    assert saved["reply"].startswith("Saved.")


def test_just_do_it_while_dashboard_waits(monkeypatch):
    agent, _ = _start(monkeypatch, {"dashboard_wizard": {"step": "generating", "source": "Invoices", "widgets": []}})
    _event(agent, "dashboard_schema_ready", SCHEMA)
    out = _turn(agent, "just do it", [])
    assert out["chatbot_result"]["dashboardCommand"] == {"type": "apply"}
    assert out["reply"].startswith("Okay, Auto mode is on.")
    assert out["chatbot_result"]["runMode"] == "auto"


# --- workflow start ---------------------------------------------------------------------------


def test_auto_workflow_opens_and_submits(monkeypatch):
    agent, _ = _start(monkeypatch, {"workflow_flow": {"step": "confirm", "workflow": WORKFLOW, "file_name": "inv.pdf"}})
    opened = _turn(agent, "don't ask me", [])
    assert opened["chatbot_result"]["openView"]["view"] == "newRequest"
    form = _event(
        agent, "request_form_ready",
        {"workflowName": "Accounts Payable", "fields": [{"key": "f1", "label": "Vendor", "value": "APEX Ltd"}]},
        run_mode="auto",
    )
    assert form["chatbot_result"]["uploadCommand"] == {"type": "submit"}
    blocks = form["chatbot_result"]["text"]["blocks"]
    assert not any(b.get("type") == "choices" for b in blocks)


def test_auto_workflow_asks_for_missing_then_submits(monkeypatch):
    agent, _ = _start(monkeypatch, {"workflow_flow": {"step": "fields", "workflow": WORKFLOW,
                                                      "fields": [{"key": "f2", "label": "Amount", "value": ""}]}})
    failed = _event(agent, "request_submit_failed", {"missing": ["Amount"], "workflowName": "Accounts Payable"},
                    run_mode="auto")
    assert "still needs: Amount" in failed["reply"]
    filled = _turn(agent, "Amount is 1200", [], run_mode="auto")
    command = filled["chatbot_result"]["uploadCommand"]
    assert command["type"] == "set_fields" and command["then"] == "submit"


def test_manual_workflow_still_confirms(monkeypatch):
    agent, _ = _start(monkeypatch, {"workflow_flow": {"step": "fields", "workflow": WORKFLOW, "fields": []}})
    form = _event(agent, "request_form_ready",
                  {"workflowName": "Accounts Payable", "fields": [{"key": "f1", "label": "Vendor", "value": "APEX"}]})
    assert "uploadCommand" not in form["chatbot_result"]


# --- upload ----------------------------------------------------------------------------------


def test_auto_upload_proceeds_and_indexes(monkeypatch):
    agent, _ = _start(monkeypatch, {"upload_flow": {"step": "open", "file_name": "inv.pdf"}})
    classified = _event(agent, "upload_classified",
                        {"fileName": "inv.pdf", "repositoryName": "Invoices", "documentType": "Invoice",
                         "suggestions": [
                             {"repositoryId": "r-1", "repositoryName": "Invoices", "confidence": 92},
                             {"repositoryId": "r-2", "repositoryName": "Accounts Payable", "confidence": 71},
                         ]},
                        run_mode="auto")
    # Auto mode still asks where the file goes: the suggested and the relevant repository.
    assert "uploadCommand" not in classified["chatbot_result"]
    assert "Suggested: Invoices (92% match)" in classified["reply"]
    assert "Relevant: Accounts Payable (71% match)" in classified["reply"]
    labels = [i["label"] for b in classified["chatbot_result"]["text"]["blocks"] if b.get("type") == "choices"
              for i in b["items"]]
    assert labels[:2] == ["Invoices", "Accounts Payable"]
    picked = _turn(agent, "Accounts Payable", [], run_mode="auto")
    assert picked["chatbot_result"]["uploadCommand"] == {"type": "proceed", "repositoryId": "r-2"}
    ready = _event(agent, "upload_fields_ready",
                   {"fileName": "inv.pdf", "repositoryName": "Invoices",
                    "fields": [{"key": "v", "label": "Vendor", "value": "APEX", "required": True}]},
                   run_mode="auto")
    assert ready["chatbot_result"]["uploadCommand"] == {"type": "index"}


def test_auto_upload_stops_for_a_missing_required_field(monkeypatch):
    agent, _ = _start(monkeypatch, {"upload_flow": {"step": "open", "file_name": "inv.pdf"}})
    ready = _event(agent, "upload_fields_ready",
                   {"fileName": "inv.pdf", "repositoryName": "Invoices",
                    "fields": [{"key": "v", "label": "Vendor", "value": "", "required": True}]},
                   run_mode="auto")
    assert "uploadCommand" not in ready["chatbot_result"]
    assert "Vendor" in ready["reply"]
    filled = _turn(agent, "Vendor is APEX Ltd", [], run_mode="auto")
    command = filled["chatbot_result"]["uploadCommand"]
    assert command["type"] == "set_fields" and command["then"] == "index"


# --- report ----------------------------------------------------------------------------------


def test_auto_report_saves_as_draft(monkeypatch):
    agent, _ = _start(monkeypatch, {"report_wizard": {"step": "generating", "source": "Invoices",
                                                      "request": "invoices from last month"}})
    ready = _event(agent, "report_ready", REPORT_DRAFT, run_mode="auto")
    assert ready["chatbot_result"]["reportBuilder"] == {"step": "schedule", "save": "Draft"}
    assert "Invoices last month" in ready["reply"]


def test_auto_report_publishes_when_asked(monkeypatch):
    agent, _ = _start(monkeypatch, {"report_wizard": {"step": "generating", "source": "Invoices",
                                                      "request": "publish a report of invoices"}})
    ready = _event(agent, "report_ready", REPORT_DRAFT, run_mode="auto")
    assert ready["chatbot_result"]["reportBuilder"]["save"] == "Published"


def test_manual_report_still_asks_the_name(monkeypatch):
    agent, _ = _start(monkeypatch, {"report_wizard": {"step": "generating", "source": "Invoices"}})
    ready = _event(agent, "report_ready", REPORT_DRAFT)
    assert "What should we call it" in ready["reply"]


# --- drafted actions -----------------------------------------------------------------------


def test_auto_confirm_only_for_safe_actions(monkeypatch):
    agent, _ = _start(monkeypatch, {})

    def fake_turn(tool):
        async def run(**kwargs):
            kwargs["document_job"]["_run_mode"] = "auto"
            return {"reply": "", "chatbot_result": {"pending_action": {"tool_name": tool}}}
        return run

    monkeypatch.setattr(agent, "_handle_turn", fake_turn("chatbot_upload_repository_file"))
    assert _turn(agent, "x", [])["chatbot_result"]["autoConfirm"] is True
    monkeypatch.setattr(agent, "_handle_turn", fake_turn("chatbot_create_user"))
    assert "autoConfirm" not in _turn(agent, "x", [])["chatbot_result"]


def test_manual_upload_shows_suggested_and_relevant(monkeypatch):
    agent, _ = _start(monkeypatch, {"upload_flow": {"step": "open", "file_name": "inv.pdf"}})
    classified = _event(agent, "upload_classified",
                        {"fileName": "inv.pdf", "repositoryName": "Invoices",
                         "suggestions": [
                             {"repositoryId": "r-1", "repositoryName": "Invoices", "confidence": 92},
                             {"repositoryId": "r-2", "repositoryName": "Accounts Payable", "confidence": 71},
                         ]})
    assert "uploadCommand" not in classified["chatbot_result"]
    picked = _turn(agent, "yes", [])
    assert picked["chatbot_result"]["uploadCommand"] == {"type": "proceed", "repositoryId": "r-1"}


def test_catalog_sources_lists_each_name_once():
    from app.agents.chatbot_agent import _catalog_sources

    hits = [
        {"type": "repository", "id": {"repositoryId": "a"}, "name": "Legal Contracts"},
        {"type": "repository", "id": {"repositoryId": "b"}, "name": "Legal  contracts"},
        {"type": "repository", "id": {"repositoryId": "c"}, "name": "HR Records"},
    ]
    assert [s["name"] for s in _catalog_sources(hits)] == ["Legal Contracts", "HR Records"]


def test_file_request_and_bare_name_are_searches():
    from app.agents.chatbot_agent import _file_search_query, _is_bare_name

    assert _file_search_query("i need a file with Laptop Hardware Accessories Bundle", has_attachment=False) \
        == "Laptop Hardware Accessories Bundle"
    assert _file_search_query("find the document about APEX", has_attachment=False) == "APEX"
    assert _file_search_query("i need a file with X", has_attachment=True) == ""
    # A data question about records is not a file search.
    assert _file_search_query("show records for Apex above 5000", has_attachment=False) == ""
    assert _is_bare_name("Laptop Hardware Accessories Bundle")
    assert not _is_bare_name("upload this to Accounts Payable")
    assert not _is_bare_name("start the AP workflow")
    assert not _is_bare_name("hello there")
