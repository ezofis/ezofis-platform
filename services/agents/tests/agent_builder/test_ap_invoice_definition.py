"""AP Invoice (generic AP agent, Phase 4a-4c): the directory-form definition, the output contract and the AP result it builds.

The AP result (``ap_result``) is what a node with ``apResult`` stores for the AP screens, so it must have the shape the old AP agent
writes (``build_aiagent_response``), and the PO match score must follow the old agent's rules (``po_match``: PO found 30, supplier up to
30, totals within 2 % 30, lines up to 10; ``_field_score`` for every number), and the 4c checks must give what the old ``vendor_validate``,
``backorder_detect`` and ``payment_terms`` give on the same invoice (the tests run them). Runs the shipped validators and computed fields through the
REAL CEL engine. No model, no network, synthetic data only."""
import copy
import json
import re
from typing import Any, Optional

import pytest

pytest.importorskip("cel_expr_python")

import jsonschema  # noqa: E402

from app.agent_builder.builtin import BUILTIN_DIR, builtin_definition, builtin_definition_dict, builtin_definition_text, builtin_path  # noqa: E402
from app.agent_builder.builtin.directory import load_directory_dict  # noqa: E402
from app.agent_builder.contracts import ValidationContext  # noqa: E402
from app.agent_builder.definition import load_definition  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from app.agent_builder.validators.schema_info import strip_computed_schema  # noqa: E402
from app.ap_skills.agent_validation_response import _field_score, build_aiagent_response  # noqa: E402

AGENT = "ap-invoice"
DECISIONS = ["MATCHED", "PARTIALLY_MATCHED", "NOT_MATCHED", "DUPLICATE", "NON_INVOICE"]
MODEL_KEYS = {"doc_type", "reason", "ai_insight", "confidence", "invoice", "po", "vendor_similarity", "terms", "duplicate", "vendor_check", "gl_lines",
              "receipt_check", "matter_check"}
COMPUTED_KEYS = {"decision", "ap_label", "ap_payment_terms", "ap_extracted", "ap_result", "ap_inv_amount", "ap_total_delta", "ap_total_score",
                 "ap_name_similarity", "ap_vendor_similarity", "ap_vendor_score", "ap_has_line_rows", "ap_line_average", "ap_score_raw", "ap_score", "po_decision", "ap_field_matching",
                 "ap_line_matching", "ap_po_row", "ap_terms_raw", "ap_date_order", "ap_due_from_terms", "ap_due_date", "ap_po_date", "ap_supplier_status",
                 "ap_vendor_master_status", "ap_supplier_validation", "ap_invoice_errors", "ap_missing_lines", "ap_back_order", "ap_checked_decision",
                 "ap_duplicate_of", "ap_gl_matching", "ap_po_system", "ap_receipt_calls", "ap_receipt_lines", "ap_receipt_rows", "ap_receipt_status",
                 "ap_receipt_lowers", "ap_receipt_reason", "ap_receipt_matching", "ap_matter_status", "ap_matter_lowers", "ap_matter_reason", "ap_matter_validation"}
TOOL_KEYS = {"searches", "gl_searches", "po_lookups", "receipt_lookups", "matter_lookups", "po_adds"}  # filled by the platform from the run's tool calls (``from_tool``)
VALIDATORS = {"A1-NON-INVOICE-NO-LINES", "A1-LINE-HAS-CONTENT", "A1-INVOICE-HAS-NUMBER-OR-TOTAL", "A1-NO-LABEL-IN-ADDRESS",
              "A1-NO-LABEL-IN-BUYER", "A1-VENDOR-ADDRESS-NOT-BILL-TO",
              "A2-NON-INVOICE-NO-PO", "A2-NO-PO-IS-EMPTY", "A2-PO-LOOKED-UP", "A2-SANDBOX-PO-ADDED", "A2-FOUND-PO-HAS-NUMBER", "A2-PO-LINE-EXISTS", "A2-NO-PO-LINE-NO-SIMILARITY",
              "A3-DUPLICATE-NEEDS-INVOICE-NUMBER", "A3-DUPLICATE-ONE-KIND", "A3-TERMS-DAYS", "A3-INVOICE-DATE-ISO", "A3-INVOICE-DATE-ISO-HAS-SOURCE",
              "A4-NON-INVOICE-NOT-CHECKED", "A4-NOT-FOUND-IS-EMPTY", "A4-FOUND-HAS-RECORD", "A4-MISMATCH-VALUES-DIFFER",
              "A4-MISMATCH-ONCE-PER-FIELD",
              "A5-NO-GL-MASTER-IS-EMPTY", "A5-GL-SEARCHED", "A5-GL-LINE-ONCE", "A5-GL-FROM-MASTER",
              "A6-NO-RECEIPT-MASTER-IS-EMPTY", "A6-RECEIPTS-LOOKED-UP", "A6-ALL-RECEIPTS-LISTED", "A6-RECEIPT-FROM-MASTER", "A6-COMMENT-AGREES-WITH-RECEIPTS",
              "A6-RECEIPT-LINES-COMPLETE", "A6-RECEIPT-LINE-EXISTS",
              "A7-NO-MATTER-MASTER-IS-EMPTY", "A7-NOT-FOUND-IS-EMPTY", "A7-MATTER-LOOKED-UP", "A7-MATTER-FROM-MASTER", "A7-FOUND-MATTER-IS-USED"}


def definition():
    return builtin_definition(AGENT)


def inv_line(item_no, description, quantity, rate, amount, uom="EA", po_line: Optional[int] = None, similarity=0.0):
    return {"item_no": item_no, "description": description, "quantity": quantity, "uom": uom, "rate": rate, "line_amount": amount,
            "po_line": po_line, "description_similarity": similarity}


def po_line(item_no, description, quantity, rate, amount, uom="EA"):
    return {"item_no": item_no, "description": description, "quantity": quantity, "uom": uom, "rate": rate, "line_amount": amount}


def no_po() -> dict[str, Any]:
    return {"found": False, "record_id": "", "po_number": "", "vendor": "", "vendor_code": "", "po_date": "", "terms": "", "currency": "",
            "total": None, "total_is_gross": False, "lines": []}


def not_checked() -> dict[str, Any]:
    """No vendor master in the run (the workflow chose none): the supplier is checked against the PO only."""
    return {"checked": False, "found": False, "matched_by": "", "invoice_tax_id": "", "invoice_vendor_code": "", "record_id": "",
            "master": {"name": "", "tax_id": "", "vendor_code": "", "address": "", "active": None}, "mismatches": []}


def vendor_found(**master) -> dict[str, Any]:
    """The supplier found in the vendor master by its vendor code, every detail agreeing."""
    return {"checked": True, "found": True, "matched_by": "vendor_code", "invoice_tax_id": "123456789RT0001", "invoice_vendor_code": "VND001",
            "record_id": "7", "mismatches": [],
            "master": {"name": "Example Supplies Ltd", "tax_id": "123456789RT0001", "vendor_code": "VND001", "address": "1 Example Road, Toronto",
                       "active": True, **master}}


def no_matter(printed: str = "") -> dict[str, Any]:
    return {"matter_id": printed, "found": False, "record_id": "", "matter_number": "", "client_name": "", "active": None}


