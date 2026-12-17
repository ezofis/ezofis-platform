"""OCR sends only the rules a job needs, and the tenant's own Console rules reach the model.

No real model is called: a fake LLM records the messages it was sent.
"""
import json
from dataclasses import replace
from pathlib import Path

import pytest

from app.agent_skills.loader import get_skill
from app.agent_skills.types import LoadedRule
from app.ocr_skills import rules
from app.ocr_skills.extract_fields import run as extract_fields_skill

INVOICE_TEXT = (
    "Example Supplies Ltd\nTAX INVOICE\nInvoice No: INV-20431  Date: 03/12/2026\n"
    "Bill To: Example Customer Co, accounts@example.com\nPO Number: PO-7781\n"
    "1 Widget qty 2 unit 12.50 amount 25.00\nSubtotal 25.00\nHST 13% 3.25\nTotal Due 28.25\n"
)
RECEIPT_TEXT = (
    "THE BOTTOM LINE\n22 Front St W\nTORONTO ON\nTable 12  Server: Sam\n"
    "SUBTOTAL 30.87\nHST 4.01\nTOTAL 34.88\nTIP 5.00\nAuth code 123456\nCUSTOMER COPY\n"
)
INVOICE_FIELDS = ["Invoice Number", "Invoice Date", "Vendor Name", "Total Amount", "PO Number"]


def _stems(selected):
    return {rule.path.stem for rule in selected}


def _all_rules():
    return get_skill("ocr").rules


def test_invoice_gets_no_receipt_or_table_rules():
    stems = _stems(rules.select_rules(_all_rules(), field_names=INVOICE_FIELDS, has_tables=False, ocr_text=INVOICE_TEXT))

    assert not any(stem.startswith("receipt-") for stem in stems)
    assert "tables" not in stems
    assert {"dates", "field-extraction", "reference-numbers"} <= stems


def test_requested_receipt_field_keeps_receipt_rules():
    stems = _stems(rules.select_rules(
        _all_rules(), field_names=["Merchant", "Total Amount"], has_tables=False, ocr_text="Total 10.00",
    ))

    assert {"receipt-fields", "receipt-categories", "receipt-tax"} <= stems


@pytest.mark.parametrize("field", ["Expense For", "Tips", "HST", "Category", "Bill No"])
def test_each_receipt_field_name_counts(field):
    assert rules.looks_like_receipt(field_names=[field], ocr_text="")


def test_receipt_text_keeps_receipt_rules_without_receipt_fields():
    stems = _stems(rules.select_rules(_all_rules(), field_names=["Total Amount"], has_tables=False, ocr_text=RECEIPT_TEXT))

    assert "receipt-fields" in stems


def test_hst_on_an_invoice_alone_is_not_a_receipt():
    assert not rules.looks_like_receipt(field_names=INVOICE_FIELDS, ocr_text=INVOICE_TEXT)


def test_table_rule_only_when_table_fields_requested():
    with_tables = rules.select_rules(_all_rules(), field_names=INVOICE_FIELDS, has_tables=True, ocr_text=INVOICE_TEXT)

    assert "tables" in _stems(with_tables)


@pytest.mark.asyncio
async def test_without_field_names_every_rule_is_sent_as_before():
    full = await rules.async_system_prompt()

    assert full == get_skill("ocr").system_prompt.replace("at most N ", "at most 15 ")


@pytest.mark.asyncio
async def test_invoice_prompt_is_much_smaller():
    full = await rules.async_system_prompt()
    slim = await rules.async_system_prompt(field_names=INVOICE_FIELDS, has_tables=False, ocr_text=INVOICE_TEXT)

    assert len(slim) < len(full) / 4


class _RecordingLLM:
    def __init__(self):
        self.messages = None

    async def chat_completion(self, messages, **_kwargs):
        self.messages = messages
        return {
            "content": json.dumps({"ocrResult": [{"name": "Invoice Number", "value": "INV-20431", "type": "SHORT_TEXT"}]}),
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        }


@pytest.mark.asyncio
async def test_extract_fields_sends_tenant_rules_and_skips_receipt_rules(monkeypatch):
    seen_tenants = []
    base = get_skill("ocr")
    tenant_rule = LoadedRule(
        path=Path("rules") / "tenant-po-format.mdc",
        description="Tenant rule: tenant-po-format",
        body="PO numbers at this tenant start with PO-.",
        always_apply=True,
    )

    async def fake_get_agent_skill(agent, *, tenant_id=None, settings=None):
        seen_tenants.append(tenant_id)
        return replace(base, rules=base.rules + (tenant_rule,)) if tenant_id else base

    monkeypatch.setattr("app.agent_packs.overlay.get_agent_skill", fake_get_agent_skill)
    llm = _RecordingLLM()

    await extract_fields_skill(
        llm=llm,
        instruction="Normalize DATE fields to YYYY-MM-DD.",
        ocr_text=INVOICE_TEXT,
        parameters=["Invoice Number,SHORT_TEXT", "PO Number,SHORT_TEXT"],
        tableparameters=[],
        page_label="1",
        tenant_id="00000000-0000-0000-0000-000000000001",
    )

    system = llm.messages[0]["content"]
    assert seen_tenants == ["00000000-0000-0000-0000-000000000001"]
    assert "PO numbers at this tenant start with PO-." in system
    assert "Receipt" not in system
