"""Audit & Logs: Builder runs and the real outbox INSERT (needs AGENT_BUILDER_TEST_DATABASE_URL)."""
import json

import pytest

from app.audit import outbox
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import definition

pytestmark = needs_db

# Same columns as the API's scripts/postgres/CreateAuditOutbox.sql.
_OUTBOX_DDL = """
DROP SCHEMA IF EXISTS activitylog CASCADE;
CREATE SCHEMA activitylog;
CREATE TABLE activitylog."AuditOutbox" (
    "Seq" bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    "Id" uuid NOT NULL DEFAULT gen_random_uuid(),
    "Kind" varchar(16) NOT NULL,
    "CreatedAtUtc" timestamptz NOT NULL DEFAULT clock_timestamp(),
    "Payload" jsonb NOT NULL,
    "ShippedAtUtc" timestamptz NULL,
    "Attempts" integer NOT NULL DEFAULT 0,
    "LastError" text NULL
);
"""


@pytest.fixture
async def with_outbox(pool, monkeypatch):
    await pool.execute(_OUTBOX_DDL)
    monkeypatch.setattr(outbox, "enabled", lambda: True)
    yield pool
    await pool.execute("DROP SCHEMA IF EXISTS activitylog CASCADE")


async def _rows(pool):
    recs = await pool.fetch('SELECT "Kind", "Payload"::text AS p FROM activitylog."AuditOutbox" ORDER BY "Seq"')
    return [(r["Kind"], json.loads(r["p"])) for r in recs]


async def test_real_insert_keeps_id_kind_and_payload(with_outbox):
    row = outbox.event(category="agent", action="agent.run_finished", title="AP Agent finished")
    assert await outbox.add(with_outbox, row)
    rec = await with_outbox.fetchrow('SELECT "Id", "Kind", "CreatedAtUtc", "Payload"::text AS p FROM activitylog."AuditOutbox"')
    # The outbox id becomes the log row id, so the log DB keeps one row even if this is written twice.
    assert rec["Id"] == row.id and rec["Kind"] == "event" and rec["CreatedAtUtc"] == row.created_at
    assert json.loads(rec["p"])["title"] == "AP Agent finished"


async def test_builder_run_writes_start_steps_end_and_event(with_outbox, repo):
    version = await repo.import_definition(definition(agent="audit-me", name="Invoice checker"), created_by="o@example.com",
                                           publish=False)
    run, created = await repo.create_run(version["id"], instance_id="T-42", workflow_id="W-1", correlation_id="c-1")
    assert created
    await repo.add_run_step(run["id"], kind="tool_call", request={"tool": "lookup_po"}, ms=15)
    await repo.finish_run(run["id"], status="review", outcome="Total differs from the PO", tokens_in=10, tokens_out=2,
                          latency_ms=40)

    rows = await _rows(with_outbox)
    assert [k for k, _ in rows] == ["run_start", "step", "run_end", "event"]
    start, step, end, event = (p for _, p in rows)
    assert start["agent"] == "Invoice checker" and start["agent_kind"] == "builder" and start["trigger_type"] == "workflow"
    assert start["subject_type"] == "ticket" and start["subject_id"] == "T-42"
    assert step["name"] == "Tool: lookup_po" and step["seq"] == 1
    assert end["outcome"] == "review" and end["outcome_reason"] == "Total differs from the PO"
    assert end["started_at"] == start["started_at"]
    assert event["title"] == "Invoice checker sent the work for review" and event["run_id"] == run["id"]


async def test_builder_run_without_outbox_table_still_works(pool, repo, monkeypatch):
    await pool.execute("DROP SCHEMA IF EXISTS activitylog CASCADE")
    monkeypatch.setattr(outbox, "enabled", lambda: True)
    version = await repo.import_definition(definition(agent="no-outbox"), created_by="o@example.com", publish=False)
    run, _ = await repo.create_run(version["id"])
    done = await repo.finish_run(run["id"], status="succeeded")
    assert done["status"] == "succeeded"
