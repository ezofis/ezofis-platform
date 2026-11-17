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


def add_radio_group(doc, page, name: str, options: list, selected: str) -> None:
    """A real radio group (one parent field, one kid widget per option). PyMuPDF's own widget API cannot create one reliably.
    ``options``: ``[((x0, y0, x1, y1), state_name)]`` with y from the top of the page."""
    import re

    import pymupdf

    parent = doc.get_new_xref()
    doc.update_object(parent, "<<>>")
    kids = []
    for rect, state in options:
        r = pymupdf.Rect(*rect)
        on, off, kid = doc.get_new_xref(), doc.get_new_xref(), doc.get_new_xref()
        for x, body in ((on, b"0 g 3 3 6 6 re f"), (off, b"")):
            doc.update_object(x, "<< /Type/XObject /Subtype/Form /BBox [0 0 12 12] >>")
            doc.update_stream(x, body)
        doc.update_object(kid, f"<< /Type/Annot /Subtype/Widget /Rect [{r.x0} {page.rect.height - r.y1} {r.x1} {page.rect.height - r.y0}] /F 4 "
                               f"/Parent {parent} 0 R /AS /{state if state == selected else 'Off'} /AP << /N << /{state} {on} 0 R /Off {off} 0 R >> >> >>")
        kids.append(kid)
    doc.update_object(parent, f"<< /FT/Btn /Ff 49152 /T ({name}) /V /{selected} /Kids [{' '.join(f'{k} 0 R' for k in kids)}] >>")
    t, val = doc.xref_get_key(page.xref, "Annots")
    doc.xref_set_key(page.xref, "Annots", "[" + " ".join((re.findall(r"\d+ 0 R", val) if t != "null" else []) + [f"{k} 0 R" for k in kids]) + "]")
    cat = doc.pdf_catalog()
    t, fv = doc.xref_get_key(cat, "AcroForm/Fields")
    doc.xref_set_key(cat, "AcroForm/Fields", "[" + " ".join((re.findall(r"\d+ 0 R", fv) if t != "null" else []) + [f"{parent} 0 R"]) + "]")


def survey_form_pdf() -> bytes:
    """A synthetic multi-configuration survey form (AcroForm): an order header (text boxes, one empty), a grid with three numbered
    configuration columns (text, choice), a check box group and a radio group, and a read-only caption box. Cryptic field names on
    purpose (the printed captions are the only meaning), no real customer data."""
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    T = pymupdf.PDF_WIDGET_TYPE_TEXT

    def text(rect, name, value="", kind=T, flags=0, choices=None):
        w = pymupdf.Widget()
        w.field_name, w.field_type, w.rect = name, kind, pymupdf.Rect(*rect)
        w.field_value = value
        if choices:
            w.choice_values = choices
        if flags:
            w.field_flags = flags
        page.add_widget(w)

    page.insert_text((40, 40), "EXAMPLE ORDER / SURVEY FORM", fontsize=14)
    page.insert_text((40, 70), "1 Contact", fontsize=10)
    text((200, 58, 300, 74), "Form[0].TextField1[0]", "Pat Example")
    text((305, 58, 420, 74), "Form[0].TextField1[1]", "pat@example.com")
    page.insert_text((40, 100), "2 Company", fontsize=10)
    text((200, 88, 420, 104), "Form[0].TextField1[2]", "")
    for i, x in enumerate((200, 280, 360), start=1):
        page.insert_text((x + 4, 130), f"Config #{i}", fontsize=10)
    rows = [("5a Operator quantity", "TextField1[10]", ["1", "", "2"]), ("7 Clear opening, in", "TextField1[20]", ["42", "", "36"]),
            ("8 Clutch interface", "ListBox1[3]", ["GAL/ECI", "", "MAC"])]
    for r, (caption, base, vals) in enumerate(rows):
        y = 140 + r * 24
        page.insert_text((40, y + 12), caption, fontsize=10)
        for c, x in enumerate((200, 280, 360)):
            if base.startswith("ListBox"):
                text((x, y, x + 70, y + 18), f"Form[0].{base}[{c}]", vals[c] or "   ", kind=pymupdf.PDF_WIDGET_TYPE_COMBOBOX, choices=["GAL/ECI", "MAC", "OTIS", "   "])
            else:
                text((x, y, x + 70, y + 18), f"Form[0].{base}[{c}]", vals[c])
    page.insert_text((40, 240), "9 Operator mounting", fontsize=10)
    for i, (x, cap, on) in enumerate(((200, "Standard brackets", False), (320, "Custom", True))):
        w = pymupdf.Widget()
        w.field_name, w.field_type, w.rect = f"Form[0].CheckBox1[{i}]", pymupdf.PDF_WIDGET_TYPE_CHECKBOX, pymupdf.Rect(x, 228, x + 12, 240)
        w.field_value = on
        page.add_widget(w)
        page.insert_text((x + 16, 238), cap, fontsize=10)
    page.insert_text((40, 270), "10 Door hand", fontsize=10)
    opts = ((200, "Left"), (260, "Right"), (320, "Center"))
    add_radio_group(doc, page, "Form[0].Hand", [((x, 258, x + 12, 270), cap) for x, cap in opts], "Left")
    for x, cap in opts:
        page.insert_text((x + 16, 268), cap, fontsize=10)
    text((40, 290, 190, 304), "Form[0].Caption1", "11 Door protection", flags=1)  # a read-only box that is really a printed caption
    text((200, 290, 330, 304), "Form[0].TextField1[90]", "Vision 3D")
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
