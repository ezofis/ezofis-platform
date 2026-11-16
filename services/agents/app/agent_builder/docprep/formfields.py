"""Faithful reading of PDF form fields (AcroForm widgets) for the text-layer reader. Generic: no form is special-cased.

The typed answers of a filled form live in the widgets, not in the printed text, and a widget's own name is usually meaningless
(``TextField1[24]``). So every widget is tied to what a person sees: the printed caption in its row, the column header above it
(``Config #1`` in a multi-configuration grid) and the nearest bold heading above. The result is

* ``form_fields``: ``[{page, name, label, group, section, type, value, state}]`` for EVERY widget, where ``state`` is ``selected`` or
  ``not_selected`` for check boxes and radio buttons, ``filled`` or ``empty`` for everything else (a value of only blanks is empty);
* a block of text per page (``render_page_block``) that is appended to that page's text, so every consumer of the document text
  (``read_attachment``, ``read_document``, the prompt) sees the answers next to the printed form. Without it the agents only see the
  blank template.

Geometry is in PDF points, y from the top (PyMuPDF). Nothing here raises: a widget that cannot be tied to a caption keeps its name.
"""
from __future__ import annotations

import re
from typing import Any, Optional

MAX_FIELDS_PER_PAGE = 2000
MAX_CAPTION = 90
BAND_TOLERANCE = 2.5
HEADER_REACH = 70.0
_WS = re.compile(r"\s+")
_HEADER = re.compile(r"^[A-Za-z][A-Za-z. ]{0,18}\s*#?\s*\d{1,2}$")  # a short numbered column header: "Config. #1", "Car 2", "Option 3"


def _clean(text: str) -> str:
    return _WS.sub(" ", text or "").strip(" : \t")


def _blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip()) or value is False or value == "Off"


def _overlap(a0: float, a1: float, b0: float, b1: float) -> float:
    return max(0.0, min(a1, b1) - max(a0, b0))


def _value_text(v: Any) -> str:
    if isinstance(v, (list, tuple)):
        return ", ".join(x for x in (_value_text(i) for i in v) if x)
    return "" if v is None else _clean(str(v))


def _lines(page: Any) -> list[dict[str, Any]]:
    """Printed text lines: ``{x0, y0, x1, y1, text, bold}``; words of one line are joined left to right."""
    out: list[dict[str, Any]] = []
    try:
        data = page.get_text("dict")
    except Exception:  # noqa: BLE001
        return out
    for block in data.get("blocks", []):
        for line in block.get("lines", []):
            spans = [s for s in line.get("spans", []) if (s.get("text") or "").strip()]
            if not spans:
                continue
            x0, y0, x1, y1 = line["bbox"]
            out.append({"x0": x0, "y0": y0, "x1": x1, "y1": y1, "text": _clean(" ".join(s["text"] for s in spans)),
                        "bold": all(bool(s.get("flags", 0) & 16) or "bold" in str(s.get("font", "")).lower() for s in spans)})
    return out


def _words(page: Any) -> list[tuple[float, float, float, float, str]]:
    try:
        return [(w[0], w[1], w[2], w[3], w[4]) for w in page.get_text("words")]
    except Exception:  # noqa: BLE001
        return []


def _widget_kind(w: Any) -> str:
    t = str(getattr(w, "field_type_string", "") or "")
    return {"CheckBox": "checkbox", "RadioButton": "radio", "ComboBox": "choice", "ListBox": "choice", "Text": "text", "Signature": "signature",
            "Button": "button"}.get(t, t.lower() or "text")


def _state_and_value(w: Any, kind: str) -> tuple[str, str]:
    raw = getattr(w, "field_value", None)
    if kind in ("checkbox", "radio"):
        try:
            on = w.on_state()
        except Exception:  # noqa: BLE001
            on = None
        selected = (not _blank(raw)) and (kind == "checkbox" or on in (None, False) or str(raw) == str(on) or raw is True)
        label = str(on) if on and on is not True else ""
        return ("selected" if selected else "not_selected"), (label if selected else "")
    text = _value_text(raw)
    return ("filled" if text else "empty"), text


