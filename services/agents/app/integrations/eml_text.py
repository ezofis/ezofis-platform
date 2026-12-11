"""Plain text of an email file (.eml) for OCR, summary, classification and insight.

Uses the Agent Builder's email reader (``read_eml``): the header (subject, from, to, cc, date), the body, and the text of
attachments it can read (PDF, Word, text, forwarded emails). Scanned attachments without a text layer are named but not
OCR'd here.
"""
from __future__ import annotations

import re
from typing import Any, Optional

EML_CONTENT_TYPES = ("message/rfc822",)

# Header names that only an email starts with; two of them make a file an email whatever its name says.
_MAIL_HEADERS = frozenset(
    {"from", "to", "cc", "subject", "date", "received", "return-path", "message-id", "mime-version", "reply-to", "delivered-to"}
)
# RFC 5322 field name: any printable ASCII but space and colon (Outlook adds e.g. "msip_labels:").
_HEADER_LINE = re.compile(r"^([!-9;-~]+):")


def looks_like_eml(filename: Optional[str], content_type: Optional[str], filepath: Optional[str]) -> bool:
    ctype = (content_type or "").split(";")[0].strip().lower()
    if ctype in EML_CONTENT_TYPES:
        return True
    for name in (filename, filepath):
        if (name or "").split("?")[0].strip().lower().endswith(".eml"):
            return True
    return False


def bytes_look_like_eml(data: Optional[bytes]) -> bool:
    """True when the content is an email under another name (an .eml saved as .pdf, say): it opens with mail headers."""
    if not data or data.startswith(b"%PDF"):
        return False
    head = data[:8192].decode("latin-1")
    found: set[str] = set()
    for line in head.splitlines():
        if not line.strip():
            break  # end of the header block
        if line[0] in " \t":
            continue  # folded header value
        match = _HEADER_LINE.match(line)
        if not match:
            return False
        name = match.group(1).lower()
        if name in _MAIL_HEADERS:
            found.add(name)
    return len(found) >= 2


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
