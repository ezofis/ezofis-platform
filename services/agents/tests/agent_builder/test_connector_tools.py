"""Connected-system tools: AP Invoice reads its PO master live from QuickBooks (``connector_tools``, ``agent_builder/connected.py``).

The connection is a fake lookup (``ToolServices.connector_records``) and the model is the scripted fake: no database, no network, no real
QuickBooks and no LLM. All data is invented."""
import json
from types import SimpleNamespace

import pytest

from app.agent_builder.builtin import builtin_definition
from app.agent_builder.connected import ezofis_connector_records, resolve_connector_tools
from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.overrides import (
    apply_overrides,
    may_add_records,
    resolve_optional_records,
    resolve_sandbox_records,
    resolve_text_search,
    validate_overrides,
)
from app.agent_builder.runner.fake import tool_turn
from app.agent_builder.tools import ToolContext, registry_for
from app.agent_builder.tools.services import ToolServices
from app.integrations.ezofis_client import EzofisClient
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit

TENANT = "11111111-2222-3333-4444-555555555555"
CONN = "0e0e0e0e-1111-2222-3333-444444444444"
TABLE = "7f3c0000-0000-0000-0000-000000000001"
TOOLS = ["submit_output", "find_record"]
QB = {"name": "quickbooks_pos", "label": "QuickBooks purchase orders", "system": "quickbooks", "action": "find_purchase_order",
      "master": "po_master", "connection_id": CONN.upper()}

PO = {
    "PO Number": "1001", "Supplier": "Hicks Hardware", "Vendor Code": "41", "PO Date": "2026-12-01", "PO Amount": 105.0, "Currency": "USD",
    "PO Status": "Open",
    "PO Line Item": [{"Line": 1, "Part Number": "Rock Fountain", "Description": "Rock Fountain", "Quantity": 1, "Unit Cost": 100.0,
                      "Extended": 100.0},
                     {"Line": 2, "Part Number": "Pump", "Description": "Fountain pump", "Quantity": 1, "Unit Cost": 5.0, "Extended": 5.0}],
}


class FakeConnection:
    """The API's records lookup: PO 1001 exists, nothing else. ``answer`` replaces every answer; ``boom`` makes the call fail."""

    def __init__(self, answer=None, boom=None):
        self.calls = []
        self.answer, self.boom = answer, boom

    async def __call__(self, **kw):
        self.calls.append(kw)
        if self.boom is not None:
            raise self.boom
        if self.answer is not None:
            return self.answer
        found = kw["value"] == "1001"
        return {"entity": kw["entity"], "found": found, "count": int(found), "records": [json.loads(json.dumps(PO))] if found else []}


def agent(tool=None, **record):
    """A small agent with a PO master form and (by default) the QuickBooks tool for it."""
    master = {"name": "po_master", "form": "PO Master", **record}
    return definition_from_dict(definition(tools=TOOLS, records=[master], connector_tools=[tool or QB]))


def ctx_for(d, connection=None, tenant=TENANT):
    services = ToolServices(tenant_id=tenant, connector_records=connection)
    return ToolContext(repo=SimpleNamespace(tenant_id=tenant), agent_id="agent-1", definition=d, output_schema=d.output.json_schema,
                       services=services)


async def find(ctx, **args):
    return await registry_for(TOOLS).execute("find_record", json.dumps(args), ctx)


# ------------------------------------------------------------------------------------------------------------------- the definition
def test_a_connected_system_tool_is_kept_in_canonical_form():
    tool = agent().connector_tools[0]
    assert (tool.system, tool.action, tool.master, tool.connection_id) == ("QUICKBOOKS", "find_purchase_order", "po_master", CONN)
    assert tool.system_name == "QuickBooks" and tool.spec.key_fields == ("PO Number",) and tool.spec.entity == "purchase_order"


def test_an_agent_without_the_tools_keeps_its_stored_form():
    plain = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master"}], connector_tools=[]))
    assert plain.connector_tools is None and "connector_tools" not in plain.to_dict()