def invoice_output() -> dict[str, Any]:
    """An invoice whose PO is in the master and agrees on everything: score 100, MATCHED."""
    return {
        "doc_type": "invoice",
        "reason": "PO PO-500 found; supplier, total and both lines agree.",
        "ai_insight": "Example Supplies INV-1001 for 1250.50 matches PO-500; ready to approve.",
        "confidence": 0.9,
        "invoice": {
            "document_type": "INVOICE", "invoice_number": "INV-1001", "po_number": "PO-500", "po_date": "2026-10-20",
            "vendor": "Example Supplies Ltd", "vendor_address": "1 Example Road, Toronto", "buyer": "Pat Example",
            "bill_to_address": "10 Buyer Street, Toronto", "notes": "Deliver against PO PO-500.", "ship_to_address": "", "currency": "CAD", "terms": "Net 30", "invoice_date": "2026-11-01", "invoice_date_iso": "2026-11-01", "due_date": "",
            "subtotal": 1106.64, "tax": 143.86, "total": 1250.5,
            "lines": [
                inv_line("ICP1001", "Copy paper", 2, 500.0, 1000.0, "BOX", po_line=1, similarity=1.0),
                inv_line("", "Delivery", 1, 106.64, 106.64, "", po_line=2, similarity=1.0),
            ],
        },
        "po": {
            "found": True, "record_id": "42", "po_number": "PO-500", "vendor": "Example Supplies Ltd", "vendor_code": "VND001",
            "po_date": "2026-10-20", "terms": "Net 30", "currency": "CAD", "total": 1250.5, "total_is_gross": False,
            "lines": [po_line("ICP1001", "Copy paper", 2, 500.0, 1000.0, "BOX"), po_line("", "Delivery", 1, 106.64, 106.64, "")],
        },
        "vendor_similarity": 1.0,
        "terms": {"basis": "NET", "net_days": 30},
        "duplicate": {"duplicate_of": "", "possible_duplicate_of": ""},
        "vendor_check": not_checked(),
        "gl_lines": [],
        "receipt_check": {"receipts": [], "not_goods": []},
        "matter_check": no_matter(),
    }


def not_found_output() -> dict[str, Any]:
    out = invoice_output()
    out.update(reason="PO PO-500 was not found.", po=no_po(), vendor_similarity=0.0)
    for l in out["invoice"]["lines"]:
        l.update(po_line=None, description_similarity=0.0)
    return out


def other_output() -> dict[str, Any]:
    out = not_found_output()
    out.update(doc_type="other", reason="This is a packing list, not an invoice.", ai_insight="Packing list - no invoice to process.")
    out["invoice"] = {**out["invoice"], "document_type": "PACKING LIST", "invoice_number": "", "subtotal": None, "tax": None, "total": None, "lines": []}
    return out


class Harness:
    def __init__(self):
        self.d = definition()
        self.v = CelValidator(self.d)
        self.ctx = ValidationContext(agent=self.d.agent, lookup=None, rule_ids=frozenset(), tables=frozenset())

    async def finalized(self, out):
        return (await self.v.finalize(copy.deepcopy(out), self.ctx)).output

    async def issues(self, out, severity="error"):
        return sorted({i.id for i in await self.v.validate(copy.deepcopy(out), self.ctx) if i.severity == severity})


V = Harness()


# ------------------------------------------------------------------ definition and contract
def test_definition_loads_as_a_directory():
    d = definition()
    assert builtin_path(AGENT).is_dir() and d.agent == AGENT and d.kind == "decide" and d.model.source == "tenant_default"
    from app.agent_builder.tools import IMPLEMENTED

    assert set(d.tools) <= IMPLEMENTED and {"read_document", "load_skill", "find_record", "submit_output"} <= set(d.tools)
    assert "search_tickets" in d.tools and [(t.name, t.workflow, t.workflow_id) for t in d.tickets] == [("this_workflow", None, None)]  # this workflow
    assert [(r.name, r.form, r.optional) for r in d.records] == [("po_master", "PO Master", None), ("vendor_master", None, True), ("gl_master", None, True), ("goods_receipt_master", None, True),
                                                              ("matter_master", None, True)]
    assert not d.records[0].fields and not d.records[1].fields  # every field is read; the vendor master is chosen per workflow
    assert d.inputs.documents == ["documents"]
    assert d.output.routing.field == "decision" and d.output.routing.map == {k: k for k in DECISIONS}
    assert set(d.display.status_map) == set(DECISIONS)
    assert d.display.headline_amount_field == "invoice.total" and d.display.reference_field == "invoice.invoice_number"
    assert {s.name for s in d.skills} == {"classify-document", "read-invoice", "po-match", "duplicates", "payment-terms", "output-fields", "vendor-check"} and all(s.mode == "always" for s in d.skills)


def test_directory_loader_is_stable():
    assert builtin_definition_dict(AGENT) == load_directory_dict(BUILTIN_DIR / AGENT)
    assert load_definition(builtin_definition_text(AGENT)).to_dict() == definition().to_dict()  # the text an import stores
    ids = [v.id for v in definition().validators]
    assert len(ids) == len(set(ids)) and all(re.match(r"^A[1-9]-[A-Z0-9-]+$", i) for i in ids)


def test_output_schema_model_part_and_computed_part():
    s = definition().output.json_schema
    jsonschema.Draft202012Validator.check_schema(s)
    assert set(s["required"]) == MODEL_KEYS and set(s["properties"]) == MODEL_KEYS | COMPUTED_KEYS | TOOL_KEYS
    assert all(s["properties"][k].get("computed") for k in COMPUTED_KEYS)
    assert s["properties"]["searches"]["from_tool"] == "search_tickets"
    assert s["properties"]["decision"]["enum"] == DECISIONS
    # What the model is asked for: no decision, no AP result, no scores, no line numbers.
    model = strip_computed_schema(s)
    assert set(model["properties"]) == MODEL_KEYS and "decision" not in model["properties"]
    line = model["properties"]["invoice"]["properties"]["lines"]["items"]["properties"]
    assert set(line) == {"item_no", "description", "quantity", "uom", "rate", "line_amount", "po_line", "description_similarity"}
    po_lines = model["properties"]["po"]["properties"]["lines"]["items"]["properties"]
    assert set(po_lines) == {"item_no", "description", "quantity", "uom", "rate", "line_amount"}  # line_no is numbered by the platform
    # Dates: the model writes them as printed; the platform converts the invoice date.
    header = model["properties"]["invoice"]["properties"]
    assert "invoice_date_iso" not in header and {"invoice_date", "due_date", "po_date"} <= set(header)


def test_output_fields_skill_lists_every_key_the_model_sends():
    d = definition()
    shape = next(s.body for s in d.skills if s.name == "output-fields")
    # The answer of an optional master is described with that master, so only a run that has it reads about it.
    shape += " ".join(r.instructions or (r.text_search.instructions if r.text_search else "") for r in d.records)
    assert all(f"`{k}`" in shape for k in MODEL_KEYS)
    line_keys = set(d.output.json_schema["properties"]["invoice"]["properties"]["lines"]["items"]["required"])
    assert all(f"`{k}`" in shape for k in line_keys)
    po_skill = next(s.body for s in d.skills if s.name == "po-match")
    assert all(f"`{k}`" in po_skill for k in d.output.json_schema["properties"]["po"]["required"] if k not in {"found"}) and "`po_master`" in po_skill


