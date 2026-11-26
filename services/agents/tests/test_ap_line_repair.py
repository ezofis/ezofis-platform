"""Key match: fill a missing line quantity / fix a wrong line amount from the invoice's OCR text."""
from app.ap_skills.line_repair import repair_line_items_from_ocr

# OCR text of INV-2026-3101 (inv-2.pdf), line-item area.
OCR_3101 = (
    "DESCRIPTION | QUANTITY | SHIPPED | SHIP | UOM | UNIT PRICE | PRICE | UOM | DISC | % | AMOUNT | 1 | NET-RTR-220 | "
    "Network Edge Router | 2 | EA | 250.00 | EA | 500.00 | 2 | NET-SW-140 | Managed Network Switch | 3 | EA | 300.00 | "
    "EA | 900.00 | PLEASE REMIT PAYMENT TO: | Sub Total: | $1,400.00"
)

# OCR text of INV-2026-6001 (inv-1.pdf), line-item area: the code and description come before the numbers.
OCR_6001 = (
    "Line # Product And Description Qty Ordered Qty B/O Qty Shipped U/M Unit Price Ext Price\n"
    "ICP1001\nINDUSTRIAL CONTROL PANEL\n6\n0\n6\nEA\n254.00\n1524.00\n"
    "PDU2001\nPOWER DISTRIBUTION UNIT\n9\n0\n9\nEA\n270.00\n2430.00\n"
    "NER3001\nNETWORK EQUIPMENT RACK\n3\n0\n3\nEA\n217.00\n651.00\n3 Lines Total"
)


def test_missing_quantity_is_filled_from_the_row():
    invoice = {
        "line_items": [
            {"description": "Network Edge Router", "qty": 2, "price": "250.00", "amount": "500.00"},
            {"description": "Managed Network Switch", "qty": None, "price": "300.00", "amount": "900.00"},
        ]
    }
    changes = repair_line_items_from_ocr(invoice, OCR_3101)
    assert invoice["line_items"][1]["qty"] == 3
    assert invoice["line_items"][0]["qty"] == 2  # a correct line is not touched
    assert changes == [{"line": 2, "field": "qty", "from": None, "to": 3}]


def test_lost_decimal_amount_is_fixed_and_missing_quantity_filled():
    invoice = {
        "line_items": [
            {"description": "INDUSTRIAL CONTROL PANEL", "qty": 6, "price": "254.00", "amount": "1524.00"},
            {"description": "POWER DISTRIBUTION UNIT", "qty": 9, "price": "270.00", "amount": "243000.00"},
            {"description": "NETWORK EQUIPMENT RACK", "qty": None, "price": "217.00", "amount": "651.00"},
        ]
    }
    repair_line_items_from_ocr(invoice, OCR_6001)
    assert invoice["line_items"][1]["amount"] == "2430.00"
    assert invoice["line_items"][2]["qty"] == 3


def test_item_number_is_used_as_the_key_first():
    invoice = {"line_items": [{"item_no": "NET-SW-140", "description": "Switch", "qty": None, "price": 300, "amount": 900}]}
    repair_line_items_from_ocr(invoice, OCR_3101)
    assert invoice["line_items"][0]["qty"] == 3


def test_a_real_short_ship_is_not_changed():
    # The invoice really bills 5 of 9: qty 5 x 39 = 195 adds up, so nothing changes.
    ocr = "1 | PT-3002 | Precision shaft collar | PC | 5 | 39.00 | 195.00"
    invoice = {"line_items": [{"description": "Precision shaft collar", "qty": 5, "price": "39.00", "amount": "195.00"}]}
    assert repair_line_items_from_ocr(invoice, ocr) == []
    assert invoice["line_items"][0]["qty"] == 5


def test_nothing_changes_when_the_numbers_do_not_prove_it():
    invoice = {"line_items": [{"description": "Managed Network Switch", "qty": None, "price": "300.00", "amount": "950.00"}]}
    assert repair_line_items_from_ocr(invoice, OCR_3101) == []  # no row number x 300 = 950
    assert invoice["line_items"][0]["qty"] is None


def test_unknown_key_or_no_ocr_text_changes_nothing():
    invoice = {"line_items": [{"description": "Not on the invoice", "qty": None, "price": 10, "amount": 30}]}
    assert repair_line_items_from_ocr(invoice, OCR_3101) == []
    assert repair_line_items_from_ocr(invoice, "") == []
