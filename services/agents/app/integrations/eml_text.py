"""Plain text of an email file (.eml) for OCR, summary, classification and insight.

Uses the Agent Builder's email reader (``read_eml``): the header (subject, from, to, cc, date), the body, and the text of
attachments it can read (PDF, Word, text, forwarded emails). Scanned attachments without a text layer are named but not
OCR'd here.
"""
from __future__ import annotations

from typing import Any, Optional

EML_CONTENT_TYPES = ("message/rfc822",)


def looks_like_eml(filename: Optional[str], content_type: Optional[str], filepath: Optional[str]) -> bool:
    ctype = (content_type or "").split(";")[0].strip().lower()
    if ctype in EML_CONTENT_TYPES:
        return True
    for name in (filename, filepath):
        if (name or "").split("?")[0].strip().lower().endswith(".eml"):
            return True
    return False


def _doc_text(doc: dict[str, Any]) -> str:
    text = (doc.get("text") or "").strip()
    if text:
        return text
    pages = doc.get("pages") or []
    return "\n\n".join((p.get("text") or "").strip() for p in pages if isinstance(p, dict) and (p.get("text") or "").strip())


def eml_text(data: bytes, name: str) -> str:
    """The email as one text: the message first, then each attachment under its own heading."""
    from app.agent_builder.docprep.textlayer import read_eml

    read = read_eml(data, name or "email.eml")
    parts: list[str] = []
    for doc_id, doc in (read.get("documents") or {}).items():
        text = _doc_text(doc)
        if doc_id == "email":
            if text:
                parts.append(text)
            continue
        label = doc.get("name") or doc_id
        if text:
            parts.append(f"--- Attachment: {label} ---\n{text}")
        else:
            parts.append(f"--- Attachment: {label} (no readable text) ---")
    has_text = any(not p.endswith("(no readable text) ---") for p in parts)
    return "\n\n".join(parts).strip() if has_text else ""
