"""How a PO number is written in AP messages: never "PO PO-1001".

Used by every AP message that names a PO (PO matching reasons, connector lookups, sandbox PO notices).
"""
from __future__ import annotations

import re

# "PO", "P.O." at the start of the number, followed by a separator or a digit ("PO-1001", "PO 45", "PO1234").
_PO_PREFIX = re.compile(r"^p\.?o\.?(?=[\s#:_.\-]|\d)", re.IGNORECASE)


def po_label(po_number: object) -> str:
    """``PO 1005`` for a bare number; a number that already starts with PO (``PO-1001``) is kept as is."""
    text = str(po_number or "").strip()
    return text if _PO_PREFIX.match(text) else f"PO {text}"
