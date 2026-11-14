"""Synthetic fixtures for the resource tests (nothing is read from customer files)."""
from __future__ import annotations

import io

import fitz
import openpyxl
import docx


def make_pdf(pages: list[str]) -> bytes:
    """One page per entry; an empty string makes a page without a text layer."""
    doc = fitz.open()
    for text in pages:
        page = doc.new_page()
        if text:
            y = 72
            for line in text.split("\n"):
                page.insert_text((72, y), line, fontsize=11)
                y += 16
    return doc.tobytes()


def make_docx(blocks: list) -> bytes:
    """blocks: ("h1", text) | ("p", text) | ("table", [[row cells], ...])."""
    d = docx.Document()
    for kind, val in blocks:
        if kind == "h1":
            d.add_heading(val, level=1)
        elif kind == "p":
            d.add_paragraph(val)
        elif kind == "table":
            t = d.add_table(rows=len(val), cols=len(val[0]))
            for r, row in enumerate(val):
                for c, cell in enumerate(row):
                    t.cell(r, c).text = str(cell)
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def make_xlsx(sheets: dict[str, list[list]]) -> bytes:
    wb = openpyxl.Workbook()
    wb.remove(wb.active)
    for name, rows in sheets.items():
        ws = wb.create_sheet(name)
        for r in rows:
            ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


RULE_SHEETS = {
    "START HERE": [["Rulebook for tests"], ["Read the rules before use."]],
    "Decision Rules": [
        ["DETERMINISTIC DECISION RULES"],
        ["spec says -> action"],
        [],
        ["Rule ID", "Category", "Trigger / Spec Says", "Agent Action", "Rule Status", "Authority"],
        ["DR-001", "Doors", "Door wider than 48 in", "Send to review", "Active", "Spec"],
        ["DR-002", "Doors", "Hand not given", "Ask for hand", "Active", "Spec"],
        ["DR-002", "Doors", "duplicate id row", "x", "Active", "Spec"],
        [None, "Doors", "row without id", "y", "Active", "Spec"],
    ],
    "Review Triggers": [
        ["Trigger ID", "Condition", "Severity", "Agent Response"],
        ["RT-1", "Price missing", "Critical", "Stop"],
        ["RT-2", "Freight above 450", "Medium", "Review"],
        ["RT-3", "Nice to know", "Low", "Note"],
    ],
    "Required Inputs": [
        ["Family", "Field", "Mandatory"],
        ["Clutch", "Width", "Yes"],
        ["Clutch", "Hand", "Yes"],
    ],
}

PRICE_ROWS = [
    ["Product Code", "Description", "Price CAD", "Old Code"],
    ["WT-100", "Operator", "$1,234.50", "OLD-100, OLD-100B"],
    ["WT-200", "Clutch", "CAD 99", None],
    ["WT-300", "Bracket", "(5.00)", "WT-100"],
    ["WT-100", "Operator again", "1 500,00", None],
    [None, "no key", "3", None],
    ["WT-400", "Bad price", "n/a", None],
]
