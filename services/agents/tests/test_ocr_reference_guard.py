from app.ocr_skills.reference_guard import clear_wrong_invoice_numbers, is_invoice_number_field

DELIVERY_NOTE = """Fresh Express L.L.C
FRESH EXPRESS DELIVERY NOTE
PO#(00818518)
DN-25-04031506 SO-25-0432050 IMPERIAL CLUB LOUNGE
"""

INVOICE = """ACME Trading LLC
TAX INVOICE
Invoice No: INV-2025-0042
PO Number: 00818518
"""


def _value(fields, name):
    return next(f["value"] for f in fields if f["name"] == name)


def test_invoice_number_field_names():
    assert is_invoice_number_field("Invoice Number")
    assert is_invoice_number_field("InvoiceNo")
    assert is_invoice_number_field("Invoice #")
    assert is_invoice_number_field("Tax Invoice No")
    assert not is_invoice_number_field("Invoice Date")
    assert not is_invoice_number_field("Invoice Amount")
    assert not is_invoice_number_field("PO Number")


def test_sales_order_number_is_cleared():
    fields = [{"name": "Invoice Number", "value": "SO-25-0417852", "type": "SHORT_TEXT"}]
    assert _value(clear_wrong_invoice_numbers(fields, INVOICE), "Invoice Number") is None


def test_delivery_note_with_no_invoice_label_has_no_invoice_number():
    fields = [{"name": "Invoice Number", "value": "04031506", "type": "SHORT_TEXT"}]
    assert _value(clear_wrong_invoice_numbers(fields, DELIVERY_NOTE), "Invoice Number") is None


def test_value_equal_to_the_po_number_is_cleared():
    fields = [
        {"name": "PO Number", "value": "00818518", "type": "SHORT_TEXT"},
        {"name": "Invoice Number", "value": "00818518", "type": "SHORT_TEXT"},
    ]
    out = clear_wrong_invoice_numbers(fields, INVOICE)
    assert _value(out, "Invoice Number") is None
    assert _value(out, "PO Number") == "00818518"


def test_real_invoice_number_is_kept():
    fields = [
        {"name": "PO Number", "value": "00818518", "type": "SHORT_TEXT"},
        {"name": "Invoice Number", "value": "INV-2025-0042", "type": "SHORT_TEXT"},
    ]
    assert _value(clear_wrong_invoice_numbers(fields, INVOICE), "Invoice Number") == "INV-2025-0042"


def test_other_fields_are_untouched():
    fields = [
        {"name": "Delivery Note Number", "value": "DN-25-04031506", "type": "SHORT_TEXT"},
        {"name": "Invoice Number", "value": None, "type": "SHORT_TEXT"},
    ]
    out = clear_wrong_invoice_numbers(fields, DELIVERY_NOTE)
    assert _value(out, "Delivery Note Number") == "DN-25-04031506"
    assert _value(out, "Invoice Number") is None
