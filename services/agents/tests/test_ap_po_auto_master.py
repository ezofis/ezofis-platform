"""Sandbox accounts: a PO missing from the PO master form is added from the invoice, then matched as usual."""
from __future__ import annotations

import json

import pytest

from app.ap_skills import po_auto_master
from app.ap_skills.form_lines import decode_form_line_items
from app.ap_skills.po_match import run as run_po_match
from app.ap_skills.types import ApContext

MASTER = "po-master-form"
INVOICE_FORM = "invoice-form"

_SETTINGS = type("S", (), {"ap_approved_threshold": 80, "ap_partial_threshold": 50, "ap_amount_tolerance": 0.02})()


def _invoice(po_number="1005"):
    invoice = {
        "vendor": "Norton Lumber and Building Materials",
        "total": 350.0,
        "currency": "USD",
        "invoice_date": "11/26/2026",
        "line_items": [
            {"item_no": "Pump", "description": "Pump", "qty": 5, "price": 10, "amount": 50},
            {"item_no": "Rock Fountain", "description": "Rock Fountain", "qty": 2, "price": 125, "amount": 250},
        ],
    }
    if po_number:
        invoice["po_number"] = po_number
    return invoice


class _Store:
    """PO master with the Accounts Payable column names; remembers what was added."""

    def __init__(self, highest_auto=0):
        self.highest_auto = highest_auto
        self.rows: dict[str, dict] = {}

    async def ezfb_po_master_layout(self, *, tenant_id, form_id, auto_prefix):
        return {
            "table": "ezfb_x_items",
            "columns": ["itemid", "PO_Number", "Supplier", "PO_Amount", "Currency", "PO_Date", "PO_Line_Item"],
            "po_columns": ["PO_Number"],
            "highest_auto": self.highest_auto,
        }

    async def fetch_form_controls(self, *, tenant_id, form_id):
        return [
            {"name": "Description", "json_id": "c_desc"},
            {"name": "Quantity", "json_id": "c_qty"},
            {"name": "Unit Price", "json_id": "c_price"},
            {"name": "Amount", "json_id": "c_amount"},
        ]

    async def lookup_ezfb_po(self, *, tenant_id, form_id, po_number):
        row = self.rows.get(po_number)
        if not row:
            return None
        return {
            "po_number": row["PO_Number"],
            "vendor": row.get("Supplier"),
            "total": row.get("PO_Amount"),
            "currency": row.get("Currency"),
            "lines": decode_form_line_items(row.get("PO_Line_Item"), await self.fetch_form_controls(
                tenant_id=tenant_id, form_id=form_id)),
            "source": "form",
            "form_id": form_id,
        }


class _Ezofis:
    def __init__(self, store, *, fail=False):
        self.store = store
        self.fail = fail
        self.upserts: list[dict] = []

    async def lookup_po(self, **kwargs):
        return None

    async def upsert_form_entry(self, *, tenant_id, form_id, fields, match_column=None, match_value=None):
        self.upserts.append({"form_id": form_id, "fields": fields, "match_column": match_column,
                             "match_value": match_value})
        if self.fail:
            return None
        self.store.rows[fields[match_column]] = dict(fields)
        return dict(fields)


def _ctx(invoice, store, ezofis, *, job=None):
    return ApContext(
        tenant_id="tenant-1",
        item_key="i1",
        run_id="r1",
        session_id="s1",
        invoice_json=invoice,
        artifacts={},
        settings=_SETTINGS,
        ezofis=ezofis,
        llm=None,
        dispatcher=None,
        store=store,
        document_job=job if job is not None else {"form_id": INVOICE_FORM, "master_form_id": MASTER,
                                                  "master_source": "InternalForm"},
        thresholds={},
        form_id=INVOICE_FORM,
    )


@pytest.fixture
def environment(monkeypatch):
    """Set the tenant's catalog Environment for a test."""
    state = {"value": "sandbox"}

    async def fake(tenant_id):
        return state["value"]

    monkeypatch.setattr(po_auto_master, "tenant_environment", fake)
    return state


@pytest.mark.asyncio
async def test_sandbox_missing_po_is_added_and_matched(environment):
    store = _Store()
    ezofis = _Ezofis(store)
    result = await run_po_match(_ctx(_invoice(), store, ezofis))

    assert len(ezofis.upserts) == 1
    sent = ezofis.upserts[0]
    assert sent["form_id"] == MASTER
    assert sent["match_column"] == "PO_Number" and sent["match_value"] == "1005"
    assert sent["fields"]["Supplier"] == "Norton Lumber and Building Materials"
    assert sent["fields"]["PO_Amount"] == 350
    # PO lines are stored under the grid columns' jsonIds, like the form itself stores them.
    assert json.loads(sent["fields"]["PO_Line_Item"])[0]["c_qty"] == 5

    assert result.data["decision"] == "MATCHED"
    assert result.data["notice"].startswith("PO 1005 was not in your purchase order records.")
    assert result.data["po_auto_added"]["generated"] is False


@pytest.mark.asyncio
async def test_sandbox_invoice_without_po_number_gets_a_generated_one(environment):
    store = _Store(highest_auto=2)
    ezofis = _Ezofis(store)
    invoice = _invoice(po_number=None)
    result = await run_po_match(_ctx(invoice, store, ezofis))

    assert ezofis.upserts[0]["match_value"] == "AUTO-0003"
    assert invoice["po_number"] == "AUTO-0003"  # later steps and the request see the new number
    assert result.data["po_number"] == "AUTO-0003"
    assert "has no PO number. We generated PO AUTO-0003" in result.data["notice"]


