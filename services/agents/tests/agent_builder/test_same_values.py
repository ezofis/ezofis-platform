"""Mismatches that say the same thing are dropped (same_values.py), and the AP result names the connected system a PO came from.
Invented data; the AP checks and computed fields run through the real CEL engine. No LLM, no network, no database."""
import copy

import pytest

from app.agent_builder.same_values import KEYWORD, drop_same, parse_answers, same_text
from app.agent_builder.tools import ToolContext
from app.agent_builder.tools.base import record_tool_result
from app.agent_builder.tools.builtin import submit_output
from app.agent_builder.validators.schema_info import strip_computed_schema

ADDR_INVOICE = "4528 Example Road\nSpringfield, CA 94303"
ADDR_MASTER = "4528 Example Road, Springfield, CA, 94303"

SCHEMA = {"type": "object", "properties": {"check": {"type": "object", "properties": {"mismatches": {
    "type": "array", KEYWORD: ["invoice_value", "master_value"],
    "items": {"type": "object", "properties": {"field": {"type": "string"}, "invoice_value": {"type": "string"}, "master_value": {"type": "string"}}}}}}}}


def mm(field, a, b):
    return {"field": field, "invoice_value": a, "master_value": b}


def out(*items):
    return {"check": {"mismatches": list(items)}}


class Judge:
    def __init__(self, answer=None, error=False):
        self.answer, self.error, self.calls = answer, error, []

    async def __call__(self, pairs):
        self.calls.append(pairs)
        if self.error:
            raise RuntimeError("model down")
        return self.answer


@pytest.mark.parametrize("a, b, same", [
    (ADDR_INVOICE, ADDR_MASTER, True), ("Example Ltd.", "EXAMPLE LTD", True), ("12-345", "12345", True),
    ("4528 Example Road", "4529 Example Road", False), ("", "", False), (None, "x", False), ("St", "Street", False),
])
def test_same_text(a, b, same):
    assert same_text(a, b) is same


async def test_the_same_text_is_dropped_without_a_model_call():
    judge = Judge([False])
    o, removed = await drop_same(SCHEMA, out(mm("address", ADDR_INVOICE, ADDR_MASTER), mm("tax_id", "111", "222")), judge)
    assert o["check"]["mismatches"] == [mm("tax_id", "111", "222")]
    assert removed == [{**mm("address", ADDR_INVOICE, ADDR_MASTER), "by": "text"}]
    assert judge.calls == [[{"field": "tax_id", "a": "111", "b": "222"}]]  # one call, only for what code could not decide


async def test_one_model_call_decides_the_rest():
    judge = Judge([True, False])
    items = [mm("address", "1 Example St", "1 Example Street"), mm("name", "Example Inc", "Other Corp")]
    o, removed = await drop_same(SCHEMA, out(*items), judge)
    assert len(judge.calls) == 1 and len(judge.calls[0]) == 2
    assert o["check"]["mismatches"] == [items[1]] and removed == [{**items[0], "by": "model"}]


@pytest.mark.parametrize("judge", [None, Judge(error=True), Judge(None), Judge([True]), Judge(["yes", True])])
async def test_without_a_clear_answer_every_difference_stays(judge):
    items = [mm("address", "1 Example St", "1 Example Street"), mm("name", "Example Inc", "Other Corp")]
    o, removed = await drop_same(SCHEMA, out(*copy.deepcopy(items)), judge)
    assert o["check"]["mismatches"] == items and removed == []


async def test_nothing_left_means_no_model_call():
    judge = Judge([True])
    o, _ = await drop_same(SCHEMA, out(mm("address", ADDR_INVOICE, ADDR_MASTER)), judge)
    assert o["check"]["mismatches"] == [] and judge.calls == []


@pytest.mark.parametrize("text, count, expected", [
    ('{"same": [true, false]}', 2, [True, False]), ('Sure: {"same": [true]} done', 1, [True]), ("[false]", 1, [False]),
    ('{"same": [true]}', 2, None), ("no", 1, None), ("", 1, None), ('{"same": ["true"]}', 1, None),
])
def test_parse_answers(text, count, expected):
    assert parse_answers(text, count) == expected


def test_the_model_is_not_shown_the_keyword():
    assert KEYWORD not in str(strip_computed_schema(SCHEMA))


# ------------------------------------------------------------------ the AP agent
pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import builtin_definition  # noqa: E402
from app.agent_builder.overrides import resolve_optional_records, resolve_text_search  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from tests.agent_builder.test_ap_invoice_definition import invoice_output, vendor_found  # noqa: E402


def ap_ctx(judge=None):
    d = resolve_text_search(resolve_optional_records(builtin_definition("ap-invoice")))  # a run whose workflow chose no optional master
    ctx = ToolContext(repo=None, agent_id="a", definition=d, output_schema=d.output.json_schema, validator=CelValidator(d))
    ctx.same_judge = judge
    ctx.called_tools.update(d.required_tools)
    return ctx


async def test_an_address_written_differently_is_not_a_vendor_mismatch():
    o = {**invoice_output(), "vendor_check": vendor_found()}
    o["vendor_check"]["mismatches"].append(mm("address", ADDR_INVOICE, ADDR_MASTER))
    ctx = ap_ctx(Judge([True]))
    assert (await submit_output({"output": o}, ctx))["accepted"] is True
    done = ctx.accepted_output
    assert done["vendor_check"]["mismatches"] == [] and done["ap_vendor_master_status"] == "ACTIVE"
    assert done["ap_result"]["supplier_validation"]["status"] == "ACTIVE"
    assert any(e.get("request", {}).get("event") == "same_values_dropped" for e in ctx.events)


async def test_a_real_vendor_difference_stays():
    o = {**invoice_output(), "vendor_check": vendor_found(tax_id="999999999RT0001")}
    o["vendor_check"]["mismatches"].append(mm("tax_id", "123456789RT0001", "999999999RT0001"))
    ctx = ap_ctx(Judge([False]))
    assert (await submit_output({"output": o}, ctx))["accepted"] is True
    assert ctx.accepted_output["ap_result"]["supplier_validation"]["status"] == "MISMATCH"


def po_call(found=True, system=None):
    result = {"source": "po_master", "found": found, "count": int(found), "records": []}
    if system:
        result["system"] = system
    return {"source": "po_master", "match": {"PO Number": "PO-1"}}, result


@pytest.mark.parametrize("calls, label", [
    ([], "EZOFIS DB"),
    ([po_call()], "EZOFIS DB"),
    ([po_call(system="QuickBooks")], "QuickBooks"),
    ([po_call(found=False, system="QuickBooks"), po_call(system="QuickBooks")], "QuickBooks"),
])
async def test_the_result_names_where_the_po_was_read(calls, label):
    ctx = ap_ctx()
    for args, result in calls:
        record_tool_result(ctx, "find_record", args, result)
    assert (await submit_output({"output": invoice_output()}, ctx))["accepted"] is True
    assert ctx.accepted_output["ap_result"]["source_type"] == label