def test_prompt_is_bounded_and_text_is_synthetic():
    from app.agent_builder.runner.prompt import build_system_prompt

    from app.agent_builder.overrides import apply_overrides, resolve_optional_records, resolve_text_search

    d = definition()
    every_master = {r.name: "table:85dc9cd7-63ef-4d19-a23e-b13159c87534" for r in d.records if r.optional}
    for sources, limit in (({}, 30_000), (every_master, 42_000)):
        run = resolve_text_search(resolve_optional_records(apply_overrides(d, {"record_sources": sources})))
        prompt = build_system_prompt(run, {}, {}, run.output.json_schema)
        assert len(prompt) < limit
        for answer in ("gl_lines", "receipt_check", "matter_check"):  # asked only of a run that has the master
            assert (answer in prompt) is bool(sources)
    text = " ".join([d.instructions, *[s.body for s in d.skills]])
    assert "@" not in text  # no real addresses or mailboxes in the shipped text


def test_static_publish_check():
    assert [str(i) for i in check_definition_validators(definition(), known_rule_ids=set(), known_tables=set())] == []


@pytest.mark.parametrize("make", [invoice_output, not_found_output, other_output])
def test_samples_fit_the_schema(make):
    jsonschema.validate(make(), definition().output.json_schema)


# ------------------------------------------------------------------ validators
@pytest.mark.parametrize("make", [invoice_output, not_found_output, other_output])
async def test_valid_answers_pass_every_validator(make):
    assert await V.issues(make()) == [] and await V.issues(make(), "warn") == []


def _add_empty_line(o):
    o["invoice"]["lines"].append(inv_line("", "", None, None, None, ""))


@pytest.mark.parametrize(
    "vid, make, breaks",
    [
        ("A1-NON-INVOICE-NO-LINES", not_found_output, lambda o: o.update(doc_type="other")),
        ("A1-LINE-HAS-CONTENT", invoice_output, _add_empty_line),
        ("A2-NON-INVOICE-NO-PO", other_output, lambda o: o.update(po=invoice_output()["po"])),
        ("A2-NO-PO-IS-EMPTY", not_found_output, lambda o: o.update(vendor_similarity=0.7)),
        ("A2-NO-PO-IS-EMPTY", not_found_output, lambda o: o["invoice"]["lines"][0].update(po_line=1, description_similarity=1.0)),
        ("A2-PO-LOOKED-UP", not_found_output, lambda o: o.update(reason="Read the invoice; duplicate search did not work.")),
        ("A2-FOUND-PO-HAS-NUMBER", invoice_output, lambda o: o["po"].update(record_id="")),
        ("A2-PO-LINE-EXISTS", invoice_output, lambda o: o["invoice"]["lines"][1].update(po_line=3)),
        ("A2-NO-PO-LINE-NO-SIMILARITY", invoice_output, lambda o: o["invoice"]["lines"][1].update(po_line=None)),
    ],
)
async def test_each_error_validator_catches_its_mistake(vid, make, breaks):
    out = make()
    breaks(out)
    assert vid in await V.issues(out)


async def test_invoice_with_nothing_read_is_a_warning():
    out = invoice_output()
    out["invoice"].update(invoice_number="", total=None)
    assert "A1-INVOICE-HAS-NUMBER-OR-TOTAL" in await V.issues(out, "warn")
    assert "A1-INVOICE-HAS-NUMBER-OR-TOTAL" not in await V.issues(out)


def test_every_shipped_validator_is_tested():
    assert {v.id for v in definition().validators} == VALIDATORS


# ------------------------------------------------------------------ the PO match score and decision (the old agent's rules)
async def test_full_match_scores_100_and_is_matched():
    done = await V.finalized(invoice_output())
    assert done["ap_score"] == 100.0 and done["po_decision"] == "MATCHED" and done["decision"] == "MATCHED" and done["ap_label"] == "Matched"
    assert [l["line_score"] for l in done["invoice"]["lines"]] == [100.0, 100.0]


async def test_po_not_found_scores_0_and_is_not_matched():
    done = await V.finalized(not_found_output())
    assert done["ap_score"] == 0.0 and done["decision"] == "NOT_MATCHED"
    assert done["ap_field_matching"] == [] and done["ap_line_matching"] == [] and done["ap_po_row"] is None
    assert done["ap_result"]["source_type"] == "Not validated"


@pytest.mark.parametrize(
    "change, score, decision",
    [
        # supplier only 80 % alike: 30 + 24 + 30 + 10 = 94, but the supplier check (< 0.85 = MISMATCH) makes it NOT_MATCHED, as in the old agent
        (lambda o: o.update(vendor_similarity=0.8), 94.0, "NOT_MATCHED"),
        # supplier the same, PO total 3 % off: no 30 for the totals -> 70
        (lambda o: o["po"].update(total=1288.0), 70.0, "PARTIALLY_MATCHED"),
        # PO total within the 2 % tolerance still counts
        (lambda o: o["po"].update(total=1270.0), 100.0, "MATCHED"),
        # different supplier and different total: 30 + 0 + 0 + 10 = 40
        (lambda o: (o.update(vendor_similarity=0.0), o["po"].update(total=2000.0)), 40.0, "NOT_MATCHED"),
        # no PO amount in the master: 30 + 30 + 0 + 10 = 70 (and never MATCHED without a PO amount)
        (lambda o: o["po"].update(total=None), 70.0, "PARTIALLY_MATCHED"),
        # a decision sent by the model is replaced
        (lambda o: o.update(decision="NOT_MATCHED"), 100.0, "MATCHED"),
    ],
)
async def test_score_and_decision_follow_the_old_rules(change, score, decision):
    out = invoice_output()
    change(out)
    done = await V.finalized(out)
    assert done["ap_score"] == score and done["decision"] == decision and done["ap_result"]["score"] == score


async def test_line_scores_follow_the_old_number_rules():
    out = invoice_output()
    out["invoice"]["lines"][0].update(quantity=2, rate=520.0, line_amount=1040.0)  # price 4 % over (80), amount 4 % over (80)
    out["invoice"]["lines"][1].update(po_line=None, description_similarity=0.0)  # freight not on the PO
    done = await V.finalized(out)
    first, second = done["invoice"]["lines"]
    assert (first["description_score"], first["quantity_score"], first["price_score"], first["amount_score"]) == (100.0, 100.0, 80.0, 80.0)
    assert first["line_score"] == 90.0
    assert second["line_score"] == 0.0 and second["po_description"] is None
    # 30 + 30 + totals (1250.5 vs 1250.5) 30 + 10 x average 45 % = 94.5
    assert done["ap_line_average"] == 45.0 and done["ap_score"] == 94.5


