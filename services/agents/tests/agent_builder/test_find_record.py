"""``find_record``: read entries of the tenant's own master forms (generic, read only).

A fake tenant database holds two master forms with invented data: a PO master whose order lines are a grid field, and a vendor list.
Nothing here is specific to a customer or a workflow. No database, no LLM, no network."""
import json
import re
import uuid

import pytest

from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.definition.schema import AgentDefinition
from app.agent_builder.step_sentences import sentence_for_step
from app.agent_builder.tools import IMPLEMENTED, ToolContext, registry_for
from tests.agent_builder.runner_support import definition

TENANT = "11111111-2222-3333-4444-555555555555"
OTHER_TENANT = "99999999-2222-3333-4444-555555555555"
PO_FORM = "a1b2c3d4-0000-0000-0000-000000000001"
VENDOR_FORM = "b2c3d4e5-0000-0000-0000-000000000002"
FOREIGN_FORM = "c3d4e5f6-0000-0000-0000-000000000003"
TOOLS = ["submit_output", "find_record"]

PO_LINES = json.dumps([
    {"j_desc": "Steel bracket", "j_qty": 10, "j_price": 4.5},
    {"j_desc": "Hinge", "j_qty": 2, "j_price": 12},
])


class FakePool:
    """Answers exactly the SELECTs the records repository makes, over in-memory tables. Fails loudly on anything else (no writes)."""

    def __init__(self):
        self.forms = [
            {"id": uuid.UUID(PO_FORM), "name": "Purchase Orders", "tenant_id": uuid.UUID(TENANT)},
            {"id": uuid.UUID(VENDOR_FORM), "name": "Vendors", "tenant_id": uuid.UUID(TENANT)},
            {"id": uuid.UUID(FOREIGN_FORM), "name": "Secret Orders", "tenant_id": uuid.UUID(OTHER_TENANT)},
        ]
        self.controls = {
            PO_FORM: [
                {"name": "PO Number", "column_name": "PO Number", "json_id": "j_po", "parent_id": "0"},
                {"name": "Vendor", "column_name": "Vendor", "json_id": "j_vendor", "parent_id": "0"},
                {"name": "Gross Amount", "column_name": "Gross Amount", "json_id": "j_gross", "parent_id": "0"},
                {"name": "Order Lines", "column_name": "Order Lines", "json_id": "j_lines", "parent_id": "0"},
                # Columns of the "Order Lines" grid (parentId = the grid's control id). "Description" also exists as a table column, as in
                # real masters: it must still be read from inside the grid.
                {"name": "Description", "column_name": "Description", "json_id": "j_desc", "parent_id": "4"},
                {"name": "Quantity", "column_name": "", "json_id": "j_qty", "parent_id": "4"},
                {"name": "Unit Price", "column_name": "", "json_id": "j_price", "parent_id": "4"},
            ],
            VENDOR_FORM: [
                {"name": "Vendor Code", "column_name": "Vendor_Code", "json_id": "v1"},
                {"name": "Vendor Name", "column_name": "Vendor_Name", "json_id": "v2"},
                {"name": "Bank Account", "column_name": "Bank_Account", "json_id": "v3"},
            ],
        }
        self.tables = {
            "ezfb_a1b2c3d4_items": ["item_id", "PO Number", "Vendor", "Gross Amount", "Order Lines", "Description", "is_deleted", "created_by"],
            "ezfb_b2c3d4e5_items": ["item_id", "Vendor_Code", "Vendor_Name", "Bank_Account"],
            "ezfb_c3d4e5f6_items": ["item_id", "PO Number"],
        }
        self.rows = {
            "ezfb_a1b2c3d4_items": [
                {"item_id": 1, "PO Number": "PO-1001", "Vendor": "Acme Supplies", "Gross Amount": 69, "Order Lines": PO_LINES,
                 "is_deleted": False, "created_by": "someone@example.com"},
                {"item_id": 2, "PO Number": "PO-1002", "Vendor": "Acme Supplies", "Gross Amount": 10, "Order Lines": "[]", "is_deleted": False},
                {"item_id": 3, "PO Number": "PO-1003", "Vendor": "Old Vendor", "Gross Amount": 5, "Order Lines": "", "is_deleted": True},
            ],
            "ezfb_b2c3d4e5_items": [{"item_id": 7, "Vendor_Code": "V-01", "Vendor_Name": "Acme Supplies", "Bank_Account": "0000-TEST"}],
            "ezfb_c3d4e5f6_items": [{"item_id": 9, "PO Number": "PO-1001"}],
        }
        self.sql: list[str] = []
        self.no_column_name = False

    async def fetch(self, sql, *args):
        self.sql.append(sql)
        assert sql.lstrip().upper().startswith("SELECT"), sql
        if 'FROM dbo."wFormControl"' in sql:  # checked first: 'dbo."wForm"' is the start of this name
            if self.no_column_name and '"columnName"' in sql:
                raise RuntimeError('column "columnName" does not exist')  # an older tenant: the API adds it on first use
            if self.no_column_name:
                return [{**c, "column_name": None} for c in self.controls.get(str(args[0]).lower(), [])]
            return self.controls.get(str(args[0]).lower(), [])
        if 'FROM dbo."wForm"' in sql:
            needle = str(args[0]).strip().lower()
            key = "id" if "CAST(id AS text)" in sql else "name"
            return [f for f in self.forms if str(f[key]).strip().lower() == needle]
        if "information_schema.columns" in sql:
            return [{"column_name": c} for c in self.tables.get(args[1], [])]
        m = re.search(r'FROM "dbo"\."(ezfb_[a-z0-9]+_items)" WHERE (.*) LIMIT (\d+)', sql)
        if m:
            table, where, limit = m.group(1), m.group(2), int(m.group(3))
            cols = re.findall(r'lower\(btrim\(CAST\("([^"]+)" AS text\)\)\) = lower\(btrim\(\$(\d+)\)\)', where)
            out = []
            for row in self.rows[table]:
                if all(str(row.get(c, "")).strip().lower() == str(args[int(i) - 1]).strip().lower() for c, i in cols):
                    if "NOT IN ('true', 't', '1')" in where and row.get("is_deleted"):
                        continue
                    out.append(row)
            return out[:limit]
        raise AssertionError(f"unexpected query: {sql}")

    async def fetchrow(self, sql, *args):
        self.sql.append(sql)
        if "information_schema.tables" in sql:
            name = str(args[0]).lower()
            return {"table_schema": "dbo", "table_name": name} if name in self.tables else None
        raise AssertionError(f"unexpected query: {sql}")


