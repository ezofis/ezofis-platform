"""Agent Activity report: agents made in Agent Builder (agents.run) are listed next to the built-in agents."""

from __future__ import annotations

import asyncio
import uuid
from datetime import date, datetime, timezone

from app.report_agent_v2.domain import system_reports as sr

WF = uuid.UUID("61639e85-3539-4b7e-9e36-75c7ce33e183")
TENANT = uuid.UUID("b843b988-0000-4000-8000-000000000001")

LOGS = {"tenant_id", "workflow_id", "instance_id", "agent_name", "started_at_utc"}
RUN = {"tenant_id", "agent_version_id", "workflow_id", "instance_id", "status", "started_at", "finished_at", "error"}


def _ctx() -> sr._Ctx:
    now = datetime(2026, 12, 11, tzinfo=timezone.utc)
    return sr._Ctx(conn=None, tenant_id=TENANT, since=now, until=now, as_of=date(2026, 12, 11), limit=500,
                   params={}, workflow_id=WF)


def _build(monkeypatch, tables: dict[tuple[str, str], set[str]]):
    async def columns(_conn, schema, table):
        return tables.get((schema, table), set())

    monkeypatch.setattr(sr, "_columns", columns)
    ctx = _ctx()
    query, notes = asyncio.run(sr._workflow_agent_activity(ctx))
    return query.as_string(None), notes, ctx.params


def test_builder_runs_are_included(monkeypatch):
    text, notes, params = _build(monkeypatch, {
        ("ai", "agent_request_logs"): LOGS,
        ("agents", "run"): RUN,
        ("agents", "agent_version"): {"id", "agent_id"},
        ("agents", "agent"): {"id", "name"},
    })
    assert notes == []
    assert "ai.agent_request_logs" in text and "agents.run" in text and "UNION ALL" in text
    assert "'Needs review'" in text  # Agent Builder statuses get the report's labels
    assert str(WF) in params.values() and str(TENANT) in params.values()


def test_only_builder_runs(monkeypatch):
    text, notes, _ = _build(monkeypatch, {
        ("agents", "run"): RUN,
        ("agents", "agent_version"): {"id", "agent_id"},
        ("agents", "agent"): {"id", "name"},
    })
    assert notes == []
    assert "agents.run" in text and "ai.agent_request_logs" not in text


def test_builder_tables_not_readable_keeps_built_in_agents(monkeypatch):
    text, notes, _ = _build(monkeypatch, {("ai", "agent_request_logs"): LOGS})
    assert notes == []
    assert "ai.agent_request_logs" in text and "agents.run" not in text


def test_no_agent_tables(monkeypatch):
    _, notes, _ = _build(monkeypatch, {})
    assert notes == ["No AI agent activity has been recorded yet."]