def _caption_between(words: list[tuple[float, float, float, float, str]], band: tuple[float, float], left: float, right: float) -> str:
    """Printed words in the vertical band whose horizontal extent lies within [left, right], left to right."""
    hit = [w for w in words if _overlap(w[1], w[3], band[0], band[1]) >= 0.5 * min(w[3] - w[1], band[1] - band[0]) and w[0] >= left - 1 and w[2] <= right + 1]
    text = _clean(" ".join(w[4] for w in sorted(hit, key=lambda w: w[0])))
    half = len(text) // 2
    if len(text) % 2 == 1 and text[:half] == text[half + 1:]:  # a read-only box repeating the printed caption beside it
        text = text[:half]
    return text


def read_page_widgets(page: Any) -> list[dict[str, Any]]:
    """Every widget of the page with its caption, group and section. ``[]`` when the page has none."""
    try:
        widgets = list(page.widgets() or [])
    except Exception:  # noqa: BLE001 - widgets are optional
        return []
    widgets = widgets[:MAX_FIELDS_PER_PAGE]
    if not widgets:
        return []
    words, lines = _words(page), _lines(page)
    rows: list[dict[str, Any]] = []
    for w in widgets:
        kind = _widget_kind(w)
        if kind == "button":  # push buttons (print, reset) carry no answer
            continue
        r = w.rect
        state, value = _state_and_value(w, kind)
        if kind == "text" and int(getattr(w, "field_flags", 0) or 0) & 1 and value:
            if not any(r.x0 - 1 <= (w0 + w2) / 2 <= r.x1 + 1 and r.y0 - 1 <= (w1 + w3) / 2 <= r.y1 + 1 for w0, w1, w2, w3, _ in words):
                words.append((r.x0, r.y0, r.x1, r.y1, value))  # a read-only box is printed text (a caption), not an answer
            continue
        rows.append({"w": w, "kind": kind, "x0": r.x0, "y0": r.y0, "x1": r.x1, "y1": r.y1, "state": state, "value": value,
                     "readonly": bool(int(getattr(w, "field_flags", 0) or 0) & 1)})
    for row in rows:
        row["sibs"] = sorted((o for o in rows if o is not row and _overlap(o["y0"], o["y1"], row["y0"], row["y1"]) >= 0.5 * min(o["y1"] - o["y0"], row["y1"] - row["y0"])),
                             key=lambda o: o["x0"])
    first_caption: dict[int, str] = {}

    def row_caption(row: dict[str, Any]) -> str:
        band = (row["y0"] - BAND_TOLERANCE, row["y1"] + BAND_TOLERANCE)
        group = [row] + row["sibs"]
        leftmost = min(group, key=lambda o: o["x0"])
        key = id(leftmost)
        if key not in first_caption:
            first_caption[key] = _caption_between(words, band, 0.0, leftmost["x0"])
        return first_caption[key]

    for row in rows:
        band = (row["y0"] - BAND_TOLERANCE, row["y1"] + BAND_TOLERANCE)
        left_sibs = [o for o in row["sibs"] if o["x1"] <= row["x0"] + 1]
        prev = left_sibs[-1] if left_sibs else None
        right_sibs = [o for o in row["sibs"] if o["x0"] >= row["x1"] - 1]
        caption = ""
        widths = [o["x1"] - o["x0"] for o in row["sibs"] if o["kind"] == row["kind"]]
        width = row["x1"] - row["x0"]
        grid_row = row["kind"] in ("text", "choice") and len([x for x in widths if abs(x - width) <= 0.2 * max(width, 1.0)]) >= 2  # 3+ equally wide cells: a grid row
        if grid_row:
            caption = row_caption(row)
        option = ""
        if row["kind"] in ("checkbox", "radio"):  # the printed option text sits to the right of the box; the question is the row caption
            limit = right_sibs[0]["x0"] if right_sibs else row["x1"] + 160
            option = _caption_between(words, band, row["x1"], min(limit, row["x1"] + 160))
            caption = row_caption(row) if option else ""
            if caption == option:
                caption = ""
        row["option"] = option[:MAX_CAPTION]
        if not caption:
            caption = _caption_between(words, band, prev["x1"] if prev else 0.0, row["x0"])
        if not caption and prev is not None and prev["readonly"] and prev["state"] == "filled":
            caption = prev["value"]  # a read-only text box used as a printed caption
        if not caption:
            caption = row_caption(row)
        if not caption:  # a caption above the box ("Name" over an empty line)
            above = [ln for ln in lines if ln["y1"] <= row["y0"] + 1 and row["y0"] - ln["y1"] <= 14 and _overlap(ln["x0"], ln["x1"], row["x0"], row["x1"]) > 0]
            if above:
                caption = max(above, key=lambda ln: ln["y1"])["text"]
        row["label"] = (caption or row["option"])[:MAX_CAPTION]
        # column header: the nearest numbered header line ("Config. #1", "Car 2") above the cell that overlaps it horizontally
        heads_num = [ln for ln in lines if _HEADER.match(ln["text"]) and ln["y1"] <= row["y0"] + 1
                     and _overlap(ln["x0"], ln["x1"], row["x0"], row["x1"]) >= 0.5 * min(row["x1"] - row["x0"], ln["x1"] - ln["x0"])]
        row["group"] = None
        if grid_row:  # only cells of a grid row belong to a column
            if heads_num:
                row["group"] = max(heads_num, key=lambda ln: ln["y1"])["text"][:40]
            elif len(widths) >= 3:  # a numbered column header was not printed: number the cells of wide grid rows
                same = sorted([row] + [o for o in row["sibs"] if o["kind"] == row["kind"] and abs((o["x1"] - o["x0"]) - width) <= 0.2 * max(width, 1.0)], key=lambda o: o["x0"])
                row["group"] = f"column {same.index(row) + 1}"
        heads = [ln for ln in lines if ln["bold"] and ln["y1"] <= row["y0"] + 1 and 3 <= len(ln["text"]) <= 90]
        row["section"] = max(heads, key=lambda ln: ln["y1"])["text"] if heads else None
    return rows


