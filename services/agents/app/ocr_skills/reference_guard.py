"""Clear an invoice number the model took from another reference on the page.

The model sometimes fills "Invoice Number" with the nearest number when the
document has none, for example a sales order number (SO-25-0417852) on a
delivery note. The value is cleared (null) so the user fills it in; nothing
else is changed.
"""
from __future__ import annotations

import re
from typing import Any

# Field names that mean "invoice number": InvoiceNo, Invoice Number, Invoice #, Tax Invoice No, Inv No, …
_INVOICE_FIELD = re.compile(r"^(tax)?inv(oice)?(no|nos|number|num|id|ref|reference)?$")

# Values that are another document's reference: SO-25-…, DN 25…, DO#…, PO-…, GRN-…
_OTHER_REFERENCE = re.compile(r"^\s*(so|dn|do|po|grn)\s*[-#:/.]?\s*\d", re.I)

# Field names whose value must never be reused as the invoice number.
_OTHER_FIELD = re.compile(
    r"(^po|purchaseorder|salesorder|^so(no|number|num)?$|deliverynote|deliveryorder|^dn(no|number)?$"
    r"|^do(no|number)?$|grn|goodsreceived|customer(code|no|number|id)|account(code|no|number))"
)

# A delivery note / delivery order / packing list with no invoice label anywhere has no invoice number.
_DELIVERY_DOCUMENT = re.compile(r"delivery\s*(note|order)|packing\s*(list|slip)", re.I)
_INVOICE_WORD = re.compile(r"invoice|\binv\b|\binv\s*(no|#)|فاتورة|facture|factura|rechnung", re.I)


def _compact(value: Any) -> str:
    return "".join(ch for ch in str(value or "").lower() if ch.isalnum())


def is_invoice_number_field(name: Any) -> bool:
    return bool(_INVOICE_FIELD.match(_compact(name)))


def clear_wrong_invoice_numbers(fields: list[dict[str, Any]], ocr_text: str) -> list[dict[str, Any]]:
    """Sets an invoice number field to null when its value is clearly another reference."""
    if not fields:
        return fields

    other_values = {
        _compact(field.get("value"))
        for field in fields
        if isinstance(field, dict)
        and field.get("value") not in (None, "")
        and not is_invoice_number_field(field.get("name"))
        and _OTHER_FIELD.search(_compact(field.get("name")))
    }
    no_invoice_on_page = bool(_DELIVERY_DOCUMENT.search(ocr_text or "")) and not _INVOICE_WORD.search(ocr_text or "")

    out: list[dict[str, Any]] = []
    for field in fields:
        if not isinstance(field, dict) or not is_invoice_number_field(field.get("name")):
            out.append(field)
            continue
        value = field.get("value")
        if value in (None, ""):
            out.append(field)
            continue
        text = str(value)
        if no_invoice_on_page or _OTHER_REFERENCE.match(text) or _compact(text) in other_values:
            out.append({**field, "value": None})
        else:
            out.append(field)
    return out
