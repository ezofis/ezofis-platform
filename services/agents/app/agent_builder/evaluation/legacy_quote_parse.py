"""Recover the structured quote of a ticket that ran the original hard-coded workflow, from what the ticket row holds. Offline, no network, no model.

Sources, in order (the first that yields lines wins; the run file records which one):
1. ``quoteAgentResponse`` (then ``agentResponse``) of the row: JSON, or a Python-repr dict (single quotes; parsed with ``ast.literal_eval``, never ``eval``). The structured
   ``quote_result`` is looked up anywhere inside it (it may itself be a string holding JSON or a repr).
2. ``formData`` of the row, when its keys are labels (line item tables, subtotal / total / freight / HST, ALT = Quote 2, OPT = Quote 3).
3. the markdown ``reply`` text of the stored response (tables of items and total lines): the weakest source, a best-effort reading of text meant for a person.

The result has the shape the scorer already reads: ``{"quote_1": {"line_items": [...], "freight", "subtotal", "hst", "total", "discount"}, "quote_2": ..., "quote_3": ..., "hold_items": [...]}``.
"""
from __future__ import annotations

import ast
import json
import re
from typing import Any, Optional


def loads_lenient(text: Any) -> Any:
    """JSON, else a Python literal (dict repr with single quotes, None/True/False); None when neither. Never evaluates code."""
    if not isinstance(text, str):
        return text
    t = text.strip()
    if not t:
        return None
    for fn in (json.loads, ast.literal_eval):
        try:
            return fn(t)
        except (ValueError, SyntaxError, MemoryError, RecursionError):
            continue
    return None


def _snake(k: Any) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(k).lower()).strip("_")


def find_key(d: Any, key: str) -> Any:
    """First non-empty value under ``key`` (case/format-insensitive) anywhere in nested dicts/lists/strings-holding-JSON, breadth-first."""
    queue = [d]
    seen = 0
    while queue and seen < 5000:
        x = queue.pop(0)
        seen += 1
        if isinstance(x, str) and x[:1] in "{[":
            x = loads_lenient(x)
        if isinstance(x, dict):
            for k, v in x.items():
                if _snake(k) == key and v not in (None, "", [], {}):
                    return v
            queue.extend(x.values())
        elif isinstance(x, list):
            queue.extend(x)
    return None


def _line_count(q: Any) -> int:
    if not isinstance(q, dict):
        return 0
    for k, v in q.items():
        if _snake(k) in ("line_items", "line_item", "lines") and isinstance(v, list):
            return len(v)
    return 0


def has_lines(qr: Any) -> bool:
    if not isinstance(qr, dict):
        return False
    q1 = next((v for k, v in qr.items() if _snake(k) == "quote_1" and isinstance(v, dict)), qr)
    return _line_count(q1) > 0


def _as_dict(v: Any) -> Optional[dict]:
    v = loads_lenient(v) if isinstance(v, str) else v
    return v if isinstance(v, dict) else None


# ---------------------------------------------------------------- source 2: form data with label keys
_SECTION = {"": "quote_1", "alt": "quote_2", "quote_2": "quote_2", "opt": "quote_3", "quote_3": "quote_3"}
_FIELDS = {"line_item": "line_items", "line_items": "line_items", "lineitem": "line_items", "subtotal": "subtotal", "total": "total", "freight": "freight", "freight_estimate": "freight",
           "hst": "hst", "discount": "discount"}


def from_form_data(form: Any) -> Optional[dict]:
    fd = _as_dict(form)
    if not fd:
        return None
    out: dict[str, dict] = {}
    for key, val in fd.items():
        k = _snake(key)
        prefix = ""
        for p in ("quote_2", "quote_3", "alt", "opt"):
            if k.startswith(p + "_"):
                prefix, k = p, k[len(p) + 1:]
                break
        field = _FIELDS.get(k)
        if not field:
            continue
        v = loads_lenient(val) if isinstance(val, str) and val[:1] in "[{" else val
        if field == "line_items" and not isinstance(v, list):
            continue
        out.setdefault(_SECTION[prefix], {})[field] = v
    return {k: v for k, v in out.items() if v.get("line_items")} or None


# ---------------------------------------------------------------- source 3: the markdown reply
_NUM = r"-?\$?\s*[\d,]+(?:\.\d+)?"
_TOTALS = {"subtotal": r"sub\s*-?total", "discount": r"discount", "freight": r"freight(?:\s+estimate)?", "hst": r"(?:hst|tax)(?:\s*\(?[\d.]+%\)?)?", "total": r"(?:grand\s+)?total"}
_HEAD = {"code": ("code", "item", "product", "sku", "part", "item code", "product code"), "qty": ("qty", "quantity"), "price": ("unit price", "price", "unit", "rate"),
         "total": ("line total", "total", "amount", "extended")}


