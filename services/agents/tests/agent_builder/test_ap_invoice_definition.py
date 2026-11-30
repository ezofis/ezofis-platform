"""AP Invoice (generic AP agent, Phase 4a): the directory-form definition, the output contract and the AP result it builds.

The AP result (``ap_result``) is what a node with ``apResult`` stores for the AP screens, so it must have the shape the old AP agent
writes (``build_aiagent_response``). Runs the shipped validators and computed fields through the REAL CEL engine. No model, no network,
synthetic data only."""
import copy
import json
import re
from typing import Any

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
from app.ap_skills.agent_validation_response import build_aiagent_response  # noqa: E402

AGENT = "ap-invoice"
DECISIONS = ["MATCHED", "PARTIALLY_MATCHED", "NOT_MATCHED", "DUPLICATE", "NON_INVOICE"]
MODEL_KEYS = {"doc_type", "decision", "reason", "ai_insight", "confidence", "invoice"}
COMPUTED_KEYS = {"ap_label", "ap_payment_terms", "ap_extracted", "ap_result"}


def definition():
    return builtin_definition(AGENT)


def invoice_output() -> dict[str, Any]:
    return {
        "doc_type": "invoice",
        "decision": "NOT_MATCHED",
        "reason": "PO matching is not set up for this agent yet.",
        "ai_insight": "Example Supplies INV-1001 for 1250.50; PO PO-500 to check.",
        "confidence": 0.9,
        "invoice": {
            "document_type": "INVOICE", "invoice_number": "INV-1001", "po_number": "PO-500", "po_date": "2026-10-20",
            "vendor": "Example Supplies Ltd", "vendor_address": "1 Example Road, Toronto", "buyer": "Pat Example",
            "ship_to_address": "", "currency": "CAD", "terms": "Net 30", "invoice_date": "2026-11-01", "due_date": "",
            "subtotal": 1106.64, "tax": 143.86, "total": 1250.5,
            "lines": [
                {"item_no": "ICP1001", "description": "Copy paper", "quantity": 2, "uom": "BOX", "rate": 500.0, "line_amount": 1000.0},
                {"item_no": "", "description": "Delivery", "quantity": 1, "uom": "", "rate": 106.64, "line_amount": 106.64},
            ],
        },
    }


def other_output() -> dict[str, Any]:
    out = invoice_output()
    out.update(doc_type="other", decision="NON_INVOICE", reason="This is a packing list, not an invoice.", ai_insight="Packing list - no invoice to process.")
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

    assert set(d.tools) <= IMPLEMENTED and {"read_document", "load_skill", "submit_output"} <= set(d.tools)
    assert d.inputs.documents == ["documents"]
    assert d.output.routing.field == "decision" and d.output.routing.map == {k: k for k in DECISIONS}
    assert set(d.display.status_map) == set(DECISIONS)
    assert d.display.headline_amount_field == "invoice.total" and d.display.reference_field == "invoice.invoice_number"
    assert {s.name for s in d.skills} == {"classify-document", "read-invoice", "output-fields"} and all(s.mode == "always" for s in d.skills)


def test_directory_loader_is_stable():
    assert builtin_definition_dict(AGENT) == load_directory_dict(BUILTIN_DIR / AGENT)
    assert load_definition(builtin_definition_text(AGENT)).to_dict() == definition().to_dict()  # the text an import stores
    ids = [v.id for v in definition().validators]
    assert len(ids) == len(set(ids)) and all(re.match(r"^A[1-9]-[A-Z0-9-]+$", i) for i in ids)


def test_output_schema_model_part_and_computed_part():
    s = definition().output.json_schema
    jsonschema.Draft202012Validator.check_schema(s)
    assert set(s["required"]) == MODEL_KEYS and set(s["properties"]) == MODEL_KEYS | COMPUTED_KEYS
    assert all(s["properties"][k].get("computed") for k in COMPUTED_KEYS)
    assert s["properties"]["decision"]["enum"] == DECISIONS
    # What the model is asked for: no AP result, no line numbers.
    model = strip_computed_schema(s)
    assert set(model["properties"]) == MODEL_KEYS
    assert "line_no" not in model["properties"]["invoice"]["properties"]["lines"]["items"]["properties"]