@pytest.mark.asyncio
async def test_live_tenant_never_adds_a_po(environment):
    environment["value"] = "live"
    store = _Store()
    ezofis = _Ezofis(store)
    result = await run_po_match(_ctx(_invoice(), store, ezofis))
    assert ezofis.upserts == []
    assert result.data["decision"] == "NOT_MATCHED"
    assert "was not found" in result.data["reason"]

    no_po = await run_po_match(_ctx(_invoice(po_number=None), store, ezofis))
    assert no_po.data["reason"] == "Invoice has no PO number."


@pytest.mark.asyncio
async def test_connector_po_source_never_adds_a_po(environment):
    store = _Store()
    ezofis = _Ezofis(store)
    job = {"form_id": INVOICE_FORM, "master_source": "QuickBooks", "resource": "QUICKBOOKS"}
    result = await run_po_match(_ctx(_invoice(), store, ezofis, job=job))
    assert ezofis.upserts == []
    assert result.data["decision"] == "NOT_MATCHED"


@pytest.mark.asyncio
async def test_po_already_in_master_is_not_added_again(environment):
    store = _Store()
    store.rows["1005"] = {"PO_Number": "1005", "Supplier": "Norton Lumber and Building Materials", "PO_Amount": 350}
    ezofis = _Ezofis(store)
    result = await run_po_match(_ctx(_invoice(), store, ezofis))
    assert ezofis.upserts == []
    assert "notice" not in result.data


@pytest.mark.asyncio
async def test_failed_write_keeps_the_normal_result(environment):
    store = _Store()
    ezofis = _Ezofis(store, fail=True)
    result = await run_po_match(_ctx(_invoice(), store, ezofis))
    assert result.data["decision"] == "NOT_MATCHED"
    assert "notice" not in result.data

    invoice = _invoice(po_number=None)
    no_po = await run_po_match(_ctx(invoice, store, ezofis))
    assert no_po.data["reason"] == "Invoice has no PO number."
    assert "po_number" not in invoice


class _Progress:
    enabled = True

    def __init__(self):
        self.messages: list[str] = []

    async def report(self, stage, message, percent):
        self.messages.append(message)


@pytest.mark.asyncio
async def test_progress_tells_the_user_while_the_run_goes_on(environment, monkeypatch):
    monkeypatch.setattr(po_auto_master, "NOTICE_HOLD_SECONDS", 0)
    store = _Store(highest_auto=2)

    ctx = _ctx(_invoice(), store, _Ezofis(store))
    ctx.progress = _Progress()
    await run_po_match(ctx)
    assert ctx.progress.messages == ["No purchase order found: PO 1005", "Purchase order added: PO 1005"]

    ctx = _ctx(_invoice(po_number=None), store, _Ezofis(store))
    ctx.progress = _Progress()
    await run_po_match(ctx)
    assert ctx.progress.messages == [
        "No PO number on this invoice: generated PO AUTO-0003",
        "Purchase order added: PO AUTO-0003",
    ]


def test_master_with_vendor_code_name_and_gross_amount():
    """Invoice Process_MF style: PO_Number, Vendor (code) + Vendor_Name, Gross_Amount (before tax), PODetail grid."""
    invoice = {"vendor": "Acme Ltd", "total": 110.0, "tax": 10.0, "line_items": [{"description": "Bolt", "qty": 2,
                                                                                  "price": 50, "amount": 100}]}
    fields = po_auto_master.build_master_fields(
        invoice,
        po_number="90011",
        po_column="PO_Number",
        columns=["PO_Number", "Vendor", "Vendor_Name", "Gross_Amount", "PODetail"],
    )
    assert fields["Vendor"] == "Acme Ltd" and fields["Vendor_Name"] == "Acme Ltd"
    assert fields["Gross_Amount"] == 100  # total minus tax
    # No grid column controls known: plain labels, which the PO lookup still reads back.
    lines = decode_form_line_items(fields["PODetail"], [])
    assert lines[0]["description"] == "Bolt" and lines[0]["qty"] == 2


@pytest.mark.parametrize(
    "po_number, label",
    [
        ("1005", "PO 1005"),
        ("4500123", "PO 4500123"),
        ("AUTO-0003", "PO AUTO-0003"),
        ("PO-1001", "PO-1001"),
        ("PO 1001", "PO 1001"),
        ("po1234", "po1234"),
        ("P.O. 77", "P.O. 77"),
        ("POLAR-9", "PO POLAR-9"),
    ],
)
def test_po_label_never_doubles_po(po_number, label):
    assert po_auto_master.po_label(po_number) == label


def test_notice_and_progress_do_not_say_po_po():
    text = po_auto_master.notice("PO-1001", generated=False)
    assert text.startswith("PO-1001 was not in your purchase order records.")
    assert "PO PO" not in text
    progress = po_auto_master.PROGRESS_PO_ADDED.format(po=po_auto_master.po_label("PO-1001"))
    assert progress == "Purchase order added: PO-1001"


@pytest.mark.asyncio
async def test_live_tenant_not_found_reason_does_not_say_po_po(environment):
    environment["value"] = "live"
    store = _Store()
    result = await run_po_match(_ctx(_invoice(po_number="PO-1005"), store, _Ezofis(store)))
    assert result.data["reason"] == "PO-1005 was not found."

    plain = await run_po_match(_ctx(_invoice(po_number="1005"), store, _Ezofis(store)))
    assert plain.data["reason"] == "PO 1005 was not found."
