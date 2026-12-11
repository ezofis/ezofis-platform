"""An .eml file gives text for summary/OCR: header, body and readable attachments (no LLM, no network)."""
from email.message import EmailMessage

import pytest

from app.integrations.eml_text import bytes_look_like_eml, eml_text, looks_like_eml
from app.integrations.ocr_engine import OcrEngineClient, OcrEngineError


def _eml(body: str = "Please find invoice INV-1001 for 408.60 EUR, due 31-12-2026.", attach: bool = True) -> bytes:
    msg = EmailMessage()
    msg["Subject"] = "Invoice INV-1001"
    msg["From"] = "billing@example.com"
    msg["To"] = "ap@example.com"
    msg.set_content(body)
    if attach:
        msg.add_attachment(b"PO number: PO-77\nTotal: 408.60", maintype="text", subtype="plain", filename="details.txt")
    return msg.as_bytes()


def test_looks_like_eml():
    assert looks_like_eml("mail.EML", None, None)
    assert looks_like_eml(None, "message/rfc822", None)
    assert looks_like_eml(None, None, "tenant/Repo/mail.eml?sig=1")
    assert not looks_like_eml("invoice.pdf", "application/pdf", None)


def test_eml_text_has_header_body_and_attachment():
    text = eml_text(_eml(), "mail.eml")
    assert "Subject: Invoice INV-1001" in text
    assert "From: billing@example.com" in text
    assert "INV-1001 for 408.60 EUR" in text
    assert "--- Attachment: details.txt ---" in text
    assert "PO-77" in text


def test_eml_text_empty_email_is_empty():
    msg = EmailMessage()
    msg.set_content("")
    assert eml_text(msg.as_bytes(), "empty.eml") == ""


@pytest.mark.asyncio
async def test_run_ocr_reads_eml_without_ocr_service():
    out = await OcrEngineClient().run_ocr(file_bytes=_eml(attach=False), filename="mail.eml", content_type="message/rfc822")
    assert out["pages"] == "eml"
    assert "Invoice INV-1001" in out["text"]
    assert "408.60 EUR" in out["text"]


@pytest.mark.asyncio
async def test_run_ocr_eml_without_text_fails_clearly():
    with pytest.raises(OcrEngineError):
        await OcrEngineClient().run_ocr(file_bytes=b"", filename="mail.eml", content_type="message/rfc822")


def test_bytes_look_like_eml_by_content():
    assert bytes_look_like_eml(_eml())
    assert bytes_look_like_eml(b"From: a@example.com\r\nmsip_labels: x\r\nTo: b@example.com\r\n\r\nBody")
    assert bytes_look_like_eml(b"Received: from mx.example.com\r\n\tby relay\r\nFrom: a@example.com\r\nSubject: Hi\r\n\r\nBody")
    assert not bytes_look_like_eml(b"%PDF-1.7\nFrom: a@example.com\nTo: b@example.com\n")
    assert not bytes_look_like_eml(b"\x89PNG\r\n\x1a\n....")
    assert not bytes_look_like_eml(b"Invoice\nFrom: a@example.com\nTo: b@example.com\n")
    assert not bytes_look_like_eml(b"Subject: only one header\n\nbody")
    assert not bytes_look_like_eml(b"")


@pytest.mark.asyncio
async def test_run_ocr_reads_email_saved_as_pdf():
    out = await OcrEngineClient().run_ocr(file_bytes=_eml(attach=False), filename="Sample Mail.pdf", content_type="application/pdf")
    assert out["pages"] == "eml"
    assert "Invoice INV-1001" in out["text"]