@pytest.mark.parametrize("a, b", [(100, 100), (100, 100.9), (100, 101.5), (100, 104), (100, 106), (0, 0), (5, 0), (None, 3), (None, None), (2, 2.0)])
async def test_number_score_equals_the_old_field_score(a, b):
    out = invoice_output()
    # no unit price on the invoice line, so the read quantity is used as it is (see test_quantity_used_by_the_checks)
    out["invoice"]["lines"][0].update(quantity=a, rate=None)
    out["po"]["lines"][0].update(quantity=b)
    done = await V.finalized(out)
    assert done["invoice"]["lines"][0]["quantity_score"] == _field_score(a, b, kind="number")


async def test_gross_po_amount_is_compared_with_the_amount_before_tax():
    out = invoice_output()
    out["po"].update(total=1106.64, total_is_gross=True)
    done = await V.finalized(out)
    assert done["ap_inv_amount"] == 1106.64 and done["ap_total_score"] == 100.0 and done["ap_score"] == 100.0
    out["invoice"]["subtotal"] = None  # no subtotal printed: total minus tax
    assert (await V.finalized(out))["ap_inv_amount"] == 1106.64


async def test_duplicate_and_non_invoice_decisions():
    out = invoice_output()
    out["duplicate"]["duplicate_of"] = "INV-1001"
    assert (await V.finalized(out))["decision"] == "DUPLICATE"
    done = await V.finalized(other_output())
    assert done["decision"] == "NON_INVOICE" and done["ap_label"] == "Non-Invoice"


def search(match: dict[str, Any], count: int) -> dict[str, Any]:
    """One search_tickets call as the platform keeps it (``searches``)."""
    return {"arguments": {"match": match}, "result": {"found": count > 0, "count": count, "tickets": [{"id": "t1"}] * count}}


async def test_earlier_ticket_with_the_same_invoice_number_is_a_duplicate_even_when_the_model_missed_it():
    out = invoice_output()  # the model left duplicate.duplicate_of empty
    out["searches"] = [search({"Invoice No": " inv-1001 "}, 1)]
    done = await V.finalized(out)
    assert done["ap_duplicate_of"] == "INV-1001" and done["decision"] == "DUPLICATE" and done["ap_label"] == "Duplicate"
    assert done["reason"].startswith("Duplicate of an earlier ticket with invoice number INV-1001. ")


async def test_a_search_with_no_hit_or_another_number_is_not_a_duplicate():
    for searches in ([search({"Invoice No": "INV-1001"}, 0)], [search({"Invoice No": "INV-9999"}, 2)], [search({"PO Number": "PO-500"}, 3)], []):
        out = invoice_output()
        out["searches"] = searches
        done = await V.finalized(out)
        assert done["ap_duplicate_of"] == "" and done["decision"] == "MATCHED", searches
        assert not done["reason"].startswith("Duplicate of")


async def test_the_model_s_own_duplicate_is_kept_and_a_non_invoice_is_never_a_duplicate():
    out = invoice_output()
    out["duplicate"]["duplicate_of"] = "INV-1001"
    out["searches"] = [search({"Invoice No": "INV-1001"}, 1)]
    done = await V.finalized(out)
    assert done["ap_duplicate_of"] == "INV-1001" and not done["reason"].startswith("Duplicate of")  # the model said it already
    other = other_output()
    other["searches"] = [search({"Invoice No": "INV-1001"}, 1)]
    done = await V.finalized(other)
    assert done["ap_duplicate_of"] == "" and done["decision"] == "NON_INVOICE"


# ------------------------------------------------------------------ the AP result (parity with the old AP agent)
def old_invoice(out: dict[str, Any]) -> dict[str, Any]:
    """The same invoice in the old agent's extraction keys."""
    inv = out["invoice"]
    return {
        "doc_type": out["doc_type"], "Document Type": inv["document_type"],
        "invoice_number": inv["invoice_number"], "po_number": inv["po_number"], "po_date": inv["po_date"], "vendor": inv["vendor"],
        "vendor_address": inv["vendor_address"], "buyer": inv["buyer"], "ship_to_address": inv["ship_to_address"], "currency": inv["currency"],
        "terms": inv["terms"], "invoice_date": inv["invoice_date"], "due_date": inv["due_date"], "total": inv["total"], "tax": inv["tax"],
        "subtotal": inv["subtotal"],
        "line_items": [{"item_no": l["item_no"], "description": l["description"], "qty": l["quantity"], "uom": l["uom"], "price": l["rate"],
                        "amount": l["line_amount"]} for l in inv["lines"]],
    }


def old_po(out: dict[str, Any]) -> Optional[dict[str, Any]]:
    po = out["po"]
    if not po["found"]:
        return None
    return {"po_number": po["po_number"], "vendor": po["vendor"], "supplier_id": po["vendor_code"], "po_date": po["po_date"], "terms": po["terms"],
            "currency": po["currency"], "total": po["total"], "itemId": po["record_id"], "source": "form",
            "lines": [{"item_no": l["item_no"], "description": l["description"], "quantity": l["quantity"], "uom": l["uom"], "rate": l["rate"],
                       "line_amount": l["line_amount"]} for l in po["lines"]]}


def same_value(old: Any, new: Any) -> bool:
    """The old agent writes amounts as text ('1250.50', '2'); the new one keeps numbers. Anything else must be equal."""
    if isinstance(new, (int, float)) and not isinstance(new, bool) and isinstance(old, (str, int, float)) and not isinstance(old, bool):
        try:
            return abs(float(old) - float(new)) < 0.005
        except ValueError:
            return False
    return old == new


class NoMasters:
    """The old agent's EZOFIS client with no vendor master (as on a tenant without one)."""

    async def lookup_vendor(self, **_):
        return None


async def old_artifacts(out: dict[str, Any], done: dict[str, Any]) -> dict[str, Any]:
    """What the old agent's default checks store for the same invoice and PO (vendor_validate and backorder_detect run for real;
    the duplicate artifact is built from the same finding, since the old history lookup is not available here)."""
    from types import SimpleNamespace

    from app.ap_skills import backorder_detect, vendor_validate
    from app.ap_skills.types import ApContext

    po = old_po(out)
    pairs = {str(i): int(l["po_line"]) - 1 for i, l in enumerate(out["invoice"]["lines"]) if l.get("po_line")}
    artifacts: dict[str, Any] = {}
    if po:
        artifacts["po_match"] = {"po": po, "score": done["ap_score"], "decision": done["po_decision"], "line_pairs": {"invoice_to_po": pairs}}
    ctx = ApContext(tenant_id="t", item_key="k", run_id="r", session_id="s", invoice_json=old_invoice(out), artifacts=artifacts,
                    settings=SimpleNamespace(), ezofis=NoMasters())
    if out["doc_type"] == "invoice":
        artifacts["vendor_validate"] = (await vendor_validate.run(ctx)).data
        if po:
            artifacts["backorder_detect"] = (await backorder_detect.run(ctx)).data
    dup = out["duplicate"]
    if dup["duplicate_of"] or dup["possible_duplicate_of"]:
        artifacts["duplicate_detect"] = {"is_duplicate_invoice": bool(dup["duplicate_of"]), "duplicate_of": dup["duplicate_of"] or None,
                                         "possible_duplicate_of": dup["possible_duplicate_of"] or None}
    return artifacts