def page_fields(page: Any, page_no: int) -> list[dict[str, Any]]:
    """The ``form_fields`` entries of one page (see the module docstring)."""
    out = []
    for r in sorted(read_page_widgets(page), key=lambda r: (round(r["y0"] / 4), r["x0"])):
        w = r["w"]
        out.append({"page": page_no, "name": str(getattr(w, "field_name", "") or ""), "label": r["label"], "group": r["group"], "section": r["section"],
                    "type": r["kind"], "option": r.get("option", ""), "value": r["value"], "state": r["state"], "x": round(r["x0"], 1), "y": round(r["y0"], 1)})
    return out


def is_answered(f: dict[str, Any]) -> bool:
    return f["state"] in ("filled", "selected")


def render_page_block(fields: list[dict[str, Any]], *, max_chars: int = 12000) -> str:
    """Text appended to a page: the answers with their captions, selection states, and a compact list of what is not filled."""
    if not fields:
        return ""
    answered = [f for f in fields if is_answered(f)]
    lines = ["[Form fields on this page: typed answers read from the PDF form fields. They are NOT in the printed text above. "
             "Each line is caption [column] = value; selected / not selected are check boxes and radio buttons.]"]
    for f in answered:
        tag = f" [{f['group']}]" if f["group"] else ""
        caption = f["label"] or f["name"]
        if f["type"] in ("checkbox", "radio"):
            chosen = f["option"] or (f["value"] if f["value"] and f["value"].lower() not in ("yes", "on", "true", "1") else "")
            lines.append(f"- {caption}{tag}: " + (f"{chosen} (selected)" if chosen and chosen != caption else "selected"))
        else:
            lines.append(f"- {caption}{tag} = {f['value']}")
    boxes_off = [f for f in fields if f["type"] in ("checkbox", "radio") and f["state"] == "not_selected"]
    if boxes_off:
        off: dict[str, list[str]] = {}
        for f in boxes_off:
            off.setdefault(f["label"] or f["name"], []).append(f["option"] or f["name"])
        lines.append("Not selected: " + "; ".join(k + (": " + ", ".join(dict.fromkeys(v)) if any(x and x != k for x in v) else "") for k, v in list(off.items())[:60]))
    empty = [f for f in fields if f["state"] == "empty"]
    if empty:
        by2: dict[str, list[str]] = {}
        for f in empty:
            by2.setdefault(f["label"] or f["name"], []).append(f["group"] or "")
        shown = []
        for k, v in list(by2.items())[:80]:
            shown.append(k + (f" [{', '.join(g for g in v if g)}]" if any(v) else ""))
        more = f" (+{len(by2) - 80} more)" if len(by2) > 80 else ""
        lines.append("Not filled: " + "; ".join(shown) + more)
    text = "\n".join(lines)
    return text if len(text) <= max_chars else text[:max_chars] + "\n[form field list truncated]"