@pytest.mark.parametrize("change, says", [
    ({"system": "ORACLE"}, "system must be one of"),
    ({"action": "create_bill"}, "QuickBooks supplies only"),
    ({"master": "vendor_master"}, "is not an entry of 'records'"),
    ({"connection_id": "not-a-guid"}, "connection_id must be the id"),
    ({"name": "Bad Name"}, "a tool name is 2 to 40 characters"),
])
def test_a_wrong_tool_is_refused(change, says):
    with pytest.raises(DefinitionError, match=says):
        agent({**QB, **change})


def test_one_tool_per_master():
    with pytest.raises(DefinitionError, match="duplicate master of a connected-system tool"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master"}],
                                        connector_tools=[QB, {**QB, "name": "quickbooks_pos_2"}]))


def test_an_off_tool_does_not_block_another_system_for_the_same_master():
    off_qb = {**QB, "enabled": False}
    on_xero = {**QB, "name": "xero_po_master", "system": "XERO"}
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master"}],
                                        connector_tools=[off_qb, on_xero]))
    assert [t.name for t in d.connector_tools] == [QB["name"], "xero_po_master"]
    with pytest.raises(DefinitionError, match="duplicate master of a connected-system tool"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master"}],
                                        connector_tools=[QB, on_xero]))


def test_a_master_cannot_mix_a_connection_with_a_form():
    with pytest.raises(DefinitionError, match="no form or table"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master", "connector_id": CONN,
                                                               "entity": "purchase_order"}]))
    with pytest.raises(DefinitionError, match="both 'connector_id' and 'entity'"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "connector_id": CONN}]))


# ------------------------------------------------------------------------------------------------------------------------ the run
def test_the_run_reads_the_master_from_the_connection():
    d = resolve_connector_tools(agent())
    po = d.records[0]
    assert (po.connector_id, po.entity, po.key_fields) == (CONN, "purchase_order", ["PO Number"])
    assert po.form is None and po.table_id is None
    assert "`po_master` is read live from QuickBooks" in d.instructions and 'Search it only by "PO Number"' in d.instructions


def test_no_word_search_and_no_adding_on_a_connected_master():
    d = definition_from_dict(definition(
        tools=[*TOOLS, "add_record", "search_records"],
        records=[{"name": "po_master", "table_id": TABLE, "sandbox_add": {"key": ["PO Number"]}, "text_search": {"instructions": "Words."}}],
        connector_tools=[QB]))
    run = resolve_sandbox_records(resolve_text_search(resolve_connector_tools(d)), True)
    po = run.records[0]
    assert po.connector_id == CONN and po.sandbox_add is None and po.text_search is None
    assert "add_record" not in run.tools and "search_records" not in run.tools


@pytest.mark.parametrize("change", [{"enabled": False}, {"connection_id": None}])
def test_a_switched_off_tool_or_one_without_a_connection_changes_nothing(change):
    d = agent({**QB, **change})
    assert resolve_connector_tools(d) is d


def test_the_agents_tool_wins_over_the_table_the_workflow_step_chose():
    d = agent()
    chosen = apply_overrides(d, validate_overrides(d, {"record_sources": {"po_master": f"table:{TABLE}"}}))
    assert chosen.records[0].table_id == TABLE
    po = resolve_connector_tools(chosen).records[0]
    assert po.table_id is None and po.connector_id == CONN


def test_an_optional_master_with_a_connection_is_available():
    d = resolve_optional_records(resolve_connector_tools(
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "optional": True}], connector_tools=[QB]))))
    assert d.records and d.records[0].connector_id == CONN and "`po_master`: available" in d.instructions


