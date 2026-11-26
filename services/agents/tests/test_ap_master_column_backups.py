"""PO masters with other column names (Gross Amount, PODetail, Vendor + Vendor_Name, no Currency).

These are backups: a master with PO Amount / Supplier / Currency (the Accounts Payable PO Master) must behave as before.
"""
from app.ap_skills.agent_validation_response import _field_matching
from app.ap_skills.types import PO_TOTAL_FROM_GROSS, invoice_amount_for_po, po_vendor_names


def _row(rows, field):
    return next((row for row in rows if row["Field"] == field), None)


def test_invoice_amount_is_the_total_for_a_po_amount_master():
    po = {"total": 369.0, "vendor": "Sterling Industrial Distribution Ltd."}
    assert invoice_amount_for_po({"total": 369.0, "tax": 18.0}, po) == 369.0


def test_invoice_amount_is_before_tax_for_a_gross_amount_master():
    po = {"total": 351.0, "total_source": PO_TOTAL_FROM_GROSS}
    assert invoice_amount_for_po({"total": 369.0, "tax": 18.0}, po) == 351.0
    assert invoice_amount_for_po({"total": 369.0, "subtotal": 351.0}, po) == 351.0
    assert invoice_amount_for_po({"total": 351.0}, po) == 351.0


def test_vendor_names_add_the_master_vendor_name_next_to_the_code():
    assert po_vendor_names({"vendor": "VND002", "vendor_name": "Bluecrest Components Ltd"}) == [
        "VND002",
        "Bluecrest Components Ltd",
    ]
    assert po_vendor_names({"vendor": "Sterling Industrial Distribution Ltd."}) == [
        "Sterling Industrial Distribution Ltd."
    ]


def test_field_matching_for_a_gross_amount_master_without_currency():
    invoice = {"vendor": "Bluecrest Components Ltd", "po_number": "90002", "currency": "INR", "total": 351.0}
    po = {
        "po_number": "90002",
        "vendor": "VND002",
        "vendor_name": "Bluecrest Components Ltd",
        "total": 351.0,
        "total_source": PO_TOTAL_FROM_GROSS,
        "currency": None,
    }
    rows = _field_matching(invoice, po)
    assert _row(rows, "Currency") is None  # nothing to compare: no 0% row
    assert _row(rows, "Supplier")["PO Value"] == "Bluecrest Components Ltd"
    assert _row(rows, "Supplier")["Score"] == 100.0
    assert _row(rows, "Total Due")["Score"] == 100.0


def test_field_matching_for_a_po_amount_master_is_unchanged():
    invoice = {"vendor": "Sterling Industrial Distribution Ltd.", "po_number": "PO-50004", "currency": "USD", "total": 5203.65}
    po = {"po_number": "PO-50004", "vendor": "Sterling Industrial Distribution Ltd.", "total": 5203.65, "currency": "CAD"}
    rows = _field_matching(invoice, po)
    assert _row(rows, "Currency")["Score"] == 0.0  # a real currency difference is still caught
    assert _row(rows, "Total Due")["Score"] == 100.0
    assert _row(rows, "Supplier")["PO Value"] == "Sterling Industrial Distribution Ltd."
