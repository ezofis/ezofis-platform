"""DEV-ONLY input adapter -- NOT PRODUCTION CODE.

The Document Preparation agent does not exist yet, so the evaluation runner needs *something* that turns a case's input
files into the prepared-document JSON the runner's ``read_document`` tool expects. This module is that stand-in, and only
that:

* ``.eml`` -> the message (headers + text/HTML body) and every attachment, each prepared on its own;
* ``.pdf`` -> its **text layer** (PyMuPDF, falling back to pdfplumber), page by page;
* ``.docx`` -> paragraphs and tables (python-docx), with heading sections;
* ``.txt`` / ``.md`` / ``.csv`` / ``.json`` / ``.html`` -> text.

There is **no OCR** here (design 17.7: OCR belongs to the platform OCR agent). A scanned PDF, an image, or any format not
listed is NOT guessed at: it appears in the result as an *unreadable* document with a ``reason`` (``needs_ocr``,
``unsupported_type``, ...) so the agent flags it, exactly as the runner's input notes expect. No chunking, section detection
beyond DOCX headings, table recognition, language handling or caching: do not extend this into a preparation pipeline. Replace it
with the real Document Preparation output when that exists (the result shape is the contract).

Result of :func:`prepare_inputs`::

    {"email": {"subject", "from", "to", "date", "attachments": [{"name", "doc_id", "readable", "reason"}]},   # .eml only
     "documents": {doc_id: {"name", "source", "pages": [{"page", "text"}] | "text", "sections": [...], "unreadable": bool, "reason"}},
     "prepared_by": "dev_inputs (DEV ONLY, no OCR)"}
"""
from __future__ import annotations

import email
import email.policy
import html
import io
import os
import re
from html.parser import HTMLParser
from typing import Any, Optional

PREPARED_BY = "dev_inputs (DEV ONLY, no OCR)"
TEXT_SUFFIXES = {".txt", ".md", ".csv", ".json", ".log", ".xml"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".tif", ".tiff", ".bmp", ".webp", ".heic"}
MAX_EML_DEPTH = 2


