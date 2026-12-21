"""``add_record``: a sandbox run adds a missing entry to the table the workflow keeps its PO master in. Invented data; no database, no LLM."""
import json

import pytest

from app.agent_builder.builtin import builtin_definition
from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.overrides import apply_overrides, may_add_records, resolve_optional_records, resolve_sandbox_records, validate_overrides
from app.agent_builder.store.data_tables_repo import DataTablesRepository
from app.agent_builder.tools import ToolContext, registry_for
from app.agent_builder.tools.data_tables import proposed_changes
from app.agent_builder.validators.integration import check_definition_validators
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit
from tests.agent_builder.test_ap_invoice_definition import V, not_found_output, other_output

TABLE = "85dc9cd7-63ef-4d19-a23e-b13159c87534"
TOOLS = ["submit_output", "find_record", "add_record"]
ADD = {"key": ["PO Number", "PO No"], "auto_prefix": "AUTO-", "instructions": "Add a missing PO."}
COLUMNS = [
    {"key": "c_po", "label": "PO No", "type": "TEXT", "columns": []},
    {"key": "c_vendor", "label": "Supplier", "type": "TEXT", "columns": []},
    {"key": "c_total", "label": "PO Amount", "type": "CURRENCY", "columns": []},
    {"key": "c_date", "label": "PO Date", "type": "DATE", "columns": []},
    {"key": "c_lines", "label": "PO Line Item", "type": "TABLE", "columns": [
        {"key": "l_desc", "label": "Description", "type": "TEXT"}, {"key": "l_qty", "label": "Quantity", "type": "NUMBER"}]},
]


class Tables:
    def __init__(self, existing=(), by_hand=True, columns=COLUMNS, highest=0):
        self.existing, self.by_hand, self.columns, self.highest = existing, by_hand, columns, highest

    async def table(self, table_id):
        assert table_id == TABLE
        return {"id": TABLE, "name": "Purchase orders", "by_hand": self.by_hand, "columns": self.columns}

    async def find(self, table_id, match, text, limit):
        return [("row", {})] if match[0][1] in self.existing else []

    async def highest_number(self, table_id, key, prefix):
        assert (key, prefix) == ("c_po", "AUTO-")
        return self.highest


def agent(**record):
    source = {"name": "po_master", "table_id": TABLE, "sandbox_add": ADD, **record}
    return definition_from_dict(definition(tools=TOOLS, records=[{k: v for k, v in source.items() if v is not None}]))


async def add(values, tables=None, source="po_master"):
    repo = MemoryRepo()
    repo.data_tables_repository = tables or Tables()
    d = agent()
    ctx = ToolContext(repo=repo, agent_id="a", definition=d, output_schema=d.output.json_schema)
    return await registry_for(TOOLS).execute("add_record", json.dumps({"source": source, "values": values}), ctx)


async def test_the_row_is_recorded_under_the_tables_own_columns_and_becomes_a_table_change():
    res = await add({"PO No": "PO-1001", "supplier": "Acme Supplies", "PO Amount": 69.5, "PO Date": "2026-12-01",
                     "PO Line Item": [{"Description": "Steel bracket", "Quantity": 10}, {"Description": "Hinge", "Quantity": None}, {}]})
    assert res.ok, res.content
    assert res.content["record_id"] == "new" and res.content["generated"] is False
    changes = proposed_changes([{"kind": "tool_call", "request": {"name": "add_record"}, "response": {"ok": True, **res.content}}])
    values = dict(changes[0]["values"])
    assert json.loads(values.pop("c_lines")) == [{"l_desc": "Steel bracket", "l_qty": "10"}, {"l_desc": "Hinge"}]
    assert values == {"c_po": "PO-1001", "c_vendor": "Acme Supplies", "c_total": "69.5", "c_date": "2026-12-01"}
    assert (changes[0]["action"], changes[0]["table_id"], changes[0]["key"], changes[0]["key_value"]) == ("add", TABLE, "c_po", "PO-1001")


async def test_an_invoice_without_a_po_number_gets_the_next_number():
    res = await add({"Supplier": "Acme Supplies"}, Tables(highest=7))
    assert res.ok and res.content["key_value"] == "AUTO-0008" and res.content["generated"] is True


@pytest.mark.parametrize("values, tables, says", [
    ({"PO No": "PO-1001"}, Tables(existing=("PO-1001",)), "already has an entry"),
    ({"PO No": "PO-1001"}, Tables(by_hand=False), "filled from another system"),
    ({"PO No": "1", "Colour": "red"}, None, "has no field 'Colour'"),
    ({"PO No": "1", "PO Amount": "1,250.00"}, None, "plain number"),
    ({"PO No": "1", "PO Amount": "nan"}, None, "plain number"),
    ({"PO No": "1", "PO Date": "12 Dec 2026"}, None, "YYYY-MM-DD"),
    ({"PO No": "1", "PO Line Item": [{"Size": "L"}]}, None, "has no column 'Size'"),
    ({"Supplier": "Acme"}, Tables(columns=COLUMNS[1:]), "none of the key columns"),
    ({"PO No": "1"}, Tables(columns=[*COLUMNS, {"key": "c_b", "label": "Buyer", "type": "TEXT", "required": True}]), "also needs ['Buyer']"),
])
async def test_a_row_the_table_could_not_take_is_refused(values, tables, says):
    res = await add(values, tables)
    assert not res.ok and says in str(res.content)


