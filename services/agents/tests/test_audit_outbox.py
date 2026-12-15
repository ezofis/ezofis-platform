"""Audit & Logs: agent runs, steps and events written to the tenant's activitylog."AuditOutbox" (no real DB)."""
import json
import uuid
from datetime import datetime, timezone

import pytest

from app.ap_skills import audit_trail
from app.audit import outbox
from app.control import agent_request_log as log

TENANT = "74fcf357-5fc9-49a4-816e-2df7dc5bd9cb"


class FakePool:
    def __init__(self, fail_with: Exception | None = None):
        self.statements: list[tuple[str, tuple]] = []
        self.fail_with = fail_with

    async def execute(self, statement, *args):
        if self.fail_with is not None and "AuditOutbox" in statement:
            raise self.fail_with
        self.statements.append((statement, args))


class FakeTenantPools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


def _outbox_rows(pool):
    """(kind, payload) of every row inserted into the outbox."""
    rows = []
    for stmt, args in pool.statements:
        if "AuditOutbox" in stmt:
            ids, kinds, times, payloads = args
            rows.extend((k, json.loads(p)) for k, p in zip(kinds, payloads))
    return rows


@pytest.fixture
def enabled(monkeypatch):
    monkeypatch.setattr(outbox, "enabled", lambda: True)


@pytest.fixture
def writer():
    pool = FakePool()
    log.configure(log.AgentRequestLogWriter(FakeTenantPools(pool)))
    yield pool
    log.configure(None)


# ---------------------------------------------------------------- row builders


def test_run_end_keeps_the_run_key_and_drops_unknown_outcomes():
    started = datetime(2026, 12, 14, 10, 0, tzinfo=timezone.utc)
    run_id = uuid.uuid4()
    row = outbox.run_end(run_id=run_id, agent="AP Agent", started_at=started, outcome="weird", duration_ms=5)
    assert row.kind == outbox.RUN_END
    assert row.payload["run_id"] == str(run_id)
    assert row.payload["started_at"] == started.isoformat()
    assert row.payload["outcome"] == "finished"
    assert "outcome_reason" not in row.payload  # empty values are left out


def test_evidence_that_is_too_large_is_replaced_by_a_note():
    row = outbox.step(run_id=uuid.uuid4(), agent="AP Agent", seq=1, name="Read invoice", evidence={"text": "x" * 20000})
    assert row.payload["evidence"]["note"] == "Evidence too large to keep"


def test_times_given_as_text_are_read():
    row = outbox.event(category="agent", action="a", title="t", created_at="2026-12-14T10:00:00Z")
    assert row.created_at == datetime(2026, 12, 14, 10, 0, tzinfo=timezone.utc)


def test_agent_names_people_see():
    assert outbox.agent_display_name("ap") == "AP Agent"
    assert outbox.agent_display_name("report_agent") == "Report Agent"
    assert outbox.agent_display_name("quote_estimator") == "Quote Estimator"
    assert outbox.agent_display_name(None) == "Agent"


async def test_add_many_writes_one_insert():
    pool = FakePool()
    rows = [outbox.event(category="agent", action="a", title="t"), outbox.event(category="agent", action="b", title="u")]
    assert await outbox.add_many(pool, rows) is True
    assert len(pool.statements) == 1
    assert [p["action"] for _, p in _outbox_rows(pool)] == ["a", "b"]


async def test_missing_outbox_table_never_raises():
    class UndefinedTableError(Exception):
        pass

    assert await outbox.add(FakePool(UndefinedTableError()), outbox.event(category="agent", action="a", title="t")) is False
    assert await outbox.add(FakePool(RuntimeError("down")), outbox.event(category="agent", action="a", title="t")) is False


def test_disabled_by_default():
    from app.config import Settings

    assert Settings().audit_log_enabled is False


# ---------------------------------------------------------------- agent runs (agent_request_log)


