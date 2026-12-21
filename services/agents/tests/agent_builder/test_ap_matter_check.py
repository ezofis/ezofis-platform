"""Matter validation in the AP Invoice agent: the matter (client case) on the invoice against an optional matter master. Invented data; the
shipped checks and computed fields run through the real CEL engine. No LLM, no network, no database."""
import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import builtin_definition  # noqa: E402
from app.agent_builder.definition import DefinitionError, definition_from_dict  # noqa: E402
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, resolve_text_search, validate_overrides  # noqa: E402
from app.agent_builder.tools import ToolContext  # noqa: E402
from app.agent_builder.tools.base import record_tool_result  # noqa: E402
from app.agent_builder.tools.builtin import submit_output  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder.runner_support import definition  # noqa: E402
from tests.agent_builder.test_ap_invoice_definition import V, invoice_output, no_matter, not_found_output, other_output  # noqa: E402

TABLE = "85dc9cd7-63ef-4d19-a23e-b13159c87534"
ENTRY = {"record_id": "r1", "Matter No": "M-1042", "Client": "Example Client", "Status": "Open"}


def test_only_a_workflow_with_a_matter_master_gets_the_text_and_the_lookups():
    d = builtin_definition("ap-invoice")
    off = resolve_text_search(resolve_optional_records(d))
    on = resolve_text_search(resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"matter_master": f"table:{TABLE}"}}))))
    assert "## Matter check" not in off.instructions and off.output.json_schema["properties"]["matter_lookups"]["computed"] == "null"
    assert on.instructions.count("## Matter check") == 1 and on.output.json_schema["properties"]["matter_lookups"]["from_source"] == "matter_master"
    assert not check_definition_validators(off) and not check_definition_validators(on)


async def test_a_run_without_the_optional_masters_is_not_asked_for_their_answers():
    """The whole path of a run: the answer without those fields is accepted, and the platform fills them in."""
    run = resolve_text_search(resolve_optional_records(builtin_definition("ap-invoice")))
    answer = {k: v for k, v in invoice_output().items() if k not in ("gl_lines", "receipt_check", "matter_check")}
    ctx = ToolContext(repo=None, agent_id="a", definition=run, output_schema=run.output.json_schema, validator=CelValidator(run))
    record_tool_result(ctx, "search_tickets", {"source": "this_workflow"}, {"count": 0, "found": False})
    ctx.called_tools.add("search_tickets")
    res = await submit_output({"output": answer}, ctx)
    assert res["accepted"] is True, res
    out = ctx.accepted_output
    assert (out["gl_lines"], out["receipt_check"], out["matter_check"]) == ([], {"receipts": [], "not_goods": []}, no_matter())
    assert out["decision"] == "MATCHED" and out["ap_result"]["gl_matching"] is None and out["ap_result"]["receipt_matching"] is None


def test_for_source_needs_a_master_and_a_value():
    for spec in ({"for_source": "nobody", "otherwise": "[]"}, {"for_source": "po"}):
        schema = {"type": "object", "properties": {"x": {"type": "array", **spec}}}
        with pytest.raises(DefinitionError, match="for_source"):
            definition_from_dict(definition(tools=["submit_output", "find_record"], records=[{"name": "po", "form": "PO"}], output={"json_schema": schema}))


def found(printed="M-1042", **more):
    return {"matter_id": printed, "found": True, "record_id": "r1", "matter_number": "M-1042", "client_name": "Example Client", "active": True, **more}


def lookup(*records, value="M-1042", field="Matter No"):
    return {"arguments": {"source": "matter_master", "match": {field: value}}, "result": {"count": len(records), "more": False, "records": list(records)}}


def checked(check, *calls, base=invoice_output):
    return {**base(), "matter_check": check, "matter_lookups": list(calls)}


async def result(out):
    done = await V.finalized(out)
    assert await V.issues(done) == []
    return done, done["ap_result"]["matter_validation"]


