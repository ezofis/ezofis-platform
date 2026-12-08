"""SLA columns (workflow.sla_timers) in Report Agent v2: catalog fields and compiled SQL."""
import uuid

from app.report_agent_v2.agents.definition_agent import with_ticket_columns
from app.report_agent_v2.domain import source_catalog
from app.report_agent_v2.domain.compiler import compile_spec
from app.report_agent_v2.domain.source_catalog import SLA_FIELDS, FieldDef, SourceCatalog
from app.report_agent_v2.domain.spec import ReportSpec

TIMER_COLUMNS = {c: "text" for c in ("id", "workflow_instance_id", "scope", "status", "outcome", "due_at_utc",
                                     "processed_at_utc", "snapshot_json", "rule_id", "created_at_utc",
                                     "transaction_id")}
OUTBOX_COLUMNS = {"timer_id": "bigint", "status": "integer", "address": "text"}


def _workflow(process_form: bool = True) -> SourceCatalog:
    c = SourceCatalog(
        source_type="Workflow", source_id=uuid.uuid4(), source_name="Vessel Call", items_schema="dbo",
        items_table="ezfb_8aaadcde_items", items_columns={"item_id": "uuid", "Vessel": "text"},
    )
    if process_form:
        c.process_form_table = "process_form_8aaadcde"
        c.process_form_columns = {"form_entry_id": "uuid", "workflow_instance_id": "uuid"}
        c.transaction_table = "transaction_8aaadcde"
        c.transaction_columns = {"id": "integer", "stage_name": "text"}
    c.fields["vessel"] = FieldDef("vessel", "Vessel", "form", "text", "e", column="Vessel", pg_type="text")
    return c


def _spec(*refs: str) -> ReportSpec:
    return ReportSpec.model_validate(
        {"title": "t", "description": "d", "columns": [{"ref": r, "label": r} for r in refs]}
    )


async def _with_sla(catalog: SourceCatalog, monkeypatch, timers=TIMER_COLUMNS, outbox=OUTBOX_COLUMNS) -> SourceCatalog:
    async def fake_columns(conn, schema, table):
        return dict({("workflow", "sla_timers"): timers,
                     ("workflow", "sla_notification_outbox"): outbox}.get((schema, table), {}))

    monkeypatch.setattr(source_catalog, "_columns", fake_columns)
    await source_catalog._add_sla_fields(None, catalog)
    return catalog


async def test_sla_fields_are_offered_when_the_timers_table_exists(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch)
    assert c.has_sla and c.has_sla_breached_on and c.has_sla_outbox and c.has_sla_snapshot
    labels = [c.fields[fid].label for fid, *_ in SLA_FIELDS]
    assert labels == ["SLA", "SLA Type", "SLA Status", "SLA Due At"]
    offered = [f["label"] for f in c.llm_view() if f["id"].startswith("sys.sla_")]
    assert offered == ["SLA", "SLA Type", "SLA Stage", "SLA Status", "SLA Due At", "SLA Started At",
                       "SLA Breached On", "SLA Notified To"]


async def test_no_sla_fields_without_timers_or_process_form(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch, timers={})
    assert not c.has_sla and not any(fid.startswith("sys.sla_") for fid in c.fields)
    c = await _with_sla(_workflow(process_form=False), monkeypatch)
    assert not c.has_sla


async def test_optional_sla_columns_follow_the_schema(monkeypatch):
    timers = {k: v for k, v in TIMER_COLUMNS.items() if k not in ("processed_at_utc", "transaction_id")}
    c = await _with_sla(_workflow(), monkeypatch, timers=timers, outbox={})
    assert not {"sys.sla_breached_on", "sys.sla_notified", "sys.sla_stage"} & c.fields.keys()


async def test_sla_report_lists_each_sla_entry(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch)
    spec = _spec("vessel", "sys.sla_name", "sys.sla_type", "sys.sla_stage", "sys.sla_status", "sys.sla_due",
                 "sys.sla_notified")
    text = compile_spec(spec, c, max_rows=100).query.as_string(None)
    # One row per timer (each response / resolution rule), not one summary per request.
    assert "LEFT JOIN workflow.sla_timers sl ON sl.workflow_instance_id = pf.workflow_instance_id" in text
    assert "LATERAL" not in text and "GROUP BY" not in text
    assert "sl.due_at_utc" in text and "WHEN 1 THEN 'Breached'" in text
    assert "\"workflow\".\"transaction_8aaadcde\" x WHERE x.id = sl.transaction_id" in text
    assert "o.timer_id = sl.id" in text  # the emails this entry was sent to
    assert "'Response SLA'" in text  # no rule names read: the scope names the SLA


async def test_sla_names_come_from_the_workflow_rules(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch)
    c.sla_rule_names = {"r1": "Solution level1"}
    compiled = compile_spec(_spec("sys.sla_name"), c, max_rows=100)
    text = compiled.query.as_string(None)
    assert "(VALUES" in text and "'SLA (rule removed)'" in text
    assert "Solution level1" in compiled.params.values()  # rule names are bind parameters


def test_rule_names_are_read_from_workflow_and_stage_settings():
    # Saved with the designer's "SlaSettings" casing; ids can be numbers.
    doc = {"workflowJson": '{"settings": {"SlaSettings": {"rules": [{"id": "w1", "name": "Resolve"}]}}, '
                           '"blocks": [{"settings": {"slaSettings": {"Rules": [{"Id": "s1", "Name": "Solution level1"}, '
                           '{"id": 7}]}}}]}'}
    assert source_catalog.sla_rule_names_from_workflow(doc) == {"w1": "Resolve", "s1": "Solution level1"}


async def test_ai_columns_are_not_added_to_sla_reports(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch)
    for fid, label in (("sys.ai_agent", "AI Agent"), ("sys.ai_model", "AI Model")):
        c.fields[fid] = FieldDef(fid, label, "system", "text", "al", system=fid[4:])
    refs = [col.ref for col in with_ticket_columns(_spec("sys.sla_status"), c).columns]
    assert not any(r.startswith("sys.ai_") for r in refs)
    assert "sys.ai_agent" in [col.ref for col in with_ticket_columns(_spec("vessel"), c).columns]


async def test_sla_columns_are_not_defaults(monkeypatch):
    c = await _with_sla(_workflow(), monkeypatch)
    spec = with_ticket_columns(_spec("vessel"), c)
    assert not any(col.ref.startswith("sys.sla_") for col in spec.columns)
    assert "sla_timers" not in compile_spec(spec, c, max_rows=100).query.as_string(None)
