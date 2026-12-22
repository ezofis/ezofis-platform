"""``find_record`` on a table of Settings > Tables: a workflow step may keep its PO or vendor master there instead of in a master form.

The answer has the shape of a form's entry, so the AP Invoice agent's instructions and checks are the same for both. Invented data; no
database, no LLM, no network."""
import json

import pytest
from fastapi import HTTPException

from app.agent_builder.builtin import builtin_definition
from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, validate_overrides
from app.agent_builder.store.data_tables_repo import DataTablesRepository, require_admin_for_new_links
from app.agent_builder.tools import ToolContext, registry_for
from tests.agent_builder.runner_support import definition

TENANT = "11111111-2222-3333-4444-555555555555"
TABLE = "85dc9cd7-63ef-4d19-a23e-b13159c87534"
ROW = "0b5e6a51-1f0e-4a52-9a43-7c2d1e9f0a11"
TOOLS = ["submit_output", "find_record"]
COLUMNS = [
    {"key": "c_po", "label": "PO Number", "type": "TEXT"},
    {"key": "c_vendor", "label": "Supplier", "type": "TEXT"},
    {"key": "c_total", "label": "PO Amount", "type": "CURRENCY"},
    {"key": "c_note", "label": "Note", "type": "TEXT"},
    {"key": "c_lines", "label": "PO Line Item", "type": "TABLE", "columns": [
        {"key": "l_desc", "label": "Description", "type": "TEXT"}, {"key": "l_qty", "label": "Quantity", "type": "NUMBER"}]},
]
DATA = {"c_po": "PO-1001", "c_vendor": "Acme Supplies", "c_total": 69, "c_note": None, "removed": "x",
        "c_lines": [{"l_desc": "Steel bracket", "l_qty": 10}, {"l_desc": "Hinge", "l_qty": None}]}


class FakePool:
    """The two SELECTs of the tables repository. ``gone``: the table was deleted."""

    def __init__(self, rows=((ROW, DATA),), gone=False):
        self.rows, self.gone, self.calls = rows, gone, []

    async def fetchrow(self, sql, *args):
        assert "workflow.data_tables" in sql and "is_deleted = false" in sql
        assert args == (TABLE, TENANT)
        return None if self.gone else {"id": TABLE, "name": "Purchase orders", "columns_json": json.dumps(COLUMNS)}

    async def fetch(self, sql, *args):
        assert sql.startswith("SELECT r.id, r.data") and "t.tenant_id = $2::uuid" in sql
        self.calls.append(args)
        return [{"id": i, "data": json.dumps(d)} for i, d in self.rows]


class FakeRepo:
    def __init__(self, pool):
        self.tenant_id, self._pool = TENANT, pool


def make_ctx(pool, **record):
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "table_id": TABLE, **record}]))
    return ToolContext(repo=FakeRepo(pool), agent_id="agent-1", definition=d, output_schema=d.output.json_schema)


async def call(ctx, **args):
    return await registry_for(TOOLS).execute("find_record", json.dumps({"source": "po_master", **args}), ctx)


async def test_a_row_comes_back_like_a_form_entry_with_its_id_and_labelled_lines():
    pool = FakePool()
    res = await call(make_ctx(pool), match={"po_number": " PO-1001 "})
    assert res.ok, res.content
    got = res.content
    assert got["found"] is True and got["count"] == 1 and got["more"] is False
    assert got["records"] == [{
        "record_id": ROW, "PO Number": "PO-1001", "Supplier": "Acme Supplies", "PO Amount": 69,
        "PO Line Item": [{"Description": "Steel bracket", "Quantity": 10}, {"Description": "Hinge"}],
    }]
    assert pool.calls == [(TABLE, TENANT, "c_po", "PO-1001", 6)]


async def test_nothing_found_and_more_than_the_limit():
    none = (await call(make_ctx(FakePool(rows=())), match={"PO Number": "X"})).content
    assert none["found"] is False and none["records"] == []
    many = (await call(make_ctx(FakePool(rows=((ROW, DATA),) * 2)), match={"PO Number": "PO-1001"}, limit=1)).content
    assert many["count"] == 1 and many["more"] is True


async def test_key_fields_and_fields_limit_a_table_too():
    ctx = make_ctx(FakePool(), key_fields=["PO Number"], fields=["PO Number"])
    refused = await call(ctx, match={"Supplier": "Acme Supplies"})
    assert not refused.ok and "may be searched only by" in str(refused.content)
    got = (await call(ctx, match={"PO Number": "PO-1001"})).content
    assert got["records"] == [{"record_id": ROW, "PO Number": "PO-1001"}]


@pytest.mark.parametrize("match", [{"Colour": "red"}, {"PO Line Item": "Hinge"}])
async def test_an_unknown_or_list_column_names_the_columns_that_can_be_searched(match):
    res = await call(make_ctx(FakePool()), match=match)
    assert not res.ok and "has no field" in str(res.content) and "PO Number" in str(res.content) and "PO Line Item'," not in str(res.content)


async def test_a_deleted_table_is_a_clear_error():
    res = await call(make_ctx(FakePool(gone=True)), match={"PO Number": "PO-1001"})
    assert not res.ok and "no longer exists in Settings > Tables" in str(res.content)


async def test_find_rows_still_gets_the_values_only():
    assert await DataTablesRepository(FakeRepo(FakePool())).rows(TABLE, [], None, 5) == [DATA]


# ---------------------------------------------------------------- the step's choice
def test_the_ap_invoice_step_can_choose_tables_for_both_masters():
    d = builtin_definition("ap-invoice")
    chosen = validate_overrides(d, {"record_sources": {"po_master": f"Table:{TABLE.upper()}", "vendor_master": f"table:{ROW}"}})
    assert chosen == {"record_sources": {"po_master": f"table:{TABLE}", "vendor_master": f"table:{ROW}"}}
    run = resolve_optional_records(apply_overrides(d, chosen))
    by_name = {r.name: r for r in run.records}
    assert (by_name["po_master"].table_id, by_name["po_master"].form, by_name["po_master"].form_id) == (TABLE, None, None)
    assert by_name["vendor_master"].table_id == ROW and "`vendor_master`: available" in run.instructions
    assert {r.name: r.form for r in d.records}["po_master"] == "PO Master"  # the stored definition is unchanged


@pytest.mark.parametrize("bad", ["table:", "table:PO Master", f"list:{TABLE}"])
def test_a_broken_table_reference_is_refused(bad):
    with pytest.raises(ValueError, match="must be a form id, table:<table id> or agent:<table name>"):
        validate_overrides(builtin_definition("ap-invoice"), {"record_sources": {"po_master": bad}})


def test_a_master_is_a_form_or_a_table_not_both():
    with pytest.raises(DefinitionError):
        definition_from_dict(definition(tools=TOOLS, records=[{"name": "po_master", "form": "PO Master", "table_id": TABLE}]))


def test_only_an_administrator_puts_a_table_in_a_definition():
    linked = {"records": [{"name": "po_master", "table_id": TABLE}]}
    with pytest.raises(HTTPException):
        require_admin_for_new_links({}, linked, "tenant_user")
    require_admin_for_new_links({}, linked, "tenant_admin")
    require_admin_for_new_links(linked, linked, "tenant_user")
    require_admin_for_new_links({}, {"records": [{"name": "po_master", "form": "PO Master"}]}, "tenant_user")