async def old_response(out: dict[str, Any], done: dict[str, Any]) -> dict[str, Any]:
    return build_aiagent_response(decision=done["decision"], reason=out["reason"], artifacts=await old_artifacts(out, done), invoice=old_invoice(out),
                                  ai_insight=out["ai_insight"], source_type=done["ap_result"]["source_type"])


@pytest.mark.parametrize("make", [invoice_output, not_found_output, other_output])
async def test_ap_result_has_the_old_agents_shape(make):
    out = make()
    done = await V.finalized(out)
    new, old = dict(done["ap_result"]), await old_response(out, done)
    if new.get("po_row") is None:  # the old agent leaves the key out when there is no PO
        new = {k: v for k, v in new.items() if k != "po_row"}
    assert new.pop("gl_matching") is None and new.pop("receipt_matching") is None  # this agent's own blocks; null without their masters
    assert set(new) == set(old), (set(new) ^ set(old))
    for key in ("decision", "reason", "ai_insight", "score", "invoice_errors", "back_order", "matter_validation", "supplier_validation", "payment_terms"):
        assert same_value(old[key], new[key]) if key == "score" else new[key] == old[key], (key, old[key], new[key])
    new_x, old_x = new["Extracted Invoice JSON"], old["Extracted Invoice JSON"]
    assert set(new_x) == set(old_x) == {"invoice_header", "Line Item"}
    assert set(new_x["invoice_header"]) == set(old_x["invoice_header"])
    for k, v in new_x["invoice_header"].items():
        assert same_value(old_x["invoice_header"][k], v), (k, old_x["invoice_header"][k], v)
    assert len(new_x["Line Item"]) == len(old_x["Line Item"])
    for o, n in zip(old_x["Line Item"], new_x["Line Item"]):
        assert set(o) == set(n) and all(same_value(o[k], n[k]) for k in n), (o, n)


def _rows_equal(old_rows, new_rows):
    assert len(old_rows) == len(new_rows), (old_rows, new_rows)
    for o, n in zip(old_rows, new_rows):
        assert set(o) == set(n), (o, n)
        for k in n:
            if isinstance(n[k], dict):
                assert set(o[k]) == set(n[k]) and all(same_value(o[k][x], n[k][x]) for x in n[k]), (k, o[k], n[k])
            else:
                assert same_value(o[k], n[k]), (k, o[k], n[k])


@pytest.mark.parametrize(
    "change",
    [
        lambda o: None,
        lambda o: o["invoice"]["lines"][0].update(rate=520.0, line_amount=1040.0),
        lambda o: o["po"].update(total=1288.0, currency=""),
        lambda o: o["invoice"]["lines"][1].update(po_line=None, description_similarity=0.0),
    ],
)
async def test_field_and_line_matching_rows_equal_the_old_agents(change):
    out = invoice_output()
    change(out)
    done = await V.finalized(out)
    old = await old_response(out, done)
    _rows_equal(old["debug"]["Side-by-side Field Matching"], done["ap_result"]["debug"]["Side-by-side Field Matching"])
    old_lines = old["debug"]["Side-by-side Line Item matching"]
    if out["invoice"]["lines"][1]["po_line"] is None:
        # The old agent pairs lines itself by description; the new one uses the model's pairing, so compare only the paired line.
        old_lines = old_lines[:1]
        _rows_equal(old_lines, done["ap_result"]["debug"]["Side-by-side Line Item matching"][:1])
    else:
        _rows_equal(old_lines, done["ap_result"]["debug"]["Side-by-side Line Item matching"])


async def test_po_row_carries_the_old_agents_fields():
    out = invoice_output()
    done = await V.finalized(out)
    new, old = done["ap_result"]["po_row"], (await old_response(out, done))["po_row"]
    for k, v in new.items():
        if k == "PO Line Item Mapped":
            continue
        assert k in old and same_value(old[k], v), (k, old.get(k), v)
    for o, n in zip(old["PO Line Item Mapped"], new["PO Line Item Mapped"]):
        for k, v in n.items():
            if v in ("", None):  # the old agent leaves out empty cells
                assert k not in o or o[k] in ("", None)
            else:
                assert k in o and same_value(o[k], v), (k, o.get(k), v)
    assert done["ap_result"]["source_type"] == "EZOFIS DB"


async def test_ap_result_labels_and_empty_values():
    inv = await V.finalized(invoice_output())
    assert inv["ap_label"] == "Matched" and inv["ap_result"]["decision"] == "Matched"
    header = inv["ap_result"]["Extracted Invoice JSON"]["invoice_header"]
    assert header["Matched Status"] == "Matched" and header["Ship To Address"] is None and header["PO Amount"] is None
    assert header["Document Type"] == "INVOICE"
    assert [l["line_no"] for l in inv["invoice"]["lines"]] == [1, 2]
    assert inv["ap_result"]["Extracted Invoice JSON"]["Line Item"][1]["item_no"] is None
    other = await V.finalized(other_output())
    assert other["ap_result"]["decision"] == "Non-Invoice"
    assert other["ap_result"]["Extracted Invoice JSON"]["invoice_header"]["Matched Status"] is None
    assert other["ap_result"]["Extracted Invoice JSON"]["invoice_header"]["Document Type"] == "other"  # as the old agent writes it
    assert other["ap_result"]["Extracted Invoice JSON"]["Line Item"] == []


async def test_the_model_cannot_overwrite_the_ap_result_or_the_score():
    out = not_found_output()
    out["ap_result"] = {"decision": "Matched", "score": 100.0}
    out["ap_score"] = 100.0
    done = await V.finalized(out)
    assert done["ap_result"]["decision"] == "Not Matched" and done["ap_result"]["score"] == 0.0 and done["decision"] == "NOT_MATCHED"
    assert json.dumps(done["ap_result"])  # plain JSON, storable as the AP row


# ------------------------------------------------------------------ 4c: duplicates, supplier, back order, payment terms
@pytest.mark.parametrize(
    "vid, make, breaks",
    [
        ("A3-DUPLICATE-NEEDS-INVOICE-NUMBER", other_output, lambda o: o["duplicate"].update(duplicate_of="INV-1001")),
        ("A3-DUPLICATE-NEEDS-INVOICE-NUMBER", invoice_output, lambda o: (o["invoice"].update(invoice_number=""), o["duplicate"].update(possible_duplicate_of="INV1001"))),
        ("A3-DUPLICATE-ONE-KIND", invoice_output, lambda o: o["duplicate"].update(duplicate_of="INV-1001", possible_duplicate_of="INV1001")),
        ("A3-TERMS-DAYS", invoice_output, lambda o: o["terms"].update(net_days=None)),
        ("A3-TERMS-DAYS", invoice_output, lambda o: o["terms"].update(basis="COD", net_days=30)),
        ("A3-TERMS-DAYS", invoice_output, lambda o: o["terms"].update(basis="", net_days=30)),
        ("A3-INVOICE-DATE-ISO", invoice_output, lambda o: o["invoice"].update(invoice_date_iso="01/11/2026")),
        ("A3-INVOICE-DATE-ISO", invoice_output, lambda o: o["invoice"].update(invoice_date_iso="2026-13-01")),
    ],
)
async def test_each_4c_validator_catches_its_mistake(vid, make, breaks):
    out = make()
    breaks(out)
    assert vid in await V.issues(out)