def test_output_fields_skill_lists_every_key_the_model_sends():
    d = definition()
    shape = next(s.body for s in d.skills if s.name == "output-fields")
    assert all(f"`{k}`" in shape for k in MODEL_KEYS)
    inv = d.output.json_schema["properties"]["invoice"]
    line_keys = set(inv["properties"]["lines"]["items"]["required"])
    assert all(f"`{k}`" in shape for k in line_keys)


def test_prompt_is_bounded_and_text_is_synthetic():
    from app.agent_builder.runner.prompt import build_system_prompt

    d = definition()
    assert len(build_system_prompt(d, {}, {}, d.output.json_schema)) < 30_000
    text = " ".join([d.instructions, *[s.body for s in d.skills]])
    assert "@" not in text  # no real addresses or mailboxes in the shipped text


def test_static_publish_check():
    assert [str(i) for i in check_definition_validators(definition(), known_rule_ids=set(), known_tables=set())] == []


def test_samples_fit_the_schema():
    jsonschema.validate(invoice_output(), definition().output.json_schema)
    jsonschema.validate(other_output(), definition().output.json_schema)


# ------------------------------------------------------------------ validators
async def test_valid_answers_pass_every_validator():
    assert await V.issues(invoice_output()) == [] and await V.issues(invoice_output(), "warn") == []
    assert await V.issues(other_output()) == []


@pytest.mark.parametrize(
    "vid, breaks",
    [
        ("A1-NON-INVOICE-DECISION", lambda o: o.update(decision="NON_INVOICE")),
        ("A1-NON-INVOICE-NO-LINES", lambda o: o.update(doc_type="other", decision="NON_INVOICE")),
        ("A1-LINE-HAS-CONTENT", lambda o: o["invoice"]["lines"].append({"item_no": "", "description": "", "quantity": None, "uom": "", "rate": None, "line_amount": None})),
    ],
)
async def test_each_error_validator_catches_its_mistake(vid, breaks):
    out = invoice_output()
    breaks(out)
    assert vid in await V.issues(out)


async def test_invoice_with_nothing_read_is_a_warning():
    out = invoice_output()
    out["invoice"].update(invoice_number="", total=None)
    assert "A1-INVOICE-HAS-NUMBER-OR-TOTAL" in await V.issues(out, "warn")
    assert "A1-INVOICE-HAS-NUMBER-OR-TOTAL" not in await V.issues(out)


def test_every_shipped_validator_is_tested():
    tested = {"A1-NON-INVOICE-DECISION", "A1-NON-INVOICE-NO-LINES", "A1-LINE-HAS-CONTENT", "A1-INVOICE-HAS-NUMBER-OR-TOTAL"}
    assert {v.id for v in definition().validators} == tested


# ------------------------------------------------------------------ the AP result (parity with the old AP agent)
def old_invoice(out: dict[str, Any]) -> dict[str, Any]:
    """The same invoice in the old agent's extraction keys."""
    inv = out["invoice"]
    return {
        "doc_type": out["doc_type"], "doc_type_label": inv["document_type"], "Document Type": inv["document_type"],
        "invoice_number": inv["invoice_number"], "po_number": inv["po_number"], "po_date": inv["po_date"], "vendor": inv["vendor"],
        "vendor_address": inv["vendor_address"], "buyer": inv["buyer"], "ship_to_address": inv["ship_to_address"], "currency": inv["currency"],
        "terms": inv["terms"], "invoice_date": inv["invoice_date"], "due_date": inv["due_date"], "total": inv["total"], "tax": inv["tax"],
        "line_items": [{"item_no": l["item_no"], "description": l["description"], "qty": l["quantity"], "uom": l["uom"], "price": l["rate"],
                        "amount": l["line_amount"]} for l in inv["lines"]],
    }