async def test_only_a_master_marked_for_it_can_be_named():
    res = await add({"PO No": "1"}, source="vendor_master")
    assert not res.ok and "cannot be added" in str(res.content)


def test_the_tool_and_the_setting_go_together():
    with pytest.raises(DefinitionError, match="sandbox_add"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "table_id": TABLE}]))
    with pytest.raises(DefinitionError, match="add_record"):
        definition_from_dict(definition(tools=TOOLS[:2], records=[{"name": "po_master", "table_id": TABLE, "sandbox_add": ADD}]))
    with pytest.raises(DefinitionError, match="cannot be a required tool"):
        definition_from_dict(definition(tools=TOOLS, required_tools=["add_record"], records=[{"name": "po_master", "table_id": TABLE, "sandbox_add": ADD}]))


def test_only_a_sandbox_run_on_a_table_keeps_the_tool():
    on = resolve_sandbox_records(agent(), True)
    assert "add_record" in on.tools and on.instructions.endswith("Add a missing PO.")
    plain = definition_from_dict(definition(tools=TOOLS[:2], records=[{"name": "po_master", "table_id": TABLE}]))
    assert resolve_sandbox_records(agent(), False).to_dict() == plain.to_dict()
    form = agent(table_id=None, form="PO Master")
    assert not may_add_records(form) and "add_record" not in resolve_sandbox_records(form, True).tools
    assert resolve_sandbox_records(plain, True) is plain


@pytest.mark.parametrize("environment, offered", [("sandbox", True), ("live", False), (None, False), (RuntimeError("catalog down"), False)])
async def test_the_runner_asks_the_catalog(environment, offered):
    async def lookup(tenant_id):
        if isinstance(environment, Exception):
            raise environment
        return environment

    repo = MemoryRepo()
    version = repo.add_agent_version(agent().to_dict())
    runner, client = make_runner(repo, [submit(GOOD)], environment_lookup=lookup)
    await runner.run_version(version, {})
    assert ("add_record" in [t["function"]["name"] for t in client.requests[0].tools]) is offered


def test_ap_invoice_changes_nothing_outside_a_sandbox_and_adds_a_missing_po_in_one():
    d = builtin_definition("ap-invoice")
    chosen = resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"po_master": f"table:{TABLE}"}})))
    live, sandbox = resolve_sandbox_records(chosen, False), resolve_sandbox_records(chosen, True)
    assert "add_record" not in live.tools and live.instructions == chosen.instructions
    assert "add_record" in sandbox.tools and "Call add_record once, with source `po_master`" in sandbox.instructions


async def test_the_table_says_whether_it_is_filled_by_hand_and_numbers_are_counted_in_the_tenant():
    class Pool:
        async def fetchrow(self, sql, *args):
            return {"id": TABLE, "name": "POs", "source_type": "GOOGLE_SHEETS", "columns_json": [{"key": "c_po", "required": True}]}

        async def fetchval(self, sql, *args):
            assert "t.tenant_id = $2::uuid" in sql and args[1:] == ("tenant", "c_po", "AUTO-")
            return None

    repo = type("Repo", (), {"_pool": Pool(), "tenant_id": "tenant"})()
    tables = DataTablesRepository(repo)
    table = await tables.table(TABLE)
    assert table["by_hand"] is False and table["columns"][0]["required"] is True
    assert await tables.highest_number(TABLE, "c_po", "AUTO-") == 0


# ------------------------------------------------------------------ the AP Invoice agent must try to add a missing PO in a sandbox
def ap_run(sandbox):
    d = builtin_definition("ap-invoice")
    chosen = resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"po_master": f"table:{TABLE}"}})))
    return resolve_sandbox_records(chosen, sandbox)


def test_only_a_sandbox_run_fills_po_adds():
    adds = {name: ap_run(sandbox).output.json_schema["properties"]["po_adds"] for name, sandbox in (("live", False), ("sandbox", True))}
    assert adds["live"]["computed"] == "null" and "from_tool" not in adds["live"]
    assert adds["sandbox"]["from_tool"] == "add_record"
    assert not check_definition_validators(ap_run(False)) and not check_definition_validators(ap_run(True))


async def test_a_sandbox_answer_that_did_not_try_to_add_the_missing_po_is_sent_back():
    assert "A2-SANDBOX-PO-ADDED" in await V.issues(await V.finalized({**not_found_output(), "po_adds": []}))


@pytest.mark.parametrize("out", [
    {**not_found_output(), "po_adds": [{"arguments": {"source": "po_master"}, "result": {"record_id": "new"}}]},  # it tried (the answer is checked elsewhere)
    {**not_found_output(), "po_adds": [], "reason": "PO PO-500 was not found and could not be added."},  # add_record kept failing
    {**not_found_output(), "po_adds": None},  # a live workspace, or a PO master that is not a table: as before
    not_found_output(),
    {**other_output(), "po_adds": []},  # not an invoice
])
async def test_the_check_leaves_every_other_answer_alone(out):
    assert "A2-SANDBOX-PO-ADDED" not in await V.issues(await V.finalized(out))