async def test_iso_date_without_printed_date_is_a_warning():
    out = invoice_output()
    out["invoice"]["invoice_date"] = ""
    assert "A3-INVOICE-DATE-ISO-HAS-SOURCE" in await V.issues(out, "warn") and await V.issues(out) == []


async def test_duplicate_wins_and_possible_duplicate_caps_a_match():
    out = invoice_output()
    out["duplicate"]["duplicate_of"] = "INV-1001"
    done = await V.finalized(out)
    assert done["decision"] == "DUPLICATE" and done["ap_label"] == "Duplicate"
    assert done["ap_result"]["invoice_errors"] == {"severity": "DUPLICATE", "detected": True, "duplicate_of": "INV-1001", "errors": [
        {"code": "DUPLICATE_INVOICE", "message": "Duplicate of INV-1001.", "possible_duplicate_of": "INV-1001"}]}
    out = invoice_output()
    out["duplicate"]["possible_duplicate_of"] = "INV1001"
    done = await V.finalized(out)
    assert done["decision"] == "PARTIALLY_MATCHED" and done["ap_result"]["invoice_errors"]["severity"] == "NONE"


async def test_supplier_mismatch_is_not_matched_like_the_old_agent():
    out = invoice_output()
    out["invoice"]["vendor"] = "Other Trading Co"
    out["vendor_similarity"] = 0.0
    done = await V.finalized(out)
    assert done["ap_supplier_status"] == "MISMATCH" and done["decision"] == "NOT_MATCHED"
    old = await old_response(out, done)
    assert done["ap_result"]["supplier_validation"] == old["supplier_validation"]
    assert old["supplier_validation"]["mismatch"] == [{"invoice_vendor": "Other Trading Co", "po_vendor": "Example Supplies Ltd"}]


@pytest.mark.parametrize("make, status", [(invoice_output, "ACTIVE"), (not_found_output, "UNVERIFIED")])
async def test_supplier_status_and_block_equal_the_old_vendor_validate(make, status):
    out = make()
    done = await V.finalized(out)
    assert done["ap_supplier_status"] == status
    assert done["ap_result"]["supplier_validation"] == (await old_response(out, done))["supplier_validation"]


async def test_missing_supplier_equals_the_old_block():
    out = not_found_output()
    out["invoice"]["vendor"] = ""
    done = await V.finalized(out)
    assert done["ap_supplier_status"] == "MISSING"
    assert done["ap_result"]["supplier_validation"] == (await old_response(out, done))["supplier_validation"]


@pytest.mark.parametrize(
    "change",
    [
        lambda o: None,  # everything billed: no back order
        lambda o: o["invoice"]["lines"][0].update(quantity=1, line_amount=500.0),  # short ship on line 1
        lambda o: o["invoice"]["lines"].pop(1),  # PO line 2 not billed at all
    ],
)
async def test_back_order_equals_the_old_backorder_detect(change):
    out = invoice_output()
    change(out)
    done = await V.finalized(out)
    old = await old_response(out, done)
    assert done["ap_result"]["back_order"] == old["back_order"], (done["ap_result"]["back_order"], old["back_order"])


async def test_back_order_lists_short_and_missing_lines():
    out = invoice_output()
    out["invoice"]["lines"][0].update(quantity=1, line_amount=500.0)
    out["invoice"]["lines"].pop(1)
    done = await V.finalized(out)
    bo = done["ap_result"]["back_order"]
    assert bo["detected"] and bo["recommendation"] == "WAIT_FOR_BALANCE"
    assert [(m["reason"], m["po_qty"], m["invoice_qty"], m["remaining"]) for m in bo["missing_qty_by_item"]] == [
        ("SHORT_SHIP", 2.0, 1.0, 1.0), ("NO_MATCHING_INVOICE_LINE", 1.0, None, 1.0)]
    nf = await V.finalized(not_found_output())
    assert nf["ap_result"]["back_order"] == {"detected": False, "missing_qty_by_item": [], "recommendation": "NO_ACTION"}


@pytest.mark.parametrize(
    "printed, basis, days, iso",
    [
        ("Net 30", "NET", 30, "2026-11-01"),
        ("Net one month", "NET", 30, "2026-01-31"),
        ("45 days", "NET", 45, "2026-12-20"),
        ("COD", "COD", 0, "2026-11-01"),
        ("Due on receipt", "DUE_ON_RECEIPT", 0, "2028-02-28"),
        ("", "", None, "2026-11-01"),
    ],
)
async def test_payment_terms_and_due_date_equal_the_old_rules(printed, basis, days, iso):
    from app.ap_skills.payment_terms import due_date_from_terms, normalize_payment_terms

    out = invoice_output()
    out["invoice"].update(terms=printed, invoice_date=iso, invoice_date_iso=iso)
    out["po"]["terms"] = ""
    out["terms"] = {"basis": basis, "net_days": days}
    assert await V.issues(out) == []
    done = await V.finalized(out)
    pt = done["ap_result"]["payment_terms"]
    assert pt["normalized"] == normalize_payment_terms(printed)
    assert pt["due_date"] == due_date_from_terms(invoice_date=iso, terms=printed)
    assert done["ap_result"]["Extracted Invoice JSON"]["invoice_header"]["Due Date"] == pt["due_date"]


async def test_a_printed_due_date_wins_as_yyyy_mm_dd_and_po_terms_are_used():
    out = invoice_output()
    out["invoice"].update(invoice_date="", due_date="15/12/2026")
    done = await V.finalized(out)
    assert done["ap_due_date"] == "2026-12-15"
    out = invoice_output()  # printed due date and terms disagree (2026-12-01 from Net 30): the printed one is shown
    out["invoice"]["due_date"] = "03/12/2026"
    done = await V.finalized(out)
    assert done["ap_due_date"] == "2026-12-03" and done["ap_result"]["payment_terms"]["due_date"] == "2026-12-03"
    out = invoice_output()
    out["invoice"]["terms"] = ""  # the PO's terms (Net 30) are used, as the old agent does
    done = await V.finalized(out)
    assert done["ap_terms_raw"] == "Net 30" and done["ap_due_date"] == "2026-12-01"


# ------------------------------------------------------------------ 4e: addresses without labels, Bill-To and Notes
@pytest.mark.parametrize(
    "field, value",
    [
        ("ship_to_address", "Ship-To Address 205 Oak Logistics Road, Sample City"),  # as seen on nonprod (REQ-2)
        ("vendor_address", "Bill-To Address 105 Maple Industrial Way, Sample City"),  # the Bill-To in the supplier address (REQ-2)
        ("bill_to_address", "Bill To: 105 Maple Industrial Way"),
        ("bill_to_address", "INVOICE TO 105 Maple Industrial Way"),
        ("ship_to_address", "Deliver to - 205 Oak Logistics Road"),
        ("vendor_address", "Supplier Address 1 Example Road"),
    ],
)
async def test_an_address_with_its_label_is_refused(field, value):
    out = invoice_output()
    out["invoice"][field] = value
    assert "A1-NO-LABEL-IN-ADDRESS" in await V.issues(out)