async def test_a_known_matter_leaves_the_decision():
    done, block = await result(checked(found(), lookup(ENTRY)))
    assert block == {"status": "MATCHED", "matter_id": "M-1042", "client_name": "Example Client", "needs_manual_entry": False,
                     "matter_master_match": {"record_id": "r1", "matter_id": "M-1042", "client_name": "Example Client", "active": True},
                     "validation_details": {"reason": "Matter M-1042 was found in the matter list."}}
    assert done["decision"] == "MATCHED" and done["reason"] == invoice_output()["reason"]


async def test_a_number_printed_without_its_prefix_and_a_number_stored_as_a_number():
    assert (await result(checked(found("1042"), lookup(value="1042"), lookup(ENTRY))))[1]["status"] == "MATCHED"
    stored = {**ENTRY, "Matter No": 1042}
    assert (await result(checked(found("1042", matter_number="1042"), lookup(stored, value="1042"))))[1]["status"] == "MATCHED"


@pytest.mark.parametrize("check, calls, status, reason, decision", [
    (found(active=False), [lookup({**ENTRY, "Status": "Closed"})], "INACTIVE", "Matter M-1042 is closed or not active.", "PARTIALLY_MATCHED"),
    (no_matter("M-77"), [lookup(value="M-77")], "NOT_IN_MASTER", "Matter M-77 is not in the matter list.", "PARTIALLY_MATCHED"),
    (no_matter(), [], "MISSING", "The invoice shows no matter number.", "MATCHED"),
])
async def test_what_lowers_the_decision_and_what_does_not(check, calls, status, reason, decision):
    done, block = await result(checked(check, *calls))
    assert (block["status"], block["validation_details"]["reason"], done["decision"]) == (status, reason, decision)
    assert block["needs_manual_entry"] is True and done["reason"].endswith(reason) is (decision != "MATCHED") and done["ap_score"] == 100.0


async def test_a_master_that_cannot_be_read_does_not_block_the_answer():
    out = checked(no_matter("M-77"))
    out["reason"] += " Matters could not be read."
    done, block = await result(out)
    assert block["status"] == "NOT_CHECKED" and done["decision"] == "PARTIALLY_MATCHED"


async def test_it_never_raises_a_decision_and_without_a_master_the_block_is_the_old_one():
    assert (await V.finalized(checked(found(), lookup(ENTRY), base=not_found_output)))["decision"] == "NOT_MATCHED"
    off = await V.finalized(invoice_output())
    assert off["ap_result"]["matter_validation"]["status"] == "NOT_PRESENT" and off["decision"] == "MATCHED"
    done, block = await result({**other_output(), "matter_lookups": []})
    assert block["status"] == "NOT_PRESENT" and done["decision"] == "NON_INVOICE"


@pytest.mark.parametrize("vid, out", [
    ("A7-NO-MATTER-MASTER-IS-EMPTY", {**invoice_output(), "matter_check": no_matter("M-1042")}),
    ("A7-NOT-FOUND-IS-EMPTY", checked({**no_matter("M-77"), "client_name": "Example Client"}, lookup(value="M-77"))),
    ("A7-MATTER-LOOKED-UP", checked(no_matter("M-77"))),
    ("A7-MATTER-LOOKED-UP", checked(no_matter("M-77"), lookup(value="Example Client", field="Client"))),
    ("A7-MATTER-FROM-MASTER", checked(found(client_name="Another Client"), lookup(ENTRY))),  # an invented client
    ("A7-MATTER-FROM-MASTER", checked(found(record_id="r9"), lookup(ENTRY))),
    ("A7-MATTER-FROM-MASTER", checked(found("M-77"), lookup(value="M-77"), lookup(ENTRY, value="Example Client", field="Client"))),  # another matter
    ("A7-FOUND-MATTER-IS-USED", checked(no_matter("M-1042"), lookup(ENTRY))),
])
async def test_each_check_catches_its_mistake(vid, out):
    assert vid in await V.issues(await V.finalized(out))