async def test_finished_run_writes_run_steps_and_event(writer, enabled):
    run, token = log.start("chat", tenant_id=TENANT, correlation_id="corr-1")
    log.audit_run_id("8f1f2b6e-3f53-4a3c-9a43-2d5f3f8e0c11")
    log.audit_subject("invoice", "INV-1", "INV-1 from Acme")
    log.audit_step("Read invoice", "done", summary="Read the invoice (4 key fields found)")
    log.audit_step("Match to PO", "review", summary="Not matched: Price 3.3% above PO", evidence={"tolerance_pct": 2})
    log.audit_outcome("review", "Price 3.3% above PO")
    run.record_call(model="azure/gpt-4.1-mini", api_base=None,
                    usage={"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120}, response=None)
    await log.finish(run, token, status="Success", agent_name="ap")

    rows = _outbox_rows(writer)
    kinds = [k for k, _ in rows]
    assert kinds == ["step", "step", "run_end", "event"]
    end = rows[2][1]
    assert end["run_id"] == "8f1f2b6e-3f53-4a3c-9a43-2d5f3f8e0c11"
    assert end["agent"] == "AP Agent"
    assert end["outcome"] == "review"
    assert end["outcome_reason"] == "Price 3.3% above PO"
    assert end["steps"] == 2
    assert end["input_tokens"] == 100
    assert end["model"] == "gpt-4.1-mini"
    assert end["subject_id"] == "INV-1"
    step = rows[1][1]
    assert step["seq"] == 2 and step["status"] == "review" and step["evidence"] == {"tolerance_pct": 2}
    event = rows[3][1]
    assert event["title"] == "AP Agent sent INV-1 from Acme for review: Price 3.3% above PO"
    assert event["result"] == "review"
    assert event["run_id"] == end["run_id"]
    assert event["correlation_id"] == "corr-1"
    # The request log row is still written.
    assert any("INSERT INTO ai.agent_request_logs" in stmt for stmt, _ in writer.statements)


async def test_failed_run_and_steps_from_llm_calls(writer, enabled):
    run, token = log.start("report-agent", agent_name="report_agent", tenant_id=TENANT)
    with log.step("planner"):
        run.record_call(model="gpt-4.1", api_base=None,
                        usage={"prompt_tokens": 50, "completion_tokens": 5, "total_tokens": 55}, response=None)
    await log.finish(run, token, status="Failed", error_type="TimeoutError")

    rows = _outbox_rows(writer)
    step = next(p for k, p in rows if k == "step")
    assert step["name"] == "planner" and step["input_tokens"] == 50
    end = next(p for k, p in rows if k == "run_end")
    assert end["outcome"] == "failed" and end["error_code"] == "TimeoutError"
    event = next(p for k, p in rows if k == "event")
    assert event["title"].startswith("Report Agent failed")
    assert event["severity"] == "warning"


async def test_nothing_written_when_off_or_handled_elsewhere(writer, monkeypatch, enabled):
    run, token = log.start("chat", tenant_id=TENANT)
    run.audit_handled = True
    await log.finish(run, token, status="Success")
    assert _outbox_rows(writer) == []

    monkeypatch.setattr(outbox, "enabled", lambda: False)
    run, token = log.start("chat", tenant_id=TENANT)
    await log.finish(run, token, status="Success")
    assert _outbox_rows(writer) == []


async def test_outbox_failure_still_writes_the_request_log(enabled):
    class UndefinedTableError(Exception):
        pass

    pool = FakePool(UndefinedTableError())
    log.configure(log.AgentRequestLogWriter(FakeTenantPools(pool)))
    try:
        run, token = log.start("chat", tenant_id=TENANT)
        await log.finish(run, token, status="Success")
    finally:
        log.configure(None)
    assert any("INSERT INTO ai.agent_request_logs" in stmt for stmt, _ in pool.statements)


# ---------------------------------------------------------------- AP Agent steps


def test_ap_step_summaries_and_evidence():
    step = audit_trail.step_from_artifact("po_match", {
        "decision": "PARTIALLY_MATCHED", "reason": "Price 3.3% above PO", "price_tolerance_pct": 2,
        "lines": [{"big": "data"}], "invoice": {"text": "never kept"},
    })
    assert step == {
        "name": "Match to PO", "status": "review", "summary": "Partially matched: Price 3.3% above PO",
        "evidence": {"decision": "PARTIALLY_MATCHED", "reason": "Price 3.3% above PO", "price_tolerance_pct": 2},
    }
    assert audit_trail.step_from_artifact("workflow_move_next", {"skipped": True})["status"] == "skipped"
    assert audit_trail.step_from_artifact("workflow_move_next", {"ok": False})["status"] == "failed"
    read = audit_trail.step_from_artifact("extract_invoice", {"invoice": {}, "data_quality": {"fields_found": 4}})
    assert read["summary"] == "Read the invoice (4 key fields found)"


def test_ap_run_outcome():
    assert audit_trail.run_outcome({}, "MATCHED", False) == ("finished", None)
    assert audit_trail.run_outcome({"reason": "No PO"}, "NOT_MATCHED", False) == ("review", "No PO")
    assert audit_trail.run_outcome({}, "MATCHED", True)[0] == "failed"
