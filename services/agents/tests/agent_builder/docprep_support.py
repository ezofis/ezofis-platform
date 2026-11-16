"""Synthetic documents for the Document Preparation tests (built in memory; no customer data, example.com addresses only)."""
from __future__ import annotations

import io
from email.message import EmailMessage
from typing import Optional

SPEC_PAGES = [
    "SECTION 14100 - ELEVATOR MODERNIZATION\nPART 1 - GENERAL\n1.1 Scope of work\nModernize the passenger elevators at 10 Example Street.",
    "PART 2 - PRODUCTS\n2.1 Door operators\nProvide new closed loop door operators for cars 1 to 3. Bid due September 30, 2026.",
]


def text_pdf(pages: Optional[list[str]] = None) -> bytes:
    import pymupdf

    doc = pymupdf.open()
    for text in pages or SPEC_PAGES:
        page = doc.new_page()
        page.insert_text((72, 72), text, fontsize=11)
    data = doc.tobytes()
    doc.close()
    return data


def scanned_pdf(n_pages: int = 2) -> bytes:
    """A PDF whose pages are pictures only (no text layer)."""
    import pymupdf

    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 60, 60))
    pix.clear_with(210)
    doc = pymupdf.open()
    for _ in range(n_pages):
        page = doc.new_page()
        page.insert_image(pymupdf.Rect(72, 72, 300, 300), pixmap=pix)
    data = doc.tobytes()
    doc.close()
    return data


def mixed_pdf() -> bytes:
    """Page 1 has text, page 2 is a picture."""
    import pymupdf

    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 60, 60))
    pix.clear_with(180)
    doc = pymupdf.open()
    p1 = doc.new_page()
    p1.insert_text((72, 72), "PART 1 - GENERAL\n1.1 Scope\nProvide new governors for the passenger elevators.", fontsize=11)
    p2 = doc.new_page()
    p2.insert_image(pymupdf.Rect(72, 72, 300, 300), pixmap=pix)
    data = doc.tobytes()
    doc.close()
    return data


def form_pdf() -> bytes:
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 60), "Door survey form: please complete all fields below.", fontsize=11)
    w = pymupdf.Widget()
    w.field_name = "operator_qty"
    w.field_type = pymupdf.PDF_WIDGET_TYPE_TEXT
    w.field_value = "4"
    w.rect = pymupdf.Rect(72, 100, 200, 120)
    page.add_widget(w)
    data = doc.tobytes()
    doc.close()
    return data


def docx_bytes() -> bytes:
    import docx

    d = docx.Document()
    d.add_heading("Scope of work", level=1)
    d.add_paragraph("Replace the roller guides on cars 1 and 2.")
    d.add_heading("Schedule", level=2)
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Car", "Item"
    t.cell(1, 0).text, t.cell(1, 1).text = "1", "Roller guide"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


PNG_1X1 = bytes.fromhex("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5f645400000000049454e44ae426082")


def eml(attachments: list[tuple[str, bytes, str]], *, subject: str = "RFQ - 10 Example Street Modernization", body: str = "Hello,\nPlease quote the attached specification.\nBid due September 30, 2026.\nRegards, Pat Example, Example Elevator Co, pat@example.com") -> bytes:
    m = EmailMessage()
    m["Subject"], m["From"], m["To"], m["Date"] = subject, "Pat Example <pat@example.com>", "sales@example.com", "Mon, 14 Sep 2026 10:00:00 +0000"
    m.set_content(body)
    for name, data, ctype in attachments:
        main, sub = ctype.split("/", 1)
        m.add_attachment(data, maintype=main, subtype=sub, filename=name)
    return m.as_bytes()


def files_input(*items: tuple[str, bytes]) -> list[dict]:
    import base64

    return [{"name": n, "content_b64": base64.b64encode(b).decode()} for n, b in items]
