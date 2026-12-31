"""A workflow with no folder (Document Approval) gets a dashboard built from its requests."""
from datetime import datetime, timedelta, timezone

import pytest

from app.dashboard import requests_source
from app.dashboard.agent import DashboardAgent

WORKFLOW_ID = "9b128331-a0ad-454f-bc87-bece4aec900f"
NOW = datetime(2026, 12, 30, 12, tzinfo=timezone.utc)


def _record(status, days_ago, *, review=None, has_open=False, completed_after=None, approver=None):
    created = NOW - timedelta(days=days_ago)
    return {
        "reference_number": f"REQ-{days_ago}",
        "status": status,
        "created_at_utc": created,
        "completed_at_utc": created + timedelta(days=completed_after) if completed_after is not None else None,
        "last_review": review,
        "has_open": has_open,
        "open_stage": "First Approver" if has_open else None,
        "approver": approver,
        "submitted_by": "asha@example.com",
    }


RECORDS = [
    _record(3, 10, review="Approve", completed_after=2),
    _record(3, 9, review="Reject", completed_after=4),
    _record(1, 5, has_open=True, approver="Ravi"),
    _record(1, 1, has_open=True),
    _record(5, 2),
]


def _rows():
    return [requests_source.to_row(record, now=NOW) for record in RECORDS]


def test_to_row_reads_the_decision_and_the_wait():
    approved, rejected, old, new, cancelled = _rows()

    assert (approved["status"], approved["days_to_decision"]) == ("Approved", 2)
    assert (rejected["status"], rejected["days_to_decision"]) == ("Rejected", 4)
    assert (old["status"], old["waiting_approver"], old["waiting_over_3_days"]) == ("Waiting", "Ravi", "Yes")
    assert old["waiting_age"] == "4-7 days"
    assert (new["waiting_approver"], new["waiting_over_3_days"]) == ("Unassigned", "No")
    assert cancelled["status"] == "Cancelled"
    assert cancelled["waiting_approver"] is None


def test_a_request_sent_back_after_a_rejection_is_still_waiting():
    row = requests_source.to_row(_record(1, 1, review="Reject", has_open=True), now=NOW)

    assert row["status"] == "Waiting"


def test_table_suffix_refuses_anything_but_a_workflow_id():
    assert requests_source.table_suffix(WORKFLOW_ID) == "9b128331"
    with pytest.raises(ValueError):
        requests_source.table_suffix("x; drop")


class _Store:
    def __init__(self, rows):
        self.rows = rows

    async def resolve_target(self, **_):
        return {
            "tenant_id": "t1",
            "repository_id": None,
            "repository_name": None,
            "workflow_id": WORKFLOW_ID,
            "workflow_name": "Document Approval",
            "schema": "workflow",
            "table": "workflow_instances_9b128331",
            "qualified_table": "workflow.workflow_instances_9b128331",
        }

    async def list_columns(self, **_):
        return list(requests_source.COLUMNS)

    async def fetch_rows(self, **_):
        return self.rows


@pytest.fixture(autouse=True)
def no_insights(monkeypatch):
    async def none(**_):
        return []

    monkeypatch.setattr("app.dashboard.agent.generate_insights", none)


async def _no_model(**_):
    raise AssertionError("a requests dashboard must not ask the model for widgets")


def _job(**extra):
    return {"tenant_id": "t1", "workflow_id": WORKFLOW_ID, **extra}


async def _schema(agent):
    out = await agent.handle(session_id="s", message="Approval dashboard", document_job=_job())
    return out["dashboard_result"]


@pytest.mark.asyncio
async def test_schema_then_data_counts_the_requests():
    agent = DashboardAgent(_Store(_rows()), proposer=_no_model)
    schema = await _schema(agent)
    assert [kpi["id"] for kpi in schema["kpis"]] == [
        "total_requests", "waiting", "approved", "rejected", "avg_days", "waiting_long",
    ]
    schema["kpis"][3]["enabled"] = False  # the user switched one off

    out = await agent.handle(session_id="s", message="apply", document_job=_job(dashboard_json=schema))
    data = out["dashboard_result"]["data"]

    values = {key: value["value"] for key, value in data["kpis"].items()}
    assert values == {"total_requests": 5, "waiting": 2, "approved": 1, "avg_days": 3, "waiting_long": 1}
    assert set(data["charts"]) == {"by_status", "by_month", "waiting_age", "waiting_approver", "by_submitter"}
    assert "Ravi" in out["html"]


@pytest.mark.asyncio
async def test_no_requests_yet_still_renders():
    agent = DashboardAgent(_Store([]), proposer=_no_model)
    schema = await _schema(agent)

    out = await agent.handle(session_id="s", message="apply", document_job=_job(dashboard_json=schema))

    assert out["dashboard_result"]["data"]["kpis"]["total_requests"]["value"] == 0
    assert out["html"]


class _Pool:
    """Records the query. A uuid printed as text is lower case, so the id must be compared as a uuid."""

    async def fetchval(self, *_):
        return True

    async def fetch(self, sql, *args):
        self.sql, self.args = sql, args
        return []


@pytest.mark.asyncio
async def test_requests_are_matched_on_the_tenant_id_as_a_uuid():
    pool = _Pool()

    await requests_source.fetch_requests(pool, tenant_id=WORKFLOW_ID.upper(), suffix="9b128331")

    assert "i.tenant_id = $1::uuid" in pool.sql
    assert pool.args == (WORKFLOW_ID.upper(),)