def _num(s: Any) -> Optional[float]:
    m = re.search(_NUM, str(s))
    return float(m.group().replace("$", "").replace(",", "").replace(" ", "")) if m else None


def parse_markdown(text: str) -> Optional[dict]:
    """Best-effort: markdown tables of items (header names code / qty / price) and total lines, split by headings that name Quote 2 / 3 (or Alternate / Option)."""
    if not isinstance(text, str) or "|" not in text:
        return None
    sections: dict[str, dict] = {}
    cur = "quote_1"
    cols: Optional[dict[str, int]] = None
    holds: list[str] = []
    in_hold = False
    lines = text.splitlines()
    headers = {i for i in range(len(lines) - 1) if lines[i].strip().startswith("|") and re.fullmatch(r"\|?[\s:|-]+\|?", lines[i + 1].strip() or "x") and "-" in lines[i + 1]}
    for ln, raw in enumerate(lines):
        line = raw.strip()
        low = line.lower()
        if line.startswith("#") or (line.startswith("**") and line.endswith("**") and "|" not in line and ":" not in line):
            in_hold = bool(re.search(r"\bhold|not found|unmatched|unable", low))
            if re.search(r"quote\s*2|alternat|\balt\b|option\s*(a|1|2)?\b", low):
                cur = "quote_2"
            if re.search(r"quote\s*3|\bopt\b|option\s*(b|3)\b", low):
                cur = "quote_3"
            cols = None
        if line.startswith("|"):
            cells = [c.strip().strip("*") for c in line.strip("|").split("|")]
            if all(re.fullmatch(r":?-{2,}:?", c.replace(" ", "")) for c in cells if c):
                continue
            names = [c.lower() for c in cells]
            if cols is None or any(n in _HEAD["qty"] for n in names):
                idx = {}
                for role, opts in _HEAD.items():
                    for i, n in enumerate(names):
                        if n in opts and role not in idx and i not in idx.values():
                            idx[role] = i
                if "qty" in idx and "code" in idx:
                    cols = idx
                    continue
            if cols is not None and len(cells) > max(cols.values()):
                qty = _num(cells[cols["qty"]])
                if qty is None or not cells[cols["code"]]:
                    continue
                item = {"product_code": cells[cols["code"]], "quantity": qty}
                if "price" in cols and _num(cells[cols["price"]]) is not None:
                    item["unit_price"] = _num(cells[cols["price"]])
                if "total" in cols and _num(cells[cols["total"]]) is not None:
                    item["line_total"] = _num(cells[cols["total"]])
                (holds.append(cells[cols["code"]]) if in_hold else sections.setdefault(cur, {}).setdefault("line_items", []).append(item))
            elif in_hold and cells and cells[0] and ln not in headers:
                holds.append(cells[0])
            continue
        for field, pat in _TOTALS.items():
            m = re.match(rf"^[-*\s]*\**\s*({pat})\s*\**\s*[:=]?\**\s*\|?\s*({_NUM})", line, re.I)
            if m:
                v = _num(m.group(2))
                if v is not None:
                    sections.setdefault(cur, {}).setdefault(field, v)
                break
    sections = {k: v for k, v in sections.items() if v.get("line_items")}
    if not sections:
        return None
    if holds:
        sections["hold_items"] = [{"item": h} for h in holds]  # type: ignore[assignment]
    return sections


# ---------------------------------------------------------------- the cascade
def extract_quote(row: dict[str, Any]) -> tuple[Optional[dict], str, str]:
    """-> (quote_result or None, source, note). ``source`` is one of quote_result, form_data, markdown_reply, none; ``note`` says in words what was read."""
    low = {str(k).lower(): v for k, v in (row or {}).items()}
    docs = []
    for name in ("quoteagentresponse", "agentresponse"):
        v = low.get(name)
        if v:
            docs.append((name, loads_lenient(v) if isinstance(v, str) else v))
    empty = None
    for name, doc in docs:
        qr = _as_dict(find_key(doc, "quote_result"))
        if qr and has_lines(qr):
            return qr, "quote_result", f"quote_result found in {name}"
        if qr and empty is None:
            empty = (qr, name)
    if empty:  # a real result with no priced lines (everything held): valid, not a read failure; no weaker source is consulted
        return empty[0], "quote_result", f"quote_result found in {empty[1]}: hard-coded returned no priced lines"
    qr = from_form_data(low.get("formdata"))
    if qr:
        return qr, "form_data", "structured quote read from the ticket's form data (label keys)"
    for name, doc in docs:
        reply = find_key(doc, "reply") if not isinstance(doc, str) else doc
        qr = parse_markdown(reply) if isinstance(reply, str) else None
        if qr:
            return qr, "markdown_reply", f"no structured quote in the row: parsed the markdown reply of {name} (best effort)"
    return None, "none", "no quote lines in quoteAgentResponse, agentResponse, formData or the markdown reply"
