from app.ocr_skills.reference_guard import (
    clear_wrong_invoice_numbers,
    fill_invoice_number_from_filename,
    invoice_number_from_filename,
    is_invoice_number_field,
)

# OCR text of the Fresh Express delivery note marked "04029203" by hand (the handwriting is not read).
HAKKASAN_NOTE = """Fresh Express L.L.C
P.O Box 29190 Dubai
United Arab Emirates
FRESH EXPRESS
DELIVERY NOTE
01010093
ATLANTIS THE PALM LIMITED
PO#(00808377)
Del Date: 18-Apr-2025
Payment Terms: 30 Days SOA
Currency: AED
DN-25-04031505 SO-25-0417852 HAKKASAN
SRL Code Description UOM QTY Unit Price VAT % VAT Value Total
1 0112001031 GREEN ASPARAGUS PERU, 5 KG/BOX, JUMBO KG 8.000
"""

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


def test_invoice_number_from_filename():
    assert invoice_number_from_filename("INV-25-04029203.pdf") == "04029203"
    assert invoice_number_from_filename("tenant/repo/INV-25-04029202.pdf") == "04029202"
    assert invoice_number_from_filename("Invoice_04029203.PDF") == "04029203"
    assert invoice_number_from_filename("TAX INV 04029203.pdf") == "04029203"
    assert invoice_number_from_filename("DN-25-04031505.pdf") is None
    assert invoice_number_from_filename("inventory-2025.pdf") is None
    assert invoice_number_from_filename("scan.pdf") is None
    assert invoice_number_from_filename(None) is None


def test_hakkasan_delivery_note_gets_the_handwritten_number_from_the_file_name():
    # What the model returned before: the sales order number as the invoice number.
    fields = [
        {"name": "PO Number", "value": "00808377", "type": "SHORT_TEXT"},
        {"name": "Invoice Number", "value": "SO-25-0417852", "type": "SHORT_TEXT"},
        {"name": "Delivery Note Number", "value": "DN-25-04031505", "type": "SHORT_TEXT"},
    ]
    out = clear_wrong_invoice_numbers(fields, HAKKASAN_NOTE)
    out = fill_invoice_number_from_filename(out, "INV-25-04029203.pdf")
    assert _value(out, "Invoice Number") == "04029203"
    assert _value(out, "PO Number") == "00808377"
    assert _value(out, "Delivery Note Number") == "DN-25-04031505"


def test_hakkasan_delivery_note_without_an_invoice_file_name_stays_empty():
    fields = [{"name": "Invoice Number", "value": "SO-25-0417852", "type": "SHORT_TEXT"}]
    out = clear_wrong_invoice_numbers(fields, HAKKASAN_NOTE)
    out = fill_invoice_number_from_filename(out, "scan_0012.pdf")
    assert _value(out, "Invoice Number") is None


def test_invoice_number_found_on_the_page_is_not_replaced_by_the_file_name():
    fields = [{"name": "Invoice Number", "value": "INV-2025-0042", "type": "SHORT_TEXT"}]
    out = fill_invoice_number_from_filename(clear_wrong_invoice_numbers(fields, INVOICE), "INV-25-04029203.pdf")
    assert _value(out, "Invoice Number") == "INV-2025-0042"
