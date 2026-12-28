"""3-way matching in the AP Invoice agent: the invoice against what was received (an optional goods receipt master). Invented data; the
shipped checks and computed fields run through the real CEL engine. No LLM, no network, no database."""
import copy

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import builtin_definition  # noqa: E402
from app.agent_builder.definition import DefinitionError, definition_from_dict  # noqa: E402
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, resolve_text_search, validate_overrides  # noqa: E402
from app.agent_builder.tools import ToolContext  # noqa: E402
from app.agent_builder.tools.base import record_tool_result  # noqa: E402
from app.agent_builder.tools.builtin import submit_output  # noqa: E402
from app.agent_builder.validators.functions import has_number  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder.runner_support import definition  # noqa: E402
from tests.agent_builder.test_ap_invoice_definition import V, inv_line, invoice_output, not_found_output, other_output  # noqa: E402

TABLE = "85dc9cd7-63ef-4d19-a23e-b13159c87534"


# ------------------------------------------------------------------ when it is on
def for_run(**sources):
    d = builtin_definition("ap-invoice")
    return resolve_text_search(resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": sources})) if sources else d))


def test_only_a_workflow_with_a_goods_receipt_master_gets_the_text_and_the_lookups():
    off, on = for_run(gl_master=f"table:{TABLE}"), for_run(goods_receipt_master=f"table:{TABLE}")
    spec = {name: run.output.json_schema["properties"]["receipt_lookups"] for name, run in (("off", off), ("on", on))}
    assert "## Goods receipts" not in off.instructions and spec["off"]["computed"] == "null" and "from_source" not in spec["off"]
    assert on.instructions.count("## Goods receipts") == 1 and spec["on"]["from_source"] == "goods_receipt_master"
    assert all(r.instructions is None for r in on.records)  # in the prompt once
    assert not check_definition_validators(off) and not check_definition_validators(on)


def test_instructions_and_from_source_need_a_matching_master():
    with pytest.raises(DefinitionError, match="optional: true"):
        definition_from_dict(definition(tools=["submit_output", "find_record"], records=[{"name": "po", "form": "PO", "instructions": "x"}]))
    schema = {"type": "object", "properties": {"hits": {"type": "array", "from_tool": "find_record", "from_source": "other"}}}
    with pytest.raises(DefinitionError, match="from_source"):
        definition_from_dict(definition(tools=["submit_output", "find_record"], records=[{"name": "po", "form": "PO"}], output={"json_schema": schema}))


async def test_an_output_field_gets_only_the_calls_on_its_source():
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}, "hits": {"type": "array", "from_tool": "find_record", "from_source": "receipts"}}}
    d = definition_from_dict(definition(tools=["submit_output", "find_record"], validators=[], output={"json_schema": schema},
                                        records=[{"name": "receipts", "form": "R"}, {"name": "po", "form": "PO"}]))
    ctx = ToolContext(repo=None, agent_id="a", definition=d, output_schema=schema)
    for source in ("po", "receipts"):
        record_tool_result(ctx, "find_record", {"source": source}, {"from": source})
    assert (await submit_output({"output": {"ok": True}}, ctx))["accepted"] is True
    assert [c["result"] for c in ctx.accepted_output["hits"]] == [{"from": "receipts"}]


@pytest.mark.parametrize("entry, n, expected", [
    ({"Qty": 10}, 10.0, True), ({"Qty": "1,000.00"}, 1000, True), ({"Lines": [{"Qty": "2.5"}]}, 2.5, True),
    ({"Qty": 10, "Item": "A-7"}, 7, False), ({"Done": True}, 1, False), ({"Qty": None}, 0, False),
])
def test_has_number(entry, n, expected):
    assert has_number(entry, n) is expected


# ------------------------------------------------------------------ the result
def entry(record_id="r1", number="GR-1", paper=2, delivery=None, **more):
    rows = [{"Item": "Copy paper", "Qty Received": paper}] + ([{"Item": "Delivery", "Qty Received": delivery}] if delivery is not None else [])
    return {"record_id": record_id, "Receipt No": number, "PO Number": "PO-500", "Date": "2026-11-02", "Received": rows, **more}


