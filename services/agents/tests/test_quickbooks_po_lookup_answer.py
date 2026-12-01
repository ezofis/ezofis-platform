"""The agent reads the API's QuickBooks PO lookup answer ({"found", "purchaseOrder"}) as a PO."""
from app.integrations.ezofis_client import quickbooks_po_from_lookup

ANSWER = {
    "found": True,
    "poNumber": "1005",
    "purchaseOrder": {
        "PO Number": "1005",
        "Vendor Name": "Norton Lumber and Building Materials",
        "Vendor": "46",
        "PO Date": "2026-11-26",
        "PO Amount": 350.00,
        "Currency": "USD",
        "Vendor Address": "Julie Norton, Norton Lumber and Building Materials, 4528 Country Road, Middlefield, CA 94303",
        "Ship To Address": "Sandbox Company US e373, 123 Sierra Way, San Pablo, CA 87999",
        "PO Status": "Open",
        "PO Line Item": [
            {"line_no": 1, "item_no": "Pump", "description": "Fountain Pump", "quantity": 5, "uom": "EA",
             "rate": 10, "line_amount": 50.00},
            {"line_no": 2, "item_no": "Rock Fountain", "description": "Rock Fountain", "quantity": 2, "uom": "EA",
             "rate": 125, "line_amount": 250.00},
        ],
    },
}


def test_found_answer_becomes_a_po():
    po = quickbooks_po_from_lookup(ANSWER, "1005")
    assert po["po_number"] == "1005"
    assert po["vendor"] == "Norton Lumber and Building Materials"
    assert po["vendor_code"] == "46"
    assert po["total"] == 350.00 and po["currency"] == "USD" and po["po_date"] == "2026-11-26"
    assert po["source"] == "quickbooks"
    first = po["lines"][0]
    assert (first["description"], first["qty"], first["price"], first["amount"]) == ("Fountain Pump", 5, 10, 50.00)
    assert first["item_no"] == "Pump" and first["uom"] == "EA"


def test_not_found_or_other_shapes_give_none():
    assert quickbooks_po_from_lookup({"found": False, "poNumber": "1005", "purchaseOrder": None}, "1005") is None
    assert quickbooks_po_from_lookup({"items": []}, "1005") is None
    assert quickbooks_po_from_lookup(None, "1005") is None