def same_value(old: Any, new: Any) -> bool:
    """The old agent writes amounts as text ('1250.50', '2'); the new one keeps numbers. Anything else must be equal."""
    if isinstance(new, (int, float)) and not isinstance(new, bool) and isinstance(old, str):
        try:
            return abs(float(old) - float(new)) < 0.005
        except ValueError:
            return False
    return old == new


@pytest.mark.parametrize("make", [invoice_output, other_output])
async def test_ap_result_has_the_old_agents_shape(make):
    out = make()
    new = (await V.finalized(out))["ap_result"]
    old = build_aiagent_response(decision=out["decision"], reason=out["reason"], artifacts={}, invoice=old_invoice(out),
                                 ai_insight=out["ai_insight"], source_type="none")
    assert set(new) == set(old), (set(new) ^ set(old))
    for key in ("decision", "reason", "ai_insight", "invoice_errors", "back_order", "matter_validation", "debug"):
        assert new[key] == old[key], key
    assert set(new["supplier_validation"]) == set(old["supplier_validation"])
    assert set(new["payment_terms"]) == set(old["payment_terms"])
    assert new["payment_terms"]["raw"] == old["payment_terms"]["raw"] and new["payment_terms"]["invoice_date"] == old["payment_terms"]["invoice_date"]
    new_x, old_x = new["Extracted Invoice JSON"], old["Extracted Invoice JSON"]
    assert set(new_x) == set(old_x) == {"invoice_header", "Line Item"}
    assert set(new_x["invoice_header"]) == set(old_x["invoice_header"])
    for k, v in new_x["invoice_header"].items():
        if k != "Due Date":  # the old agent works the due date out from the terms (4c)
            assert same_value(old_x["invoice_header"][k], v), (k, old_x["invoice_header"][k], v)
    assert len(new_x["Line Item"]) == len(old_x["Line Item"])
    for o, n in zip(old_x["Line Item"], new_x["Line Item"]):
        assert set(o) == set(n) and all(same_value(o[k], n[k]) for k in n), (o, n)


async def test_ap_result_labels_and_empty_values():
    inv = await V.finalized(invoice_output())
    assert inv["ap_label"] == "Not Matched" and inv["ap_result"]["decision"] == "Not Matched"
    header = inv["ap_result"]["Extracted Invoice JSON"]["invoice_header"]
    assert header["Matched Status"] == "Not Matched" and header["Ship To Address"] is None and header["PO Amount"] is None
    assert [l["line_no"] for l in inv["invoice"]["lines"]] == [1, 2]
    assert inv["ap_result"]["Extracted Invoice JSON"]["Line Item"][1]["item_no"] is None
    other = await V.finalized(other_output())
    assert other["ap_result"]["decision"] == "Non-Invoice"
    assert other["ap_result"]["Extracted Invoice JSON"]["invoice_header"]["Matched Status"] is None
    assert other["ap_result"]["Extracted Invoice JSON"]["invoice_header"]["Document Type"] == "other"  # as the old agent writes it
    assert header["Document Type"] == "INVOICE"
    assert other["ap_result"]["Extracted Invoice JSON"]["Line Item"] == []
    for decision, label in zip(DECISIONS, ["Matched", "Partially Matched", "Not Matched", "Duplicate", "Non-Invoice"]):
        out = invoice_output() if decision != "NON_INVOICE" else other_output()
        out["decision"] = decision
        assert (await V.finalized(out))["ap_label"] == label


async def test_the_model_cannot_overwrite_the_ap_result():
    out = invoice_output()
    out["ap_result"] = {"decision": "Matched", "score": 100.0}
    done = await V.finalized(out)
    assert done["ap_result"]["decision"] == "Not Matched" and done["ap_result"]["score"] == 0.0
    assert json.dumps(done["ap_result"])  # plain JSON, storable as the AP row