def receipt(record_id="r1", number="GR-1", paper=2.0, invoice_line=1):
    return {"record_id": record_id, "receipt_number": number, "receipt_date": "2026-11-02",
            "lines": [{"description": "Copy paper", "quantity": paper, "invoice_line": invoice_line}]}


def found(*records, more=False, po="PO-500"):
    return {"arguments": {"source": "goods_receipt_master", "match": {"PO Number": po}},
            "result": {"found": bool(records), "count": len(records), "more": more, "records": list(records)}}


def matched(receipts, *calls, not_goods=(2,), base=invoice_output):
    return {**base(), "receipt_check": {"receipts": list(receipts), "not_goods": list(not_goods)}, "receipt_lookups": list(calls)}


async def result(out):
    done = await V.finalized(out)
    assert await V.issues(done) == []
    return done, done["ap_result"]["receipt_matching"]


async def test_everything_received_leaves_the_decision_and_the_reason():
    done, block = await result(matched([receipt()], found(entry())))
    assert block["status"] == "MATCHED" and block["receipts"] == [{"record_id": "r1", "receipt_number": "GR-1", "receipt_date": "2026-11-02"}]
    assert block["lines"] == [{"line_no": 1, "description": "Copy paper", "billed": 2, "received": 2, "status": "RECEIVED"},
                              {"line_no": 2, "description": "Delivery", "billed": 1, "received": 0, "status": "NOT_GOODS"}]
    assert done["decision"] == "MATCHED" and done["reason"] == invoice_output()["reason"]


async def test_billed_more_than_received_is_partially_matched_and_says_why():
    done, block = await result(matched([receipt(paper=1.0)], found(entry(paper=1))))
    assert block["status"] == "BILLED_MORE" and block["lines"][0]["status"] == "SHORT"
    assert block["reason"] == "Billed 2, received 1 of Copy paper."
    assert done["decision"] == "PARTIALLY_MATCHED" and done["reason"].endswith(block["reason"]) and done["ap_score"] == 100.0


async def test_several_receipts_are_added_up_and_quantities_may_be_text():
    out = matched([receipt(paper=1.5), receipt("r2", "GR-2", 0.5)], found(entry(paper="1.50")), found(entry(paper="1.50"), entry("r2", "GR-2", "0.5")))
    done, block = await result(out)
    assert block["status"] == "MATCHED" and block["lines"][0]["received"] == 2 and done["decision"] == "MATCHED"


async def test_lines_that_bill_the_same_po_line_share_what_was_received():
    def split():
        out = invoice_output()
        out["invoice"]["lines"] = [inv_line("ICP1001", "Copy paper", 1, 500.0, 500.0, "BOX", po_line=1, similarity=1.0)] * 2
        return copy.deepcopy(out)

    _, block = await result(matched([receipt()], found(entry()), not_goods=(), base=split))
    assert block["status"] == "MATCHED" and [x["billed"] for x in block["lines"]] == [2, 2]
    _, short = await result(matched([receipt(paper=1.0)], found(entry(paper=1)), not_goods=(), base=split))
    assert short["status"] == "BILLED_MORE" and short["reason"] == "Billed 2, received 1 of Copy paper, and 1 more line(s) billed above what was received."


async def test_no_receipt_no_goods_and_receipts_that_cannot_be_checked():
    done, block = await result(matched([], found()))
    assert block["status"] == "NO_RECEIPT" and done["decision"] == "PARTIALLY_MATCHED"
    done, block = await result(matched([], not_goods=(1, 2)))
    assert block["status"] == "NOT_NEEDED" and done["decision"] == "MATCHED"
    done, block = await result(matched([receipt(paper=1.0)], found(entry(paper=1), more=True)))
    assert block["status"] == "NOT_VERIFIED" and done["decision"] == "PARTIALLY_MATCHED"

    unreadable = matched([])
    unreadable["reason"] += " Goods receipts could not be read."
    assert (await result(unreadable))[1]["status"] == "NO_RECEIPT"


async def test_it_never_raises_a_decision_and_is_not_there_without_a_master():
    done = await V.finalized(matched([receipt()], found(entry()), base=not_found_output))
    assert done["decision"] == "NOT_MATCHED"
    off = await V.finalized(invoice_output())
    assert off["ap_result"]["receipt_matching"] is None and off["decision"] == "MATCHED"
    other = {**other_output(), "receipt_lookups": []}
    assert await V.issues(await V.finalized(other)) == [] and (await V.finalized(other))["ap_result"]["receipt_matching"] is None


