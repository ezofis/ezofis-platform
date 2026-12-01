"""One LLM call compares the invoice's text fields with the PO; numbers and the score stay in code."""
import json

import pytest

from app.ap_skills import po_auto_master
from app.ap_skills.po_match import run as run_po_match
from app.ap_skills.text_compare_llm import parse_comparison, verdict_score
from app.ap_skills.types import ApContext, name_similarity
from app.ap_skills.vendor_validate import run as run_vendor_validate

_SETTINGS = type("S", (), {"ap_approved_threshold": 80, "ap_partial_threshold": 50, "ap_amount_tolerance": 0.02})()

PO = {
    "po_number": "PO-60001",
    "vendor": "Apex Industrial Components",
    "total": 5203.65,
    "currency": "CAD",
    "supplier_address": "615 Enterprise Parkway, Windsor, ON N8W 5K3, Canada",
    "terms": "Net 30",
    "lines": [
        {"description": "INDUSTRIAL CONTROL PANEL", "qty": 6, "price": 254, "amount": 1524},
        {"description": "POWER DISTRIBUTION UNIT", "qty": 9, "price": 270, "amount": 2430},
    ],
    "source": "form",
}


def _invoice(vendor="APEXINDUSTRIAL COMPONENTSLTD"):
    return {
        "vendor": vendor,
        "po_number": "PO-60001",
        "total": 5203.65,
        "currency": "CAD",
        "supplier_address": "615 Enterprise Pkwy\nWindsor ON N8W 5K3",
        "terms": "31 days",
        "line_items": [
            {"description": "Industrial control panel", "qty": 6, "price": 254, "amount": 1524},
            {"description": "Power distribution unit", "qty": 9, "price": 270, "amount": 2430},
        ],
    }


class _Store:
    async def lookup_ezfb_po(self, *, tenant_id, form_id, po_number):
        return dict(PO) if po_number == "PO-60001" else None


class _Ezofis:
    async def lookup_po(self, **kwargs):
        return None


class _LLM:
    """Fake LLM: remembers every call and answers with a fixed comparison."""

    def __init__(self, reply=None, fail=False):
        self.calls: list[list[dict]] = []
        self.reply = reply
        self.fail = fail

    async def chat_completion(self, messages, **kwargs):
        self.calls.append(messages)
        if self.fail:
            raise RuntimeError("provider down")
        return {"content": json.dumps(self.reply), "usage": {}}


SAME_REPLY = {
    "fields": {
        "supplier": {"same": True, "confidence": 0.97, "po_value": "Apex Industrial Components",
                     "reason": "Same company, spaces lost by OCR."},
        "supplier_address": {"same": True, "confidence": 0.9, "reason": "Same address."},
        "terms": {"same": False, "confidence": 0.8, "reason": "31 days vs Net 30."},
        "not_asked": {"same": True, "confidence": 1},
    },
    "pairs": [{"invoice_index": 0, "po_index": 0}, {"invoice_index": 1, "po_index": 1}],
    "kits": [],
}


def _ctx(invoice, llm, artifacts=None):
    return ApContext(
        tenant_id="tenant-1", item_key="i1", run_id="r1", session_id="s1", invoice_json=invoice,
        artifacts=artifacts if artifacts is not None else {}, settings=_SETTINGS, ezofis=_Ezofis(), llm=llm,
        dispatcher=None, store=_Store(),
        document_job={"form_id": "invoice-form", "master_form_id": "po-master", "master_source": "InternalForm"},
        thresholds={}, form_id="invoice-form",
    )


@pytest.fixture(autouse=True)
def _live_tenant(monkeypatch):
    async def live(tenant_id):
        return "live"

    monkeypatch.setattr(po_auto_master, "tenant_environment", live)


def test_letter_fallback_ignores_lost_spaces():
    assert name_similarity("APEXINDUSTRIAL COMPONENTSLTD", "Apex Industrial Components Ltd") == 1.0
    assert name_similarity("APEXINDUSTRIAL COMPONENTSLTD", "Apex Industrial Components") >= 0.85
    assert name_similarity("Northstar Products", "Apex Industrial Components") < 0.5


def test_verdict_score():
    assert verdict_score({"same": True, "confidence": 0.6}) == 1.0
    assert verdict_score({"same": True, "confidence": 0.99}) == 1.0
    assert verdict_score({"same": False, "confidence": 0.9}) == 0.1
    assert verdict_score({"same": "yes"}) is None
    assert verdict_score(None) is None


def test_parse_keeps_only_asked_fields_and_known_po_names():
    asked = {"supplier": {"invoice": "X", "po": ["Apex Industrial Components", "VND-1"]}}
    parsed = parse_comparison(
        {"fields": {"supplier": {"same": True, "confidence": 0.9, "po_value": "made up name"},
                    "ship_to_address": {"same": True}}},
        asked=asked, invoice_count=0, po_count=0,
    )
    assert set(parsed["fields"]) == {"supplier"}
    assert parsed["fields"]["supplier"]["po_value"] == "Apex Industrial Components"
    assert parse_comparison({"fields": {}}, asked=asked, invoice_count=0, po_count=0) is None


@pytest.mark.asyncio
async def test_one_llm_call_matches_a_run_together_supplier_and_pairs_lines():
    llm = _LLM(SAME_REPLY)
    result = await run_po_match(_ctx(_invoice(), llm))

    assert len(llm.calls) == 1, "fields and lines are compared in one call"
    data = result.data
    assert data["vendor_similarity"] >= 0.9
    assert "Vendor matches PO." in data["reason"]
    assert data["decision"] == "MATCHED"
    assert data["line_pairs"]["invoice_to_po"] == {0: 0, 1: 1}
    assert set(data["text_compare"]) == {"supplier", "supplier_address", "terms"}
    rows = {row["Field"]: row for row in data["field_matching"]}
    assert rows["Supplier"]["Score"] == 100.0
    assert rows["Supplier Address"]["Score"] == 100.0
    assert rows["Payment Terms"]["Score"] <= 50
    # Numbers are still checked in code.
    assert rows["Total Due"]["Score"] == 100.0


@pytest.mark.asyncio
async def test_llm_saying_different_supplier_is_not_overruled():
    reply = {"fields": {"supplier": {"same": False, "confidence": 0.95, "reason": "Different company."}},
             "pairs": [], "kits": []}
    result = await run_po_match(_ctx(_invoice(vendor="Northstar Industrial Products"), _LLM(reply)))
    assert result.data["vendor_similarity"] <= 0.5
    assert result.data["decision"] != "MATCHED"


@pytest.mark.asyncio
async def test_llm_failure_keeps_the_letter_comparison():
    llm = _LLM(fail=True)
    result = await run_po_match(_ctx(_invoice(), llm))
    assert len(llm.calls) >= 1
    assert "text_compare" not in result.data
    # Without the LLM, the space-free letter match still recognises the supplier.
    assert result.data["vendor_similarity"] >= 0.85


@pytest.mark.asyncio
async def test_vendor_validate_reuses_the_po_match_answer():
    llm = _LLM(SAME_REPLY)
    po_result = await run_po_match(_ctx(_invoice(), llm))
    validated = await run_vendor_validate(_ctx(_invoice(), llm, artifacts={"po_match": po_result.data}))
    assert len(llm.calls) == 1, "vendor validation does not call the LLM again"
    assert validated.data["status"] == "ACTIVE"
    assert validated.data["match_score"] >= 90