class FakeRepo:
    def __init__(self, pool=None, tenant_id=TENANT):
        self.tenant_id = tenant_id
        self._pool = pool or FakePool()


RECORDS = [
    {"name": "po_master", "form": "Purchase Orders", "key_fields": ["PO Number"], "description": "Purchase orders"},
    {"name": "vendors", "form_id": VENDOR_FORM, "fields": ["Vendor Code", "Vendor Name"]},
    {"name": "foreign", "form": "Secret Orders"},
]


def make_ctx(records=None, repo=None):
    d = definition_from_dict(definition(tools=TOOLS, records=records or RECORDS))
    return ToolContext(repo=repo or FakeRepo(), agent_id="agent-1", definition=d, output_schema=d.output.json_schema)


async def call(ctx, **args):
    return await registry_for(TOOLS).execute("find_record", json.dumps(args), ctx)


# ------------------------------------------------------------------ the tool
def test_find_record_is_a_builtin_tool():
    assert "find_record" in IMPLEMENTED


async def test_finds_a_po_with_labels_and_decoded_grid_lines():
    res = await call(make_ctx(), source="po_master", match={"PO Number": " po-1001 "})
    assert res.ok, res.content
    assert res.content["found"] is True and res.content["count"] == 1 and res.content["more"] is False
    rec = res.content["records"][0]
    assert rec["record_id"] == 1 and rec["PO Number"] == "PO-1001" and rec["Vendor"] == "Acme Supplies" and rec["Gross Amount"] == 69
    assert rec["Order Lines"] == [{"Description": "Steel bracket", "Quantity": 10, "Unit Price": 4.5},
                                  {"Description": "Hinge", "Quantity": 2, "Unit Price": 12}]
    assert "is_deleted" not in rec and "created_by" not in rec  # bookkeeping columns are not fields of the form
    assert "Description" not in rec  # a grid column is not a top-level field, even when the table has a column of that name


async def test_a_tenant_without_the_column_name_field_still_works():
    pool = FakePool()
    pool.no_column_name = True  # fields are then matched to columns by their label
    res = await call(make_ctx(repo=FakeRepo(pool)), source="po_master", match={"PO Number": "PO-1001"})
    assert res.ok, res.content
    assert res.content["records"][0]["Gross Amount"] == 69 and len(res.content["records"][0]["Order Lines"]) == 2


async def test_not_found_is_an_answer_not_an_error():
    res = await call(make_ctx(), source="po_master", match={"PO Number": "PO-9999"})
    assert res.ok and res.content["found"] is False and res.content["records"] == []


async def test_deleted_entries_are_not_returned():
    res = await call(make_ctx(), source="po_master", match={"PO Number": "PO-1003"})
    assert res.ok and res.content["found"] is False


async def test_only_the_listed_fields_are_returned():
    res = await call(make_ctx(), source="vendors", match={"Vendor Code": "v-01"})
    assert res.ok
    assert res.content["records"] == [{"record_id": 7, "Vendor Code": "V-01", "Vendor Name": "Acme Supplies"}]  # no Bank Account