async def test_a_master_with_one_row_per_received_item():
    flat = {"record_id": "r1", "Receipt No": "GR-1", "PO Number": "PO-500", "Item": "Copy paper", "Qty": 2}
    assert (await result(matched([receipt()], found(flat))))[1]["status"] == "MATCHED"


@pytest.mark.parametrize("vid, out", [
    ("A6-NO-RECEIPT-MASTER-IS-EMPTY", {**matched([receipt()]), "receipt_lookups": None}),
    ("A6-RECEIPTS-LOOKED-UP", matched([])),
    ("A6-RECEIPTS-LOOKED-UP", matched([], found(entry(), po="PO-999"))),  # another PO's receipts do not count
    ("A6-ALL-RECEIPTS-LISTED", matched([receipt()], found(entry(), entry("r2", "GR-2")))),
    ("A6-ALL-RECEIPTS-LISTED", matched([receipt(), receipt()], found(entry()))),
    ("A6-RECEIPT-FROM-MASTER", matched([receipt(paper=99.0)], found(entry()))),  # an invented quantity
    ("A6-RECEIPT-FROM-MASTER", matched([receipt(number="GR-9")], found(entry()))),
    ("A6-RECEIPT-FROM-MASTER", matched([receipt("r9")], found(entry("r9"), po="PO-999"))),
    ("A6-RECEIPT-LINES-COMPLETE", matched([receipt()], found(entry(delivery=1)))),
    ("A6-RECEIPT-LINE-EXISTS", matched([receipt(invoice_line=3)], found(entry()))),
    ("A6-RECEIPT-LINE-EXISTS", matched([receipt()], found(entry()), not_goods=(3,))),
])
async def test_each_check_catches_its_mistake(vid, out):
    assert vid in await V.issues(await V.finalized(out))


# ------------------------------------------------------------------ the comment agrees with the cards
@pytest.mark.parametrize("claim", ["Lines match; 3-way: OK.", "PO matched. Three-way match is fine.", "All goods were received."])
async def test_a_comment_that_calls_a_short_receipt_ok_is_sent_back(claim):
    out = matched([receipt(paper=1.0)], found(entry(paper=1)))
    out["reason"] = claim
    done = await V.finalized(out)
    assert "A6-COMMENT-AGREES-WITH-RECEIPTS" in await V.issues(done)
    out["reason"], out["ai_insight"] = "PO PO-500 found; totals agree.", claim
    assert "A6-COMMENT-AGREES-WITH-RECEIPTS" in await V.issues(await V.finalized(out))


async def test_a_comment_that_leaves_receipts_out_or_says_not_matched_passes():
    for text in ["PO PO-500 found; totals agree.", "3-way: not matched, billed more than received."]:
        out = matched([receipt(paper=1.0)], found(entry(paper=1)))
        out["reason"] = text
        assert "A6-COMMENT-AGREES-WITH-RECEIPTS" not in await V.issues(await V.finalized(out))
    out = matched([receipt()], found(entry()))  # everything received: saying so is true
    out["reason"] = "3-way: OK."
    assert "A6-COMMENT-AGREES-WITH-RECEIPTS" not in await V.issues(await V.finalized(out))


def test_an_old_copy_drops_the_false_claim_and_keeps_the_rest():
    from app.agent_builder.tools.builtin import drop_false_receipt_claims

    out = {"ap_receipt_lowers": True, "reason": "PO found. 3-way: OK. Billed 2, received 1 of Copy paper.",
           "ai_insight": "All lines were received", "ap_result": {"reason": "Lines match; 3-way: OK; totals agree.", "decision": "PARTIALLY_MATCHED"}}
    got = drop_false_receipt_claims(out)
    assert got["reason"] == "PO found. Billed 2, received 1 of Copy paper."
    assert got["ai_insight"] == ""
    assert got["ap_result"] == {"reason": "Lines match; totals agree.", "ai_insight": None, "decision": "PARTIALLY_MATCHED"}
    assert drop_false_receipt_claims({**out, "ap_receipt_lowers": False}) == {**out, "ap_receipt_lowers": False}