@pytest.mark.parametrize("value", ["205 Oak Logistics Road, Sample City", "Suppliers Way 5, Toronto", "Shipton House, 1 Road", "Vendome Street 2", ""])
async def test_plain_addresses_pass(value):
    out = invoice_output()
    out["invoice"].update(vendor_address=value, bill_to_address=value or "", ship_to_address=value)
    assert "A1-NO-LABEL-IN-ADDRESS" not in await V.issues(out)


async def test_a_buyer_with_its_label_is_refused():
    out = invoice_output()
    out["invoice"]["buyer"] = "Buyer Name Jordan Blake"
    assert "A1-NO-LABEL-IN-BUYER" in await V.issues(out)
    out["invoice"]["buyer"] = "Jordan Blake"
    assert "A1-NO-LABEL-IN-BUYER" not in await V.issues(out)


async def test_supplier_address_equal_to_bill_to_is_a_warning():
    out = invoice_output()
    out["invoice"]["vendor_address"] = out["invoice"]["bill_to_address"]
    assert "A1-VENDOR-ADDRESS-NOT-BILL-TO" in await V.issues(out, "warn") and "A1-VENDOR-ADDRESS-NOT-BILL-TO" not in await V.issues(out)


def test_bill_to_and_notes_are_asked_for_and_explained():
    d = definition()
    inv = d.output.json_schema["properties"]["invoice"]
    assert {"bill_to_address", "notes"} <= set(inv["required"])
    read = next(s.body for s in d.skills if s.name == "read-invoice")
    assert "`bill_to_address`" in read and "`notes`" in read and "without" in read.lower()
    assert "never the bill-to" in read.lower()  # the supplier address is the seller's own


async def test_ap_result_shape_is_unchanged_by_the_new_fields():
    done = await V.finalized(invoice_output())
    header = done["ap_result"]["Extracted Invoice JSON"]["invoice_header"]
    assert "Bill To Address" not in header and "Notes" not in header  # the old agent's AIAGENTResponse has neither


# ------------------------------------------------------------------ 4f: the supplier check in the workflow's vendor master
def test_the_vendor_master_is_optional_and_the_runner_hides_it_when_not_chosen():
    from app.agent_builder.overrides import apply_overrides, resolve_optional_records, validate_overrides

    d = definition()
    off = resolve_optional_records(d)
    assert [r.name for r in off.records] == ["po_master"] and "`vendor_master`: not chosen for this workflow" in off.instructions
    form = "3c1f8e52-6a7b-4c9d-8e0f-1a2b3c4d5e6f"
    on = resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"vendor_master": form}})))
    assert {r.name: r.form_id for r in on.records}["vendor_master"] == form and "`vendor_master`: available" in on.instructions


def test_vendor_check_skill_and_instructions_explain_the_check():
    d = definition()
    skill = next(s.body for s in d.skills if s.name == "vendor-check")
    vc = d.output.json_schema["properties"]["vendor_check"]
    assert all(f"`{k}`" in skill for k in vc["required"]) and "`vendor_master`" in skill
    assert "Optional master forms in this run" in skill and "Optional master forms in this run" in d.instructions
    assert "skill `vendor-check`" in d.instructions


def _with_vendor(vc):
    return lambda: {**invoice_output(), "vendor_check": vc()}


@pytest.mark.parametrize("make", [_with_vendor(vendor_found), _with_vendor(lambda: {**not_checked(), "checked": True, "invoice_tax_id": "123"})])
async def test_vendor_check_answers_fit_and_pass(make):
    jsonschema.validate(make(), definition().output.json_schema)
    assert await V.issues(make()) == [] and await V.issues(make(), "warn") == []


def _mismatch(o, field="tax_id", inv="123456789RT0001", mas="999999999RT0001"):
    o["vendor_check"]["mismatches"].append({"field": field, "invoice_value": inv, "master_value": mas})


@pytest.mark.parametrize(
    "vid, breaks",
    [
        ("A4-NON-INVOICE-NOT-CHECKED", lambda o: o.update(doc_type="other", vendor_check={**not_checked(), "checked": True})),
        ("A4-NOT-FOUND-IS-EMPTY", lambda o: o["vendor_check"].update(found=False)),
        ("A4-FOUND-HAS-RECORD", lambda o: o["vendor_check"].update(record_id="")),
        ("A4-FOUND-HAS-RECORD", lambda o: o["vendor_check"].update(checked=False)),
        ("A4-MISMATCH-VALUES-DIFFER", lambda o: _mismatch(o, mas="123456789RT0001")),
        ("A4-MISMATCH-VALUES-DIFFER", lambda o: _mismatch(o, inv="")),
        ("A4-MISMATCH-ONCE-PER-FIELD", lambda o: (_mismatch(o), _mismatch(o, mas="888"))),
    ],
)
async def test_each_4f_validator_catches_its_mistake(vid, breaks):
    out = {**invoice_output(), "vendor_check": vendor_found()}
    breaks(out)
    assert vid in await V.issues(out)


async def test_without_a_vendor_master_the_supplier_block_is_the_old_po_check():
    done = await V.finalized(invoice_output())
    assert done["ap_vendor_master_status"] == "" and done["ap_supplier_status"] == "ACTIVE"
    assert done["ap_result"]["supplier_validation"] == (await old_response(invoice_output(), done))["supplier_validation"]


async def test_vendor_master_found_and_agreeing_is_active():
    done = await V.finalized({**invoice_output(), "vendor_check": vendor_found()})
    sv = done["ap_result"]["supplier_validation"]
    assert done["ap_vendor_master_status"] == "ACTIVE"
    assert sv["status"] == "ACTIVE" and sv["vendor_master_match"] is True and sv["source"] == "vendor_master" and sv["matched_by"] == "vendor_code"
    assert sv["mismatch"] == [] and sv["validation_details"]["reason"] == "Supplier found in the vendor master; the invoice details agree."
    assert sv["vendor_master_record"] == {"record_id": "7", "name": "Example Supplies Ltd", "tax_id": "123456789RT0001", "vendor_code": "VND001",
                                          "address": "1 Example Road, Toronto", "active": True}
    assert done["decision"] == "MATCHED" and done["ap_score"] == 100.0


async def test_vendor_master_mismatch_lists_the_fields_and_leaves_the_decision():
    out = {**invoice_output(), "vendor_check": vendor_found(tax_id="999999999RT0001")}
    _mismatch(out)
    done = await V.finalized(out)
    sv = done["ap_result"]["supplier_validation"]
    assert sv["status"] == "MISMATCH"
    assert sv["mismatch"] == [{"field": "tax_id", "invoice_value": "123456789RT0001", "master_value": "999999999RT0001"}]
    assert sv["validation_details"]["reason"] == "Supplier found in the vendor master, but 1 detail differs from the invoice."
    assert done["decision"] == "MATCHED"  # the vendor master check does not change the decision (the PO supplier check does)


