"""``find_record`` on a master read from a connected system (QuickBooks, ...) through the API's record sources.

The connection is a fake lookup (``ToolServices.connector_records``): no database, no network, no LLM. Data is invented."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from app.agent_builder.connections import ezofis_connector_records
from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, validate_overrides
from app.agent_builder.tools import ToolContext, registry_for
from app.agent_builder.tools.services import ToolServices
from tests.agent_builder.runner_support import definition

TENANT = "11111111-2222-3333-4444-555555555555"
CONN = "0e0e0e0e-1111-2222-3333-444444444444"
PO_FORM = "a1b2c3d4-0000-0000-0000-000000000001"
TOOLS = ["submit_output", "find_record"]

PO = {
    "PO Number": "1001", "Supplier": "Acme Supplies", "Vendor Code": "56", "PO Amount": 125.5, "Currency": "USD",
    "PO Line Item": [{"Line": 1, "Part Number": "BOLT-10", "Description": "Bolts", "Quantity": 10, "Unit Cost": 12.55, "Extended": 125.5}],
}


class FakeConnection:
    def __init__(self, answer=None):
        self.calls = []
        self.answer = answer

    async def __call__(self, **kw):
        self.calls.append(kw)
        if self.answer is not None:
            return self.answer
        found = kw["value"] == "1001"
        return {"entity": kw["entity"], "found": found, "count": int(found), "records": [dict(PO)] if found else []}


def master(**extra):
    return {"name": "po_master", "entity": "purchase_order", "connector_id": CONN, "key_fields": ["PO Number"], **extra}


def make_ctx(records=None, connection=None, tenant=TENANT):
    d = definition_from_dict(definition(tools=TOOLS, records=records or [master()]))
    services = ToolServices(tenant_id=tenant, connector_records=connection)
    return ToolContext(repo=SimpleNamespace(tenant_id=tenant), agent_id="agent-1", definition=d, output_schema=d.output.json_schema,
                       services=services)


async def call(ctx, **args):
    return await registry_for(TOOLS).execute("find_record", json.dumps(args), ctx)


# ------------------------------------------------------------------ the tool
async def test_reads_a_po_from_the_connection_with_the_standard_field_names():
    conn = FakeConnection()
    res = await call(make_ctx(connection=conn), source="po_master", match={"po_number": " 1001 "}, limit=3)
    assert res.ok, res.content
    assert res.content["found"] is True and res.content["count"] == 1 and res.content["more"] is False
    rec = res.content["records"][0]
    assert rec["Supplier"] == "Acme Supplies" and rec["PO Line Item"][0]["Unit Cost"] == 12.55
    assert conn.calls == [{"tenant_id": TENANT, "connector_id": CONN, "entity": "purchase_order", "key_field": "PO Number",
                           "value": "1001", "limit": 3}]


async def test_not_found_is_an_answer_not_an_error():
    res = await call(make_ctx(connection=FakeConnection()), source="po_master", match={"PO Number": "9999"})
    assert res.ok and res.content["found"] is False and res.content["records"] == []


async def test_only_the_listed_fields_are_returned():
    ctx = make_ctx(records=[master(fields=["PO Number", "Supplier", "PO Line Item"])], connection=FakeConnection())
    res = await call(ctx, source="po_master", match={"PO Number": "1001"})
    assert set(res.content["records"][0]) == {"PO Number", "Supplier", "PO Line Item"}


async def test_one_match_field_from_the_key_fields_only():
    conn = FakeConnection()
    ctx = make_ctx(connection=conn)
    two = await call(ctx, source="po_master", match={"PO Number": "1001", "Supplier": "Acme"})
    assert not two.ok and "exactly one field" in two.content["error"]
    other = await call(ctx, source="po_master", match={"Supplier": "Acme"})
    assert not other.ok and "searched only by" in other.content["error"]
    assert conn.calls == []


async def test_without_key_fields_the_field_goes_to_the_api_as_written():
    conn = FakeConnection()
    ctx = make_ctx(records=[{"name": "po_master", "entity": "purchase_order", "connector_id": CONN}], connection=conn)
    await call(ctx, source="po_master", match={"PO Number": "1001"})
    assert conn.calls[0]["key_field"] == "PO Number"


async def test_an_api_error_reaches_the_model_as_a_tool_error():
    conn = FakeConnection({"error": "'purchase_order' can be looked up only by: PO Number.", "status_code": 400})
    res = await call(make_ctx(connection=conn), source="po_master", match={"PO Number": "1001"})
    assert not res.ok and "can be looked up only by" in res.content["error"]


async def test_no_connection_service_is_a_clear_tool_error():
    res = await call(make_ctx(connection=None), source="po_master", match={"PO Number": "1001"})
    assert not res.ok and "cannot be read in this run" in res.content["error"]


async def test_large_answers_are_cut_and_flagged():
    big = [{**PO, "PO Number": str(i), "Notes": "x" * 3000} for i in range(10)]
    conn = FakeConnection({"found": True, "count": 10, "records": big})
    res = await call(make_ctx(connection=conn), source="po_master", match={"PO Number": "1"}, limit=10)
    assert res.ok and res.content["truncated"] is True and res.content["more"] is True and res.content["count"] < 10


# ------------------------------------------------------------------ the definition
def test_a_connection_master_needs_an_entity_and_no_form():
    def make(**r):
        return definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", **r}]))

    assert make(entity="Purchase_Order ", connector_id=CONN.upper()).records[0].connector_id == CONN
    for bad in ({"connector_id": CONN}, {"entity": "purchase_order", "connector_id": CONN, "form": "PO Master"},
                {"entity": "invoice", "form": "PO Master"}, {"entity": "purchase_order", "connector_id": "not-an-id"}):
        with pytest.raises(DefinitionError):
            make(**bad)
    assert make(entity="purchase_order", form="PO Master").records[0].entity == "purchase_order"  # a form master may say its kind


def test_a_master_without_the_new_fields_keeps_its_content_hash():
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master"}]))
    assert "entity" not in d.to_dict()["records"][0] and "connector_id" not in d.to_dict()["records"][0]


# ------------------------------------------------------------------ a workflow step picks the connection
def with_entity(**extra):
    return definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "entity": "purchase_order", "form_id": PO_FORM, **extra}]))


def test_a_step_can_point_a_master_at_a_connection_and_back_at_a_form():
    d = with_entity()
    got = validate_overrides(d, {"record_sources": {"po_master": f"Connector:{CONN.upper()}"}})
    assert got == {"record_sources": {"po_master": f"connector:{CONN}"}}
    rec = apply_overrides(d, got).records[0]
    assert (rec.connector_id, rec.form_id, rec.form, rec.entity) == (CONN, None, None, "purchase_order")

    on_conn = definition_from_dict(definition(tools=TOOLS, records=[master()]))
    back = apply_overrides(on_conn, validate_overrides(on_conn, {"record_sources": {"po_master": PO_FORM}})).records[0]
    assert (back.connector_id, back.form_id) == (None, PO_FORM)


def test_only_a_master_with_an_entity_can_use_a_connection():
    plain = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form_id": PO_FORM}]))
    with pytest.raises(ValueError, match="only from a form"):
        validate_overrides(plain, {"record_sources": {"po_master": f"connector:{CONN}"}})
    with pytest.raises(ValueError, match="connector:<connection id>"):
        validate_overrides(with_entity(), {"record_sources": {"po_master": "connector:nope"}})


def test_an_optional_master_chosen_as_a_connection_is_kept():
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "entity": "purchase_order", "optional": True}]))
    run = resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"po_master": f"connector:{CONN}"}})))
    assert run.records[0].connector_id == CONN and "find_record" in run.tools
    assert "`po_master`: available" in run.instructions


# ------------------------------------------------------------------ the API client
def test_the_lookup_calls_the_api_record_sources_route():
    class Client:
        def __init__(self):
            self.calls = []

        async def lookup_connector_records(self, **kw):
            self.calls.append(kw)
            return {"found": False, "records": []}

    client = Client()
    asyncio.run(ezofis_connector_records(client)(tenant_id=TENANT, connector_id=CONN, entity="purchase_order", key_field="PO Number",
                                                 value="1", limit=5))
    assert client.calls[0]["connector_id"] == CONN


def test_the_ezofis_client_posts_the_standard_lookup(monkeypatch):
    from app.integrations.ezofis_client import EzofisClient

    client = EzofisClient()
    posted = []

    async def post(path, *, tenant_id, body):
        posted.append((path, tenant_id, body))
        return {"entity": "purchase_order", "found": True, "count": 1, "records": [PO]}

    monkeypatch.setattr(client, "_live_enabled", lambda: True)
    monkeypatch.setattr(client, "_post_json", post)
    got = asyncio.run(client.lookup_connector_records(tenant_id=TENANT, connector_id=CONN, entity="purchase_order",
                                                      key_field="PO Number", value="1001", limit=5))
    assert got["found"] is True
    assert posted == [(f"/connector/{CONN}/records/lookup", TENANT,
                       {"entity": "purchase_order", "keyField": "PO Number", "value": "1001", "limit": 5})]

    async def nothing(path, *, tenant_id, body):
        return None

    monkeypatch.setattr(client, "_post_json", nothing)
    assert "not found" in asyncio.run(client.lookup_connector_records(tenant_id=TENANT, connector_id=CONN, entity="purchase_order",
                                                                      key_field="PO Number", value="1", limit=5))["error"]
    monkeypatch.setattr(client, "_live_enabled", lambda: False)
    assert "cannot be read" in asyncio.run(client.lookup_connector_records(tenant_id=TENANT, connector_id=CONN, entity="purchase_order",
                                                                           key_field="PO Number", value="1", limit=5))["error"]


def test_build_runner_gives_runs_the_connection_lookup():
    from app.agent_builder import api as run_api
    from tests.agent_builder.runner_support import MemoryRepo

    state = SimpleNamespace(ezofis_client=SimpleNamespace(), agent_builder_validator_factory=object(), catalog_store=None)
    runner = run_api.build_runner(SimpleNamespace(app=SimpleNamespace(state=state)), MemoryRepo())
    assert runner._connector_records is not None