def test_nothing_is_ever_added_to_the_connected_system_even_in_a_sandbox():
    d = definition_from_dict(definition(
        tools=[*TOOLS, "add_record"], records=[{"name": "po_master", "table_id": TABLE, "sandbox_add": {"key": ["PO Number"]}}],
        connector_tools=[QB]))
    assert may_add_records(d)  # without the tool, a sandbox run would add a missing PO to the table
    run = resolve_connector_tools(d)
    assert not may_add_records(run)
    sandbox = resolve_sandbox_records(run, True)
    assert "add_record" not in sandbox.tools and "sandbox" not in sandbox.instructions.lower()


def test_ap_invoice_with_the_quickbooks_tool():
    d = builtin_definition("ap-invoice").to_dict()
    d["connector_tools"] = [QB]
    ap = definition_from_dict(d)
    run = resolve_sandbox_records(resolve_text_search(resolve_optional_records(resolve_connector_tools(ap))), True)
    po = next(r for r in run.records if r.name == "po_master")
    assert po.connector_id == CONN and po.form is None and po.key_fields == ["PO Number"]
    assert "add_record" not in run.tools and "Call add_record" not in run.instructions
    assert "find_record" in run.tools
    adds = run.output.json_schema["properties"]["po_adds"]  # the sandbox "did it try to add the PO?" check (A2-SANDBOX-PO-ADDED) stays off
    assert adds["computed"] == "null" and "from_tool" not in adds


# --------------------------------------------------------------------------------------------------------------------- find_record
async def test_finds_the_po_with_the_standard_fields_and_its_lines():
    conn = FakeConnection()
    res = await find(ctx_for(resolve_connector_tools(agent()), conn), source="po_master", match={"PO Number": " 1001 "}, limit=3)
    assert res.ok, res.content
    assert res.content["found"] is True and res.content["count"] == 1 and res.content["more"] is False
    rec = res.content["records"][0]
    assert rec["Supplier"] == "Hicks Hardware" and rec["PO Amount"] == 105.0 and rec["PO Line Item"][1]["Unit Cost"] == 5.0
    assert conn.calls == [{"tenant_id": TENANT, "connector_id": CONN, "entity": "purchase_order", "key_field": "PO Number",
                           "value": "1001", "limit": 4}]


async def test_a_record_from_the_connection_has_its_key_as_record_id():
    """The AP checks need the record_id find_record returned: a QuickBooks PO has none of its own, so its PO Number is used."""
    res = await find(ctx_for(resolve_connector_tools(agent()), FakeConnection()), source="po_master", match={"PO Number": "1001"})
    assert res.ok and res.content["records"][0]["record_id"] == "1001"


async def test_the_answer_names_the_connected_system():
    """The AP result says "QuickBooks" instead of "EZOFIS DB" when the PO came from there (ap_po_system)."""
    res = await find(ctx_for(resolve_connector_tools(agent()), FakeConnection()), source="po_master", match={"PO Number": "1001"})
    assert res.ok and res.content["system"] == "QuickBooks"


async def test_a_vendor_from_the_connection_has_its_vendor_code_as_record_id():
    vendor = {"Vendor Name": "Hicks Hardware", "Vendor Code": "41", "Status": "Active"}
    tool = {"name": "quickbooks_vendors", "system": "QUICKBOOKS", "action": "find_vendor", "master": "vendor_master", "connection_id": CONN}
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "vendor_master", "form": "Vendor Master"}], connector_tools=[tool]))
    conn = FakeConnection(answer={"entity": "vendor", "found": True, "count": 1, "records": [vendor]})
    res = await find(ctx_for(resolve_connector_tools(d), conn), source="vendor_master", match={"Vendor Name": "Hicks Hardware"})
    assert res.ok, res.content
    assert res.content["records"][0]["record_id"] == "41" and conn.calls[0]["entity"] == "vendor"


async def test_the_models_spelling_of_the_key_is_fixed():
    conn = FakeConnection()
    res = await find(ctx_for(resolve_connector_tools(agent()), conn), source="po_master", match={"po_number": "1001"})
    assert res.ok and conn.calls[0]["key_field"] == "PO Number"


