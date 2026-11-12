"""Chat-guided Dashboard Designer: suggestions, widget changes, Apply & Preview, Save.

Fakes only: no real LLM, no network, nothing saved.
"""
from __future__ import annotations

from app.chatbot.dashboard_flow import details_from_request, widget_changes
from tests.test_chatbot_router import FakeDispatcher, ScriptedLLM, _agent, _turn

SCHEMA = {
    "sourceName": "Invoices",
    "kpis": [{"id": "total_amount", "label": "Total Amount", "enabled": True}],
    "charts": [
        {"id": "by_vendor", "title": "Amount by Vendor", "enabled": True},
        {"id": "monthly", "title": "Monthly Volume", "enabled": True},
    ],
}


def _start(monkeypatch):
    monkeypatch.setenv("CHATBOT_SEARCH_LLM", "false")
    agent, store = _agent(ScriptedLLM([]), FakeDispatcher())
    # The chat opened the Designer for the Invoices repository.
    import asyncio

    asyncio.run(
        store.save(
            "s-router",
            tenant_id="3ee0e334-ccb9-4dff-968a-9baae71a5231",
            state={"dashboard_wizard": {"step": "generating", "source": "Invoices", "widgets": []}},
        )
    )
    return agent


def _event(agent, name, draft):
    return _turn(agent, f"({name})", [], client_event=name, report_draft=draft)


def test_full_dashboard_flow_from_the_chat(monkeypatch):
    agent = _start(monkeypatch)

    ready = _event(agent, "dashboard_schema_ready", SCHEMA)
    assert "Total Amount" in ready["reply"] and "Apply & Preview" in ready["reply"]

    changed = _turn(agent, "remove monthly volume", [])
    assert changed["chatbot_result"]["dashboardCommand"] == {
        "type": "set_widgets", "enable": [], "disable": ["monthly"],
    }

    applied = _turn(agent, "Apply & Preview", [])
    assert applied["chatbot_result"]["dashboardCommand"] == {"type": "apply"}

    waiting = _turn(agent, "is it ready?", [])
    assert "still building the preview" in waiting["reply"]

    preview = _event(agent, "dashboard_preview_ready", {"sourceName": "Invoices"})
    assert "Shall I save it" in preview["reply"]

    saving = _turn(agent, "Save", [])
    assert saving["chatbot_result"]["dashboardCommand"] == {"type": "save"}

    saved = _event(agent, "dashboard_saved", {"sourceName": "Invoices"})
    assert saved["reply"].startswith("Saved.")


def test_failure_offers_retry_and_retry_resends(monkeypatch):
    agent = _start(monkeypatch)
    _event(agent, "dashboard_schema_ready", SCHEMA)
    _turn(agent, "apply", [])
    failed = _event(agent, "dashboard_preview_failed", {"error": "timeout", "sourceName": "Invoices"})
    assert "Nothing was saved" in failed["reply"]
    retried = _turn(agent, "Retry", [])
    assert retried["chatbot_result"]["dashboardCommand"] == {"type": "apply"}


def test_workflow_without_repository_gets_a_clear_answer(monkeypatch):
    agent = _start(monkeypatch)
    out = _event(
        agent,
        "dashboard_schema_failed",
        {"error": "payload.repository_id was not found in this tenant.", "sourceName": "Document Approval"},
    )
    assert "no repository linked" in out["reply"]


def test_cancel_stops_the_designer(monkeypatch):
    agent = _start(monkeypatch)
    _event(agent, "dashboard_schema_ready", SCHEMA)
    out = _turn(agent, "cancel", [])
    assert out["chatbot_result"]["dashboardCommand"] == {"type": "cancel"}
    assert "Nothing was saved" in out["reply"]


def test_widget_changes_and_details():
    widgets = [
        {"id": "a", "label": "Total Amount", "kind": "kpi", "enabled": True},
        {"id": "b", "label": "Amount by Vendor", "kind": "chart", "enabled": True},
        {"id": "c", "label": "Monthly Volume", "kind": "chart", "enabled": True},
    ]
    assert widget_changes("only keep amount by vendor", widgets)[:2] == (["b"], ["a", "c"])
    assert widget_changes("remove monthly volume and add total amount", widgets)[:2] == (["a"], ["c"])
    assert details_from_request(
        "build a dashboard for Accounts Payable showing invoice count and total amount by supplier"
    ) == "invoice count and total amount by supplier"
    assert details_from_request("create a dashboard") == ""
