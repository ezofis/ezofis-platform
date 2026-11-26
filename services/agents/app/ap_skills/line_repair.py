"""Key match: fill a missing line quantity, or fix a line amount, from the invoice's own OCR text.

The extraction (LLM or text rules) sometimes drops a line's quantity or loses an amount's decimal point (2430.00 read as
243000). The OCR text itself is usually right. For each line we find its key (item number, else description) in the
text, take the numbers printed after it on that row, and only change the line when the numbers prove it:
quantity x unit price = line amount. Anything that does not add up is left as it is.
"""
from __future__ import annotations

import re
from typing import Any, Optional

_NUMBER = re.compile(r"(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])\d+(?:\.\d+)?(?![\w])")
_WINDOW = 240  # characters after the key that still belong to the row
_CENT = 0.011


def _num(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).replace(",", "").replace("$", "").strip()
    try:
        return float(text)
    except ValueError:
        return None


def _flat(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("|", " ")).strip()


def _key_positions(flat: str, key: str) -> list[int]:
    key = _flat(key)
    if len(key) < 3:
        return []
    return [match.start() for match in re.finditer(re.escape(key), flat, re.IGNORECASE)]


def _row_numbers(flat: str, line: dict[str, Any], next_starts: list[int]) -> Optional[list[float]]:
    """Numbers printed after the line's key, up to the next line's key (or a short window)."""
    for key in (line.get("item_no"), line.get("description")):
        if not key:
            continue
        positions = _key_positions(flat, str(key))
        if len(positions) != 1:  # missing or ambiguous: do not guess
            continue
        start = positions[0] + len(_flat(str(key)))
        end = min([start + _WINDOW] + [pos for pos in next_starts if pos > start])
        return [float(m.group(0).replace(",", "")) for m in _NUMBER.finditer(flat[start:end])]
    return None


def _close(a: float, b: float) -> bool:
    return abs(a - b) <= _CENT


def repair_line_items_from_ocr(invoice: dict[str, Any], ocr_text: str) -> list[dict[str, Any]]:
    """Fill or fix line quantities and amounts in place. Returns what was changed (empty when nothing)."""
    lines = invoice.get("line_items") if isinstance(invoice, dict) else None
    if not isinstance(lines, list) or not lines or not (ocr_text or "").strip():
        return []
    flat = _flat(ocr_text)
    starts: list[int] = []
    for line in lines:
        if not isinstance(line, dict):
            continue
        for key in (line.get("item_no"), line.get("description")):
            positions = _key_positions(flat, str(key or ""))
            if len(positions) == 1:
                starts.append(positions[0])
                break
    changes: list[dict[str, Any]] = []
    for index, line in enumerate(lines):
        if not isinstance(line, dict):
            continue
        qty, price, amount = _num(line.get("qty")), _num(line.get("price")), _num(line.get("amount"))
        qty_ok = qty is not None and qty > 0
        if price is None or price <= 0:
            continue
        if qty_ok and amount is not None and _close(qty * price, amount):
            continue  # already adds up
        numbers = _row_numbers(flat, line, starts)
        if not numbers:
            continue
        change: dict[str, Any] = {"line": index + 1}
        if not qty_ok and amount is not None:
            # Missing quantity: a number on the row that times the price gives the amount.
            found = next((n for n in numbers if n > 0 and _close(n * price, amount)), None)
            if found is not None:
                line["qty"] = int(found) if float(found).is_integer() else found
                change.update({"field": "qty", "from": None, "to": line["qty"]})
        elif qty_ok:
            # Wrong amount (for example a lost decimal point): the row prints qty x price.
            expected = round(qty * price, 2)
            if any(_close(n, expected) for n in numbers):
                change.update({"field": "amount", "from": line.get("amount"), "to": f"{expected:.2f}"})
                line["amount"] = f"{expected:.2f}"
        if "field" in change:
            changes.append(change)
    return changes