async def test_vendor_master_inactive_and_not_found():
    inactive = await V.finalized({**invoice_output(), "vendor_check": vendor_found(active=False)})
    assert inactive["ap_result"]["supplier_validation"]["status"] == "INACTIVE"
    assert inactive["ap_result"]["supplier_validation"]["validation_details"]["reason"] == "Supplier found in the vendor master, but it is not active there."
    no_status = await V.finalized({**invoice_output(), "vendor_check": vendor_found(active=None)})
    assert no_status["ap_result"]["supplier_validation"]["status"] == "ACTIVE"  # a master without a status field
    missing = await V.finalized({**invoice_output(), "vendor_check": {**not_checked(), "checked": True}})
    sv = missing["ap_result"]["supplier_validation"]
    assert sv["status"] == "NOT_FOUND" and sv["vendor_master_match"] is False and sv["vendor_master_record"] is None and sv["matched_by"] is None
    assert sv["validation_details"]["reason"] == "Supplier not found in the vendor master."


def test_duplicate_search_is_required_and_buyer_has_a_rule():
    """The answer is refused until search_tickets ran (a skipped search missed a duplicate on nonprod), and the buyer is described."""
    d = definition()
    assert d.required_tools == ["search_tickets"]
    text = (BUILTIN_DIR / AGENT / "output.schema.json").read_text(encoding="utf-8")
    assert "buying company" in text
    assert "`buyer`" in (BUILTIN_DIR / AGENT / "skills" / "read-invoice.md").read_text(encoding="utf-8")


# ------------------------------------------------------------------ dates: printed by the model, converted by the platform (day first)
@pytest.mark.parametrize(
    "printed, due, po_date, invoice_iso, due_iso, po_iso",
    [
        ("12/05/26", "", "", "2026-05-12", "2026-06-11", None),          # both parts <= 12: day first; due = + Net 30
        ("05/20/26", "06/20/26", "", "2026-05-20", "2026-06-20", None),  # 20 cannot be a month: month first for every date
        ("12/05/26", "01/06/27", "", "2026-05-12", "2027-06-01", None),  # nothing shows the order: day first for both
        ("12/05/26", "25/05/26", "", "2026-05-12", "2026-05-25", None),  # the due date shows day first
        ("05-Dec-26", "", "Nov 5, 2026", "2026-12-05", "2027-01-04", "2026-11-05"),
        ("2026-12-05", "2027-01-06", "2026-11-05", "2026-12-05", "2027-01-06", "2026-11-05"),
        ("", "", "", "", None, None),
        ("31/02/26", "", "", "", None, None),                            # not a real date: empty, no due date
    ],
)
async def test_dates_are_converted_by_one_fixed_rule(printed, due, po_date, invoice_iso, due_iso, po_iso):
    out = invoice_output()
    out["invoice"].update(invoice_date=printed, due_date=due, po_date=po_date, invoice_date_iso="model guess ignored")
    done = await V.finalized(out)
    assert done["invoice"]["invoice_date_iso"] == invoice_iso
    assert done["ap_due_date"] == due_iso
    assert done["ap_po_date"] == po_iso
    header = done["ap_result"]["Extracted Invoice JSON"]["invoice_header"]
    assert header["Invoice Date"] == (invoice_iso or None) and header["Due Date"] == due_iso and header["PO DATE"] == po_iso
    assert done["ap_result"]["payment_terms"]["invoice_date"] == (invoice_iso or None)


async def test_terms_of_31_days_give_a_due_date():
    out = invoice_output()
    out["invoice"].update(invoice_date="2026-12-05", terms="31")
    out["terms"] = {"basis": "NET", "net_days": 31}
    assert await V.issues(out) == []
    assert (await V.finalized(out))["ap_due_date"] == "2027-01-05"


# ------------------------------------------------------------------ quantity read from amount / price (issues 2 and 3)
async def test_a_line_without_quantity_uses_amount_over_price_and_is_no_back_order():
    out = invoice_output()
    out["invoice"]["lines"][0]["quantity"] = None  # OCR lost the quantity; price 500 and amount 1000 are printed
    done = await V.finalized(out)
    line = done["invoice"]["lines"][0]
    assert line["quantity"] is None and line["quantity_used"] == 2.0 and line["quantity_score"] == 100.0
    assert done["ap_result"]["back_order"]["detected"] is False
    assert done["ap_extracted"]["Line Item"][0]["quantity"] == 2.0  # Document Details show it too
    assert done["decision"] == "MATCHED"


@pytest.mark.parametrize(
    "quantity, rate, amount, used",
    [
        (6, 145.0, 1305.0, 9.0),     # misread 6: 6 x 145 is not 1305, 1305 / 145 = 9 -> 9
        (2, 500.0, 1000.0, 2.0),     # agrees: kept
        (3, 100.0, 270.0, 3),        # 10% discount: 270 / 100 is not whole -> the read quantity stays
        (None, 37.5, 75.0, 2.0),     # no quantity
        (None, None, 75.0, None),    # no price: nothing to work it out from
        (2, 0.0, 0.0, 2),            # free line: no division
    ],
)
async def test_quantity_used_by_the_checks(quantity, rate, amount, used):
    out = invoice_output()
    out["invoice"]["lines"][0].update(quantity=quantity, rate=rate, line_amount=amount)
    done = await V.finalized(out)
    assert done["invoice"]["lines"][0]["quantity_used"] == used


# ------------------------------------------------------------------ supplier names checked by the platform (issue 4)
async def test_a_different_supplier_is_a_mismatch_even_when_the_model_says_similar():
    out = invoice_output()
    out["invoice"]["vendor"] = "VERTEX INDUSTRIAL SUPPLY LTD"
    out["po"]["vendor"] = "Vertex Logistics Services Ltd."
    out["vendor_similarity"] = 0.9  # what the model sent in the live run
    done = await V.finalized(out)
    assert done["ap_name_similarity"] < 0.6 and done["ap_vendor_similarity"] == done["ap_name_similarity"]
    assert done["ap_supplier_status"] == "MISMATCH" and done["decision"] == "NOT_MATCHED"


@pytest.mark.parametrize(
    "invoice_vendor, po_vendor",
    [
        ("APEXINDUSTRIAL COMPONENTSLTD", "Apex Industrial Components Ltd."),  # OCR lost the spaces
        ("EVEREST AUTOMATION SUPPLY LTD.", "Everest Automation Supply Ltd."),
        ("Nexus Industrial Solutions Ltd", "Nexus Industrial Solutions Ltd."),
    ],
)
async def test_the_same_supplier_written_differently_still_matches(invoice_vendor, po_vendor):
    out = invoice_output()
    out["invoice"]["vendor"], out["po"]["vendor"] = invoice_vendor, po_vendor
    done = await V.finalized(out)
    assert done["ap_vendor_similarity"] == 1.0 and done["ap_supplier_status"] == "ACTIVE" and done["decision"] == "MATCHED"


async def test_a_duplicate_is_not_discarded_over_the_po_line_pairing():
    out = invoice_output()
    out["searches"] = [search({"Invoice No": "INV-1001"}, 1)]
    out["invoice"]["lines"][1].update(po_line=3)
    out["po"].update(record_id="")
    assert await V.issues(await V.finalized(out)) == []