async def test_search_is_limited_to_key_fields():
    res = await call(make_ctx(), source="po_master", match={"Vendor": "Acme Supplies"})
    assert not res.ok and "may be searched only by" in res.content["error"]


async def test_any_field_when_no_key_fields_and_more_flag():
    records = [{"name": "po_master", "form": "Purchase Orders"}]
    res = await call(make_ctx(records), source="po_master", match={"vendor": "ACME SUPPLIES"}, limit=1)
    assert res.ok and res.content["count"] == 1 and res.content["more"] is True


async def test_unknown_source_and_unknown_field_are_reported_to_the_model():
    ctx = make_ctx()
    bad_source = await call(ctx, source="payroll", match={"Name": "x"})
    assert not bad_source.ok and "unknown source 'payroll'" in bad_source.content["error"]
    bad_field = await call(ctx, source="po_master", match={"Salary": "1"})
    assert not bad_field.ok and "has no field 'Salary'" in bad_field.content["error"]


async def test_bad_arguments_are_refused_before_any_query():
    pool = FakePool()
    ctx = make_ctx(repo=FakeRepo(pool))
    for match in ({}, {"PO Number": ""}, {"PO Number": ["a", "b"]}, {"a": "1", "b": "2", "c": "3", "d": "4"}):
        res = await call(ctx, source="po_master", match=match)
        assert not res.ok
    assert pool.sql == []


async def test_a_form_of_another_tenant_is_never_read():
    pool = FakePool()
    res = await call(make_ctx(repo=FakeRepo(pool)), source="foreign", match={"PO Number": "PO-1001"})
    assert not res.ok and "was not found" in res.content["error"]
    assert not any("ezfb_c3d4e5f6_items" in s for s in pool.sql)


async def test_two_forms_with_the_same_name_ask_for_the_form_id():
    pool = FakePool()
    pool.forms.append({"id": uuid.uuid4(), "name": "Purchase Orders", "tenant_id": uuid.UUID(TENANT)})
    res = await call(make_ctx(repo=FakeRepo(pool)), source="po_master", match={"PO Number": "PO-1001"})
    assert not res.ok and "use form_id" in res.content["error"]


async def test_only_selects_and_values_are_bound_parameters():
    pool = FakePool()
    await call(make_ctx(repo=FakeRepo(pool)), source="po_master", match={"PO Number": "PO-1001'; DROP TABLE x; --"})
    assert pool.sql and all(s.lstrip().upper().startswith("SELECT") for s in pool.sql)
    assert not any("DROP TABLE" in s for s in pool.sql)


async def test_large_answers_are_cut_and_flagged():
    pool = FakePool()
    big = json.dumps([{"j_desc": "x" * 500, "j_qty": i} for i in range(60)])
    pool.rows["ezfb_a1b2c3d4_items"] = [{"item_id": i, "PO Number": "PO-1", "Order Lines": big} for i in range(5)]
    records = [{"name": "po_master", "form": "Purchase Orders"}]
    res = await call(make_ctx(records, FakeRepo(pool)), source="po_master", match={"PO Number": "PO-1"}, limit=5)
    assert not res.ok and "larger than" in res.content["error"]


# ------------------------------------------------------------------ the definition
def test_find_record_needs_records_and_records_need_the_tool():
    with pytest.raises(DefinitionError, match="needs at least one entry in 'records'"):
        definition_from_dict(definition(tools=TOOLS))
    with pytest.raises(DefinitionError, match="add it to tools"):
        definition_from_dict(definition(records=RECORDS))


def test_a_record_source_names_its_form_and_has_a_simple_name():
    with pytest.raises(DefinitionError, match="'form' \\(its name\\) or 'form_id'"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master"}]))
    with pytest.raises(DefinitionError, match="lowercase letters"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "PO Master", "form": "x"}]))
    with pytest.raises(DefinitionError, match="duplicate record source name"):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "a", "form": "x"}, {"name": "a", "form": "y"}]))


def test_existing_definitions_keep_their_content_hash():
    plain = definition()
    d = definition_from_dict(plain)
    assert "records" not in d.to_dict()
    assert d.content_hash() == AgentDefinition.model_validate({**plain, "records": []}).content_hash()


# ------------------------------------------------------------------ the run record
def test_the_run_record_says_what_was_looked_up():
    step = {"kind": "tool_call", "request": {"name": "find_record", "arguments": {"source": "po_master", "match": {"PO Number": "PO-1001"}}},
            "response": {"ok": True, "found": True}}
    assert sentence_for_step(step) == "Looked up PO-1001 in po_master"
    step["response"] = {"ok": True, "found": False}
    assert sentence_for_step(step) == "Looked up PO-1001 in po_master: not found"