async def test_a_po_that_is_not_there_is_an_answer_not_an_error():
    res = await find(ctx_for(resolve_connector_tools(agent()), FakeConnection()), source="po_master", match={"PO Number": "9999"})
    assert res.ok and res.content["found"] is False and res.content["records"] == []


async def test_only_one_field_and_only_the_po_number():
    conn = FakeConnection()
    ctx = ctx_for(resolve_connector_tools(agent()), conn)
    two = await find(ctx, source="po_master", match={"PO Number": "1001", "Supplier": "Hicks"})
    assert not two.ok and "exactly one field" in two.content["error"]
    other = await find(ctx, source="po_master", match={"Supplier": "Hicks Hardware"})
    assert not other.ok and "searched only by" in other.content["error"]
    assert conn.calls == []


async def test_more_records_than_asked_for_are_flagged():
    many = {"found": True, "count": 3, "records": [{"PO Number": "1001", "Line": n} for n in range(3)]}
    res = await find(ctx_for(resolve_connector_tools(agent()), FakeConnection(answer=many)), source="po_master",
                     match={"PO Number": "1001"}, limit=2)
    assert res.ok and res.content["count"] == 2 and res.content["more"] is True


@pytest.mark.parametrize("connection, says", [
    (FakeConnection(answer={"error": "QuickBooks realmId is missing. Disconnect and re-authorize the connector."}), "re-authorize"),
    (FakeConnection(boom=RuntimeError("connect to 10.0.0.5:443 failed")), "did not answer"),
    (FakeConnection(answer=["not", "a", "dict"]), "did not answer"),
    (None, "cannot be reached in this run"),
])
async def test_a_connection_that_does_not_answer_is_a_plain_reason(connection, says):
    res = await find(ctx_for(resolve_connector_tools(agent()), connection), source="po_master", match={"PO Number": "1001"})
    assert not res.ok and says in res.content["error"] and "10.0.0.5" not in res.content["error"]


async def test_a_whole_run_asks_quickbooks_through_find_record():
    conn = FakeConnection()
    repo = MemoryRepo()
    version = repo.add_agent_version(agent().to_dict())
    script = [tool_turn(("find_record", {"source": "po_master", "match": {"PO Number": "1001"}})), submit(GOOD)]
    runner, client = make_runner(repo, script, connector_records=conn)
    env = await runner.run_version(version, {})
    assert env["status"] == "succeeded", env
    assert conn.calls and conn.calls[0]["connector_id"] == CONN and conn.calls[0]["tenant_id"] == str(repo.tenant_id)
    assert "read live from QuickBooks" in client.requests[0].messages[0]["content"]


# ------------------------------------------------------------------------------------------------------------------- the API client
class _Client(EzofisClient):
    def __init__(self, answer, live=True):
        self.posts, self._answer, self._live = [], answer, live

    def _live_enabled(self):
        return self._live

    async def _post_json(self, path, *, tenant_id, body):
        self.posts.append((path, tenant_id, body))
        return self._answer


async def test_the_client_posts_one_lookup_and_passes_the_answer_on():
    client = _Client({"entity": "purchase_order", "found": True, "count": 1, "records": [PO]})
    lookup = ezofis_connector_records(client)
    answer = await lookup(tenant_id=TENANT, connector_id=CONN, entity="purchase_order", key_field="PO Number", value="1001", limit=5)
    assert answer["found"] is True
    assert client.posts == [(f"/connector/{CONN}/records/lookup", TENANT,
                             {"entity": "purchase_order", "keyField": "PO Number", "value": "1001", "limit": 5})]


@pytest.mark.parametrize("client, says", [
    (_Client(None), "not found or could not be reached"),
    (_Client("text"), "not a record list"),
    (_Client({}, live=False), "cannot be read in this environment"),
])
async def test_the_client_turns_problems_into_an_error(client, says):
    answer = await client.lookup_connector_records(tenant_id=TENANT, connector_id=CONN, entity="purchase_order", key_field="PO Number",
                                                   value="1001", limit=5)
    assert says in answer["error"]
