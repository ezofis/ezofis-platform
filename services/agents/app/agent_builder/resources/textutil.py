"""Small text helpers: header normalisation, number parsing, cell rendering."""
from __future__ import annotations

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any, Optional


def norm_header(text: Any) -> str:
    """``"Rule ID"`` / ``"rule-id"`` / ``" Rule_Id "`` all become ``rule_id``."""
    return re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_text(text: str) -> str:
    """Drop NUL and other control characters (PDF text layers contain them; PostgreSQL
    text/jsonb cannot store NUL)."""
    return _CONTROL.sub("", text)


def cell_text(value: Any) -> str:
    """Render a cell as plain text (no trailing .0 on whole numbers, ISO dates)."""
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, float):
        if value == int(value) and abs(value) < 1e15:
            return str(int(value))
        return repr(value)
    if isinstance(value, (datetime, date)):
        return value.date().isoformat() if isinstance(value, datetime) and value.time().isoformat() == "00:00:00" else value.isoformat()
    return re.sub(r"[ \t\r\f\v]+", " ", clean_text(str(value))).strip()


def text_value(value: Any) -> str:
    """Like ``cell_text`` but keeps inner whitespace of strings exactly (stored data must
    round-trip; ``cell_text`` collapses runs of spaces for keys and search text)."""
    return clean_text(value).strip() if isinstance(value, str) else cell_text(value)


_CURRENCY = re.compile(r"(?i)(usd|cad|eur|gbp|aud|inr|rs\.?|us\$|ca\$|c\$|[$€£¥₹])")


def parse_number(value: Any) -> Optional[Decimal]:
    """Parse a price/amount: ``"$1,234.50"``, ``"CAD 1 234,50"``, ``"(12.00)"``, ``"1.234,56 €"``.

    Returns None when the text is not a plain number (so callers can warn).
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return Decimal(str(value))
    if isinstance(value, Decimal):
        return value
    s = str(value).strip()
    if not s:
        return None
    neg = False
    if s.startswith("(") and s.endswith(")"):
        neg, s = True, s[1:-1]
    s = _CURRENCY.sub("", s)
    s = s.replace(" ", " ").replace(" ", " ").strip()
    if s.endswith("-"):
        neg, s = True, s[:-1]
    if s.startswith("-"):
        neg, s = True, s[1:]
    s = s.replace(" ", "")
    if not s or not re.fullmatch(r"[0-9.,']+", s):
        return None
    s = s.replace("'", "")
    if "," in s and "." in s:
        # the right-most separator is the decimal one
        if s.rfind(",") > s.rfind("."):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
    elif "," in s:
        head, _, tail = s.rpartition(",")
        if len(tail) == 3 and "," not in head and head and len(head) <= 3 and head.isdigit():
            s = s.replace(",", "")  # 1,234 -> thousands
        elif s.count(",") > 1:
            s = s.replace(",", "")
        else:
            s = head.replace(",", "") + "." + tail  # 12,5 -> 12.5
    elif s.count(".") > 1:
        s = s.replace(".", "")
    try:
        d = Decimal(s)
    except InvalidOperation:
        return None
    return -d if neg else d


def words(text: str) -> list[str]:
    return text.split()