class _Strip(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self._skip += 1
        elif tag in ("br", "p", "div", "tr", "li", "h1", "h2", "h3", "h4"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self._skip = max(0, self._skip - 1)
        elif tag in ("p", "div", "tr", "li", "table"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self._skip:
            self.parts.append(data)


def html_to_text(markup: str) -> str:
    p = _Strip()
    try:
        p.feed(markup)
        p.close()
        text = "".join(p.parts)
    except Exception:  # noqa: BLE001 - malformed HTML: fall back to a crude strip
        text = re.sub(r"<[^>]+>", " ", markup)
    text = html.unescape(text)
    return re.sub(r"\n\s*\n\s*\n+", "\n\n", re.sub(r"[ \t\r\f\v]+", " ", text)).strip()


def _unreadable(name: str, source: str, reason: str, detail: str = "") -> dict[str, Any]:
    return {"name": name, "source": source, "unreadable": True, "reason": reason, "detail": detail[:200], "text": ""}


def _text_doc(name: str, source: str, text: str) -> dict[str, Any]:
    return {"name": name, "source": source, "unreadable": False, "text": text}


# ------------------------------------------------------------------------ pdf
def prepare_pdf(data: bytes, name: str, source: str) -> dict[str, Any]:
    pages: list[str] = []
    err = ""
    try:
        try:
            import pymupdf as fitz  # PyMuPDF >= 1.24.3
        except ImportError:  # pragma: no cover
            import fitz

        with fitz.open(stream=data, filetype="pdf") as doc:
            pages = [p.get_text("text") for p in doc]
    except Exception as exc:  # noqa: BLE001
        err = f"{type(exc).__name__}: {exc}"
        try:
            import pdfplumber

            with pdfplumber.open(io.BytesIO(data)) as pdf:
                pages = [(p.extract_text() or "") for p in pdf.pages]
            err = ""
        except Exception as exc2:  # noqa: BLE001
            err = f"{err}; {type(exc2).__name__}: {exc2}"
    if err and not pages:
        return _unreadable(name, source, "unreadable_pdf", err)
    if not any(p.strip() for p in pages):
        return _unreadable(name, source, "needs_ocr", f"{len(pages)} page(s) without a text layer")
    return {"name": name, "source": source, "unreadable": False, "page_count": len(pages),
            "pages": [{"page": i, "text": t.strip()} for i, t in enumerate(pages, start=1)]}


# ----------------------------------------------------------------------- docx
def prepare_docx(data: bytes, name: str, source: str) -> dict[str, Any]:
    try:
        import docx
    except ImportError:  # pragma: no cover
        return _unreadable(name, source, "unsupported_type", "python-docx is not installed")
    try:
        d = docx.Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        return _unreadable(name, source, "unreadable_docx", f"{type(exc).__name__}: {exc}")
    sections: list[dict[str, str]] = []
    cur: Optional[dict[str, Any]] = None
    lines: list[str] = []
    for para in d.paragraphs:
        text = para.text.strip()
        if not text:
            continue
        if (para.style.name or "").lower().startswith("heading"):
            cur = {"title": text, "lines": []}
            sections.append(cur)
        elif cur is not None:
            cur["lines"].append(text)
        lines.append(text)
    for t_i, table in enumerate(d.tables, start=1):
        rows = [" | ".join(c.text.strip() for c in row.cells) for row in table.rows]
        block = f"[table {t_i}]\n" + "\n".join(rows)
        lines.append(block)
        if cur is not None:
            cur["lines"].append(block)
    text = "\n".join(lines).strip()
    if not text:
        return _unreadable(name, source, "empty_document")
    doc = _text_doc(name, source, text)
    if sections:
        doc["sections"] = [{"title": s["title"], "text": "\n".join(s["lines"])} for s in sections]
    return doc


# ---------------------------------------------------------------------- files
def prepare_bytes(data: bytes, name: str, source: str, content_type: str = "") -> dict[str, Any]:
    suffix = os.path.splitext(name)[1].lower()
    ctype = (content_type or "").lower()
    if suffix == ".pdf" or ctype == "application/pdf":
        return prepare_pdf(data, name, source)
    if suffix == ".docx" or ctype.endswith("wordprocessingml.document"):
        return prepare_docx(data, name, source)
    if suffix in IMAGE_SUFFIXES or ctype.startswith("image/"):
        return _unreadable(name, source, "needs_ocr", "image file; the platform OCR agent is required")
    if suffix in (".html", ".htm") or ctype == "text/html":
        text = html_to_text(data.decode("utf-8", errors="replace"))
        return _text_doc(name, source, text) if text else _unreadable(name, source, "empty_document")
    if suffix in TEXT_SUFFIXES or ctype.startswith("text/"):
        text = data.decode("utf-8", errors="replace").strip()
        return _text_doc(name, source, text) if text else _unreadable(name, source, "empty_document")
    return _unreadable(name, source, "unsupported_type", f"{suffix or ctype or 'unknown type'}")


def _body_text(msg: email.message.EmailMessage) -> str:
    part = msg.get_body(preferencelist=("plain",))
    if part is not None:
        try:
            text = part.get_content()
            if text and text.strip():
                return text.strip()
        except Exception:  # noqa: BLE001
            pass
    part = msg.get_body(preferencelist=("html",))
    if part is not None:
        try:
            return html_to_text(part.get_content())
        except Exception:  # noqa: BLE001
            return ""
    return ""


def prepare_eml(data: bytes, name: str, *, _depth: int = 0) -> dict[str, Any]:
    msg = email.message_from_bytes(data, policy=email.policy.default)
    docs: dict[str, dict[str, Any]] = {}
    head = {"subject": str(msg.get("subject") or ""), "from": str(msg.get("from") or ""), "to": str(msg.get("to") or ""),
            "cc": str(msg.get("cc") or ""), "date": str(msg.get("date") or "")}
    body = _body_text(msg)
    prefix = "email" if _depth == 0 else f"email{_depth}"
    header_text = "\n".join(f"{k.capitalize()}: {v}" for k, v in head.items() if v)
    docs[prefix] = _text_doc(f"{name} (message)", name, f"{header_text}\n\n{body}".strip()) if (header_text or body) else _unreadable(f"{name} (message)", name, "empty_document")
    attachments: list[dict[str, Any]] = []
    for i, part in enumerate(msg.iter_attachments(), start=1):
        fname = part.get_filename() or f"attachment-{i}"
        doc_id = f"{prefix}-att{i}"
        ctype = part.get_content_type()
        if ctype == "message/rfc822" and _depth < MAX_EML_DEPTH:
            inner = part.get_payload(0)
            sub = prepare_eml(inner.as_bytes(policy=email.policy.default), fname, _depth=_depth + 1)
            for k, d in sub["documents"].items():
                docs[f"{doc_id}-{k}"] = d
            attachments.append({"name": fname, "doc_id": doc_id, "readable": True, "reason": "forwarded message"})
            continue
        try:
            payload = part.get_content() if part.get_content_maintype() == "text" else part.get_payload(decode=True)
            blob = payload.encode("utf-8") if isinstance(payload, str) else (payload or b"")
        except Exception as exc:  # noqa: BLE001
            docs[doc_id] = _unreadable(fname, name, "unreadable_attachment", f"{type(exc).__name__}: {exc}")
            attachments.append({"name": fname, "doc_id": doc_id, "readable": False, "reason": "unreadable_attachment"})
            continue
        doc = prepare_bytes(blob, fname, name, ctype)
        docs[doc_id] = doc
        attachments.append({"name": fname, "doc_id": doc_id, "readable": not doc["unreadable"], "reason": doc.get("reason")})
    return {"email": {**head, "attachments": attachments}, "documents": docs}


def prepare_file(path: str) -> dict[str, Any]:
    """Prepare one file; never raises (a missing or broken file becomes an unreadable document)."""
    name = os.path.basename(path)
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError as exc:
        return {"documents": {"file": _unreadable(name, name, "file_not_found", str(exc))}}
    if name.lower().endswith(".eml"):
        try:
            return prepare_eml(data, name)
        except Exception as exc:  # noqa: BLE001
            return {"documents": {"email": _unreadable(name, name, "unreadable_eml", f"{type(exc).__name__}: {exc}")}}
    return {"documents": {"file": prepare_bytes(data, name, name)}}


def prepare_inputs(case_inputs: dict[str, Any]) -> dict[str, Any]:
    """Case ``inputs`` (``files`` and/or ``text`` plus any other keys, kept as they are) -> runner inputs.

    One file keeps its ids (``email``, ``email-att1`` ..., or ``file``); several files get a ``f<N>-`` prefix."""
    files = [f for f in (case_inputs.get("files") or []) if f]
    out: dict[str, Any] = {k: v for k, v in case_inputs.items() if k not in ("files", "text")}
    docs: dict[str, Any] = {}
    emails: list[dict[str, Any]] = []
    for n, path in enumerate(files, start=1):
        res = prepare_file(str(path))
        pre = "" if len(files) == 1 else f"f{n}-"
        for k, d in res["documents"].items():
            docs[pre + k] = d
        if "email" in res and isinstance(res["email"], dict):
            e = dict(res["email"])
            e["attachments"] = [{**a, "doc_id": pre + a["doc_id"]} for a in e.get("attachments", [])]
            emails.append(e)
    if case_inputs.get("text"):
        docs["text"] = _text_doc("text input", "inline", str(case_inputs["text"]))
    if emails:
        out["email"] = emails[0] if len(emails) == 1 else emails
    out["documents"] = docs
    out["prepared_by"] = PREPARED_BY
    return out


def unreadable_summary(prepared: dict[str, Any]) -> list[dict[str, str]]:
    return [{"doc_id": k, "name": d.get("name", k), "reason": d.get("reason", "unreadable")}
            for k, d in (prepared.get("documents") or {}).items() if d.get("unreadable")]
