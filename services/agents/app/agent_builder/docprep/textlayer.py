"""Text-layer reading for Agent Builder runs (WP7), with OCR for images and scanned pages when the run has an OCR reader.

Turns files (``.eml``, ``.pdf``, ``.docx``, text/HTML, images...) into *prepared documents*: page text, heading index, PDF
form-field values and an explicit status per document. When the run has an OCR reader (``ocr.current_ocr``, bound by the run
API unless the node set ``inputs.ocr = "off"``), images and PDF pages without a usable text layer are read through the platform
OCR service: the document is then ``ok`` with ``ocr_pages`` (the pages read by OCR) and ``text_source`` (``ocr`` or ``mixed``).
Without a reader, or when OCR finds no text, such a file is reported ``needs_ocr``. Nothing is guessed: an unreadable file is
listed with a reason.

Prepared document::

    {"doc_id", "name", "source", "kind", "status": "ok" | "needs_ocr" | "unreadable", "reason", "detail",
     "page_count", "text_chars", "pages": [{"page", "text"}] | None, "text": str | None,
     "sections": [{"title", "text"}], "headings": [{"page", "level", "text"}], "form_fields": [{"page", "name", "label", "group", "section", "type", "value", "state"}]}   (see formfields.py)

``prepare_files`` takes ``[{"name", "path" | "content_b64"}]`` and returns ``{"email", "documents"}`` in the shape the runner's
``read_document`` tool and prompt expect (``unreadable`` is set for every document that is not ``ok``). Results are cached by
content hash (``PrepCache``), so a second call for the same bytes parses nothing.
"""
from __future__ import annotations

import base64
import contextvars
import email
import email.message
import email.policy
import hashlib
import html
import io
import logging
import os
import re
import threading
import time
from collections import OrderedDict
from contextlib import contextmanager
from html.parser import HTMLParser
from typing import Any, Iterator, Optional

from app.agent_builder.docprep import formfields, tables
from app.agent_builder.docprep.ocr import OcrFailed, OcrReader, current_ocr
from app.agent_builder.docprep.shared_cache import PREP_VERSION, current_shared_cache

TEXT_SUFFIXES = {".txt", ".md", ".csv", ".json", ".log", ".xml"}
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".tif", ".tiff", ".bmp", ".webp", ".heic", ".heif"}
MAX_EML_DEPTH = 2
MIN_USABLE_PAGE_CHARS = 20  # a page with fewer characters than this has no usable text layer
MAX_FILE_BYTES = 50 * 1024 * 1024  # fallback when settings are unavailable


def max_file_bytes() -> int:
    """Largest file the reader parses: ``AGENT_BUILDER_MAX_FILE_BYTES`` (default 100 MB), the same cap as for blob reads."""
    try:
        from app.config import get_settings

        return int(getattr(get_settings(), "agent_builder_max_file_bytes", MAX_FILE_BYTES))
    except Exception:  # noqa: BLE001
        return MAX_FILE_BYTES
MAX_PAGES = 400
PREPARED_BY = "docprep.textlayer (text layer only, no OCR)"
PREPARED_BY_OCR = "docprep.textlayer (text layer, OCR for images and scanned pages)"


# ------------------------------------------------------------------ cache
logger = logging.getLogger("orchestrator.agent_builder")

# Time spent per step while one file is read: {"text_ms", "fields_ms", "tables_ms", "ocr_ms"} and how often each ran ("*_calls"). Set by
# _cached_read around one read and logged with it (agent_document_prepared); None when nobody is timing.
_timings: contextvars.ContextVar[Optional[dict[str, float]]] = contextvars.ContextVar("docprep_timings", default=None)


@contextmanager
def _step(name: str) -> Iterator[None]:
    """Adds the time of the block to ``<name>_ms`` of the current file's timings (nothing when no file is being timed)."""
    t = _timings.get()
    if t is None:
        yield
        return
    start = time.perf_counter()
    try:
        yield
    finally:
        t[f"{name}_ms"] = t.get(f"{name}_ms", 0.0) + (time.perf_counter() - start) * 1000
        t[f"{name}_calls"] = t.get(f"{name}_calls", 0) + 1


class PrepCache:
    """Small LRU keyed by content hash. ``parses`` counts real parses (tests and the cost report use it)."""

    def __init__(self, size: int = 256):
        self._size = size
        self._data: "OrderedDict[str, Any]" = OrderedDict()
        self._lock = threading.Lock()
        self.parses = 0
        self.hits = 0

    def get(self, key: str) -> Optional[Any]:
        with self._lock:
            if key in self._data:
                self._data.move_to_end(key)
                self.hits += 1
                return self._data[key]
        return None

    def put(self, key: str, value: Any) -> None:
        with self._lock:
            self._data[key] = value
            self._data.move_to_end(key)
            while len(self._data) > self._size:
                self._data.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()
            self.parses = self.hits = 0


DEFAULT_CACHE = PrepCache()


def content_hash(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


# ------------------------------------------------------------------- helpers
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
    except Exception:  # noqa: BLE001 - malformed HTML: crude strip
        text = re.sub(r"<[^>]+>", " ", markup)
    text = html.unescape(text)
    return re.sub(r"\n\s*\n\s*\n+", "\n\n", re.sub(r"[ \t\r\f\v]+", " ", text)).strip()


_NUMBERED = re.compile(r"^\s*((?:\d+\.)+\d*|\d+)\s+(\S.{2,100})$")
_PART = re.compile(r"^\s*(PART\s+\d+\b.{0,80}|SECTION\s+[\dA-Z][\w .-]{0,10}\b.{0,80})$")


def detect_headings(page_texts: list[tuple[int, str]]) -> list[dict[str, Any]]:
    """Heuristic heading index from page text (no layout): ``PART 1 - GENERAL``, ``SECTION 14100``, numbered titles (``1.2 Scope``),
    short ALL-CAPS lines. Level 1 for PART/SECTION and ALL-CAPS, depth of the number otherwise. Meant as an index to read
    around, not as a faithful outline."""
    out: list[dict[str, Any]] = []
    for page, text in page_texts:
        for raw in text.splitlines():
            line = raw.strip()
            if not line or len(line) > 110:
                continue
            m = _PART.match(line)
            if m:
                out.append({"page": page, "level": 1, "text": line})
                continue
            m = _NUMBERED.match(line)
            if m and not line.rstrip().endswith((".", ",", ";")) and not re.fullmatch(r"[\d.\s]+", line):
                depth = m.group(1).rstrip(".").count(".") + 1
                if len(line.split()) <= 12 and line[len(m.group(1)):].strip()[:1].isupper():
                    out.append({"page": page, "level": min(depth, 4), "text": line})
                    continue
            letters = [c for c in line if c.isalpha()]
            if 4 <= len(letters) and len(line.split()) <= 10 and all(c.isupper() for c in letters) and not line.endswith((",", ";")):
                out.append({"page": page, "level": 1, "text": line})
    seen: set[tuple[int, str]] = set()
    uniq = []
    for h in out:
        k = (h["page"], h["text"])
        if k not in seen:
            seen.add(k)
            uniq.append(h)
    return uniq


def _fail(name: str, source: str, kind: str, status: str, reason: str, detail: str = "") -> dict[str, Any]:
    return {"name": name, "source": source, "kind": kind, "status": status, "reason": reason, "detail": detail[:200],
            "page_count": None, "text_chars": 0, "text": "", "unreadable": True}


def _ok(name: str, source: str, kind: str, **extra: Any) -> dict[str, Any]:
    d = {"name": name, "source": source, "kind": kind, "status": "ok", "reason": None, "detail": "", "unreadable": False, **extra}
    if d.get("pages"):
        d["text_chars"] = sum(len(p["text"]) for p in d["pages"])
        d["page_count"] = len(d["pages"])
    else:
        d["text_chars"] = len(d.get("text") or "")
        d.setdefault("page_count", None)
    return d


# ---------------------------------------------------------------------- pdf
def _open_pdf(data: bytes):
    try:
        import pymupdf as fitz  # PyMuPDF >= 1.24.3
    except ImportError:  # pragma: no cover
        import fitz  # type: ignore
    return fitz.open(stream=data, filetype="pdf")


def _page_has_images(page: Any) -> bool:
    try:
        return bool(page.get_images())
    except Exception:  # noqa: BLE001 - a page we cannot inspect is treated as text-only
        return False


def _single_page_pdf(doc: Any, index: int) -> bytes:
    single = type(doc)()
    try:
        single.insert_pdf(doc, from_page=index, to_page=index)
        return single.tobytes()
    finally:
        single.close()


def _ocr_pdf_pages(pages: list[str], scans: dict[int, bytes], ocr: OcrReader, name: str) -> tuple[list[int], int]:
    """Replaces the text of scanned pages (1-based page -> single-page PDF) by their OCR text. Returns (OCR'd pages, failures)."""
    stem = os.path.splitext(name)[0] or "document"
    results = ocr.read_many([(p, b, f"{stem}-page-{p}.pdf", "application/pdf") for p, b in scans.items()])
    done, failed = [], 0
    for p in sorted(results):
        text = results[p]
        if isinstance(text, OcrFailed):
            failed += 1
        elif len(text.strip()) >= MIN_USABLE_PAGE_CHARS:
            pages[p - 1] = text.strip()
            done.append(p)
    return done, failed


def read_pdf(data: bytes, name: str, source: str, ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    pages: list[str] = []
    fields: list[dict[str, Any]] = []
    scans: dict[int, bytes] = {}  # page -> single-page PDF, for the pages OCR reads
    page_tables: dict[int, str] = {}  # page -> its tables with their columns (tables.py)
    skipped_by_cap = 0
    err = ""
    try:
        with _open_pdf(data) as doc:
            if doc.needs_pass:
                return _fail(name, source, "pdf", "unreadable", "encrypted_pdf", "the PDF is password protected")
            for i, page in enumerate(doc, start=1):
                if i > MAX_PAGES:
                    break
                with _step("text"):
                    text = page.get_text("text")
                try:
                    with _step("fields"):
                        page_fields = formfields.page_fields(page, i)
                except Exception:  # noqa: BLE001 - form fields are optional
                    page_fields = []
                if page_fields:  # the answers live in the widgets, not in the printed text: put them next to it
                    fields.extend(page_fields)
                    text = text.rstrip() + "\n\n" + formfields.render_page_block(page_fields)
                pages.append(text)
                if len(text.strip()) >= MIN_USABLE_PAGE_CHARS:
                    with _step("tables"):
                        page_tables[i] = tables.page_tables_block(page)
                if ocr is not None and len(text.strip()) < MIN_USABLE_PAGE_CHARS and _page_has_images(page):
                    if len(scans) < ocr.max_pages:
                        scans[i] = _single_page_pdf(doc, i - 1)
                    else:
                        skipped_by_cap += 1
    except Exception as exc:  # noqa: BLE001
        err = f"{type(exc).__name__}: {exc}"
        try:
            import pdfplumber

            with pdfplumber.open(io.BytesIO(data)) as pdf:
                pages = [(p.extract_text() or "") for p in pdf.pages[:MAX_PAGES]]
            err = ""
        except Exception as exc2:  # noqa: BLE001
            err = f"{err}; {type(exc2).__name__}: {exc2}"
    if err and not pages:
        return _fail(name, source, "pdf", "unreadable", "unreadable_pdf", err)
    ocr_pages, ocr_failed = ([], 0)
    if ocr is not None and scans and not err:  # after a fallback parse the page list is not PyMuPDF's: no OCR on it
        with _step("ocr"):
            ocr_pages, ocr_failed = _ocr_pdf_pages(pages, scans, ocr, name)
    usable = [i for i, t in enumerate(pages, start=1) if len(t.strip()) >= MIN_USABLE_PAGE_CHARS]
    if not usable:
        if scans and ocr_failed:
            return _fail(name, source, "pdf", "needs_ocr", "ocr_failed",
                         f"{len(pages)} page(s) without a usable text layer; the OCR service could not read {ocr_failed} of them")
        if scans:
            return _fail(name, source, "pdf", "needs_ocr", "ocr_no_text",
                         f"{len(pages)} page(s) without a usable text layer; OCR found no readable text")
        return _fail(name, source, "pdf", "needs_ocr", "no_text_layer",
                     f"{len(pages)} page(s) without a usable text layer; run the platform OCR agent on this file")
    plist = [{"page": i, "text": t.strip()} for i, t in enumerate(pages, start=1)]
    headings = detect_headings([(p["page"], p["text"]) for p in plist])  # before the tables are added: they are no headings
    for p in plist:
        if page_tables.get(p["page"]):
            p["text"] = f"{p['text']}\n\n{page_tables[p['page']]}"
    doc = _ok(name, source, "pdf", pages=plist, headings=headings, form_fields=fields)
    warnings: list[str] = []
    if ocr_pages:
        doc["ocr_pages"] = ocr_pages
        doc["text_source"] = "ocr" if len(ocr_pages) == len(usable) else "mixed"
        warnings.append(f"{len(ocr_pages)} page(s) were read by OCR (pages {_ranges(ocr_pages)}); check numbers and names on those pages")
    blank = [p["page"] for p in plist if len(p["text"]) < MIN_USABLE_PAGE_CHARS]
    if blank:
        warnings.append(f"{len(blank)} of {len(plist)} page(s) have no text layer (pages {_ranges(blank)}); those pages need OCR")
        doc["pages_needing_ocr"] = blank
    if ocr_failed:
        doc["ocr_failed"] = ocr_failed
        warnings.append(f"the OCR service could not read {ocr_failed} scanned page(s)")
    if skipped_by_cap:
        warnings.append(f"{skipped_by_cap} scanned page(s) were not read: the OCR limit is {ocr.max_pages if ocr else 0} pages per file")
    if warnings:
        doc["warnings"] = warnings
    return doc


def _ranges(nums: list[int]) -> str:
    out, start, prev = [], None, None
    for n in nums:
        if start is None:
            start = prev = n
        elif n == (prev or 0) + 1:
            prev = n
        else:
            out.append(f"{start}-{prev}" if start != prev else str(start))
            start = prev = n
    if start is not None:
        out.append(f"{start}-{prev}" if start != prev else str(start))
    return ", ".join(out[:8]) + ("..." if len(out) > 8 else "")


# --------------------------------------------------------------------- docx
def read_docx(data: bytes, name: str, source: str) -> dict[str, Any]:
    try:
        import docx
    except ImportError:  # pragma: no cover
        return _fail(name, source, "docx", "unreadable", "unsupported_type", "python-docx is not installed")
    try:
        d = docx.Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        return _fail(name, source, "docx", "unreadable", "unreadable_docx", f"{type(exc).__name__}: {exc}")
    sections: list[dict[str, Any]] = []
    cur: Optional[dict[str, Any]] = None
    lines: list[str] = []
    headings: list[dict[str, Any]] = []
    for para in d.paragraphs:
        text = para.text.strip()
        if not text:
            continue
        style = (para.style.name or "").lower() if para.style is not None else ""
        if style.startswith("heading") or style == "title":
            digits = re.findall(r"\d+", style)
            cur = {"title": text, "lines": []}
            sections.append(cur)
            headings.append({"page": None, "level": int(digits[0]) if digits else 1, "text": text})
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
        return _fail(name, source, "docx", "unreadable", "empty_document")
    return _ok(name, source, "docx", text=text, headings=headings, form_fields=[],
               sections=[{"title": s["title"], "text": "\n".join(s["lines"])} for s in sections])


# ---------------------------------------------------------------- bytes/files
def read_image(data: bytes, name: str, source: str, content_type: str = "", ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    """An image file: read through OCR when the run has a reader, otherwise ``needs_ocr``."""
    if ocr is None:
        return _fail(name, source, "image", "needs_ocr", "image_file", "image file; the platform OCR agent is required to read it")
    try:
        with _step("ocr"):
            text = ocr.read(data, name, content_type)
    except OcrFailed as exc:
        return _fail(name, source, "image", "needs_ocr", "ocr_failed", f"image file; {exc}")
    if len(text) < MIN_USABLE_PAGE_CHARS:
        return _fail(name, source, "image", "needs_ocr", "ocr_no_text", "image file; OCR found no readable text (a photo, logo or signature?)")
    return _ok(name, source, "image", pages=[{"page": 1, "text": text}], headings=detect_headings([(1, text)]), form_fields=[],
               ocr_pages=[1], text_source="ocr", warnings=["read by OCR; check numbers and names"])


def reader_kind(name: str, content_type: str = "") -> str:
    """Which reader takes a file: pdf | docx | image | html | text | other, from its extension or else its content type. The same
    bytes read by the same reader give the same document, whatever the content type says (an email attachment carries one, a
    stored file usually not)."""
    suffix = os.path.splitext(name)[1].lower()
    ctype = (content_type or "").lower()
    if suffix == ".pdf" or ctype == "application/pdf":
        return "pdf"
    if suffix == ".docx" or ctype.endswith("wordprocessingml.document"):
        return "docx"
    if suffix in IMAGE_SUFFIXES or ctype.startswith("image/"):
        return "image"
    if suffix in (".html", ".htm") or ctype == "text/html":
        return "html"
    if suffix in TEXT_SUFFIXES or ctype.startswith("text/"):
        return "text"
    return "other"


def read_bytes(data: bytes, name: str, source: str, content_type: str = "", ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    """One attachment/file -> prepared document (no doc_id yet). Never raises."""
    suffix = os.path.splitext(name)[1].lower()
    ctype = (content_type or "").lower()
    kind = reader_kind(name, ctype)
    if len(data) > max_file_bytes():
        return _fail(name, source, "other", "unreadable", "file_too_large", f"{len(data)} bytes")
    try:
        if kind == "pdf":
            return read_pdf(data, name, source, ocr)
        if kind == "docx":
            return read_docx(data, name, source)
        if kind == "image":
            return read_image(data, name, source, ctype, ocr)
        if kind == "html":
            text = html_to_text(data.decode("utf-8", errors="replace"))
            return _ok(name, source, "text", text=text, headings=[], form_fields=[]) if text else _fail(name, source, "text", "unreadable", "empty_document")
        if kind == "text":
            text = data.decode("utf-8", errors="replace").strip()
            return _ok(name, source, "text", text=text, headings=[], form_fields=[]) if text else _fail(name, source, "text", "unreadable", "empty_document")
    except Exception as exc:  # noqa: BLE001 - a parser bug must not kill preparation
        return _fail(name, source, "other", "unreadable", "read_error", f"{type(exc).__name__}: {exc}")
    return _fail(name, source, "other", "unreadable", "unsupported_type", suffix or ctype or "unknown type")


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


def read_eml(data: bytes, name: str, *, depth: int = 0, cache: Optional[PrepCache] = None, ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    msg = email.message_from_bytes(data, policy=email.policy.default)
    head = {"subject": str(msg.get("subject") or ""), "from": str(msg.get("from") or ""), "to": str(msg.get("to") or ""),
            "cc": str(msg.get("cc") or ""), "date": str(msg.get("date") or "")}
    body = _body_text(msg)
    prefix = "email" if depth == 0 else f"email{depth}"
    header_text = "\n".join(f"{k.capitalize()}: {v}" for k, v in head.items() if v)
    docs: dict[str, dict[str, Any]] = {}
    text = f"{header_text}\n\n{body}".strip()
    docs[prefix] = _ok(f"{name} (message)", name, "email_body", text=text, headings=[], form_fields=[]) if text else _fail(f"{name} (message)", name, "email_body", "unreadable", "empty_document")
    attachments: list[dict[str, Any]] = []
    for i, part in enumerate(msg.iter_attachments(), start=1):
        fname = part.get_filename() or f"attachment-{i}"
        doc_id = f"{prefix}-att{i}"
        ctype = part.get_content_type()
        if ctype == "message/rfc822" and depth < MAX_EML_DEPTH:
            inner = part.get_payload(0)
            sub = read_eml(inner.as_bytes(policy=email.policy.default), fname, depth=depth + 1, cache=cache, ocr=ocr)
            for k, d in sub["documents"].items():
                docs[f"{doc_id}-{k}"] = d
            attachments.append({"name": fname, "doc_id": doc_id, "status": "ok", "reason": "forwarded message", "kind": "email"})
            continue
        try:
            payload = part.get_content() if part.get_content_maintype() == "text" else part.get_payload(decode=True)
            blob = payload.encode("utf-8") if isinstance(payload, str) else (payload or b"")
        except Exception as exc:  # noqa: BLE001
            docs[doc_id] = _fail(fname, name, "other", "unreadable", "unreadable_attachment", f"{type(exc).__name__}: {exc}")
            attachments.append({"name": fname, "doc_id": doc_id, "status": "unreadable", "reason": "unreadable_attachment", "kind": "other"})
            continue
        doc = _cached_read(blob, fname, name, ctype, cache, ocr)
        docs[doc_id] = doc
        attachments.append({"name": fname, "doc_id": doc_id, "status": doc["status"], "reason": doc.get("reason"), "kind": doc["kind"]})
    return {"email": {**head, "attachments": attachments}, "documents": docs}


class _SingleFlight:
    """One lock per cache key while it is being read: a second run that needs the same file at the same time waits for the first
    and then takes its result from the cache, instead of reading the file again. Locks are dropped when nobody holds them."""

    def __init__(self) -> None:
        self._guard = threading.Lock()
        self._locks: dict[str, list[Any]] = {}  # key -> [lock, number of threads using it]

    @contextmanager
    def hold(self, key: str) -> Iterator[None]:
        with self._guard:
            entry = self._locks.setdefault(key, [threading.Lock(), 0])
            entry[1] += 1
        try:
            with entry[0]:
                yield
        finally:
            with self._guard:
                entry[1] -= 1
                if entry[1] == 0:
                    self._locks.pop(key, None)


_READING = _SingleFlight()


def _run_tenant() -> str:
    """The tenant of the run being prepared ("" outside a run: scripts, tests, other agents)."""
    try:
        from app.agent_builder.files import current_run_files
    except ImportError:  # the reader also runs without the web stack (scripts)
        return ""
    return str(getattr(current_run_files.get(), "tenant_id", "") or "")


def _cached_read(data: bytes, name: str, source: str, ctype: str, cache: Optional[PrepCache], ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    cache = cache if cache is not None else DEFAULT_CACHE
    digest = content_hash(data)
    kind = reader_kind(name, ctype)
    # pdf, docx, html and text read the same whatever the content type says; images (OCR gets the type) and unknown files keep it
    how = kind if kind in ("pdf", "docx", "html", "text") else kind + "|" + os.path.splitext(name)[1].lower() + "|" + ctype
    ocr_tag = ocr.cache_tag if ocr is not None else ""
    tenant = _run_tenant()
    # Same parts as the database key (shared_cache): tenant, content, reader, OCR setting, reader version.
    key = "|".join((tenant, digest, how, ocr_tag, str(PREP_VERSION)))
    start = time.perf_counter()
    timings: dict[str, float] = {}
    with _READING.hold(key):
        hit = cache.get(key)
        found = "hit" if hit is not None else "miss"
        shared = current_shared_cache.get()
        if hit is None and shared is not None:  # the tenant database (AGENT_BUILDER_PREPARED_CACHE): read before, maybe elsewhere
            stored = shared.get(digest, how, ocr_tag)
            if isinstance(stored, dict) and stored.get("content_hash") == digest and stored.get("status"):
                hit, found = stored, "shared"
                cache.put(key, hit)
            elif stored is not None:  # not what this reader writes: ignore it and read the file
                logger.warning("agent_prepared_cache_failed", extra={"op": "check", "error_type": "UnexpectedRow"})
        if hit is None:
            cache.parses += 1
            token = _timings.set(timings)
            try:
                hit = read_bytes(data, name, source, ctype, ocr)
            finally:
                _timings.reset(token)
            hit["content_hash"] = digest
            if hit.get("reason") != "ocr_failed" and not hit.get("ocr_failed"):  # an OCR outage is retried by the next read, not remembered
                cache.put(key, hit)
                if shared is not None:
                    shared.put(digest, how, ocr_tag, hit, len(data))
    _log_prepared(hit, data, name, ctype, ocr, tenant=tenant, found=found, ms=(time.perf_counter() - start) * 1000, timings=timings)
    return {**hit, "name": name, "source": source}  # same bytes under another name keep the content, not the label


def _log_prepared(doc: dict[str, Any], data: bytes, name: str, ctype: str, ocr: Optional[OcrReader], *, tenant: str, found: str,
                  ms: float, timings: dict[str, float]) -> None:
    """One line per file read for a run: how big it is, whether the cache had it, and where the time went. No file name and no
    content (customer data): the file is known by the start of its content hash and its extension."""
    extra: dict[str, Any] = {
        "tenant_id": tenant or None, "content_hash": str(doc.get("content_hash") or "").split(":")[-1][:12],
        "file_ext": os.path.splitext(name)[1].lower() or ctype or "unknown", "bytes": len(data), "kind": doc.get("kind"),
        "status": doc.get("status"), "reason": doc.get("reason"), "pages": len(doc.get("pages") or []),
        "ocr_pages": len(doc.get("ocr_pages") or []), "ocr": ocr is not None, "cache": found,
        "total_ms": round(ms, 1)}
    for step in ("text", "fields", "tables", "ocr"):
        if f"{step}_ms" in timings:
            extra[f"{step}_ms"] = round(timings[f"{step}_ms"], 1)
            extra[f"{step}_calls"] = int(timings[f"{step}_calls"])
    try:
        logger.info("agent_document_prepared", extra=extra)
    except Exception:  # noqa: BLE001 - a log line must never stop the preparation
        logger.debug("agent_document_prepared could not be logged", exc_info=True)


def prepare_files(files: list[dict[str, Any]], *, cache: Optional[PrepCache] = None, ocr: Optional[OcrReader] = None) -> dict[str, Any]:
    """``files``: ``[{"name", "blob_path" | "path" | "content_b64", "content_type"?}]`` (blob_path through the run's ``RunFiles``) -> ``{"email", "documents", "files"}``.

    One file keeps its ids (``email``, ``email-att1`` ..., or ``file``); several get an ``f<N>-`` prefix. Every document has a
    ``status`` (ok | needs_ocr | unreadable) and ``unreadable`` (True when not ok). Never raises. ``ocr`` defaults to the run's
    reader (``current_ocr``); without one, images and scanned PDFs stay ``needs_ocr``."""
    ocr = ocr if ocr is not None else current_ocr.get()
    docs: dict[str, Any] = {}
    emails: list[dict[str, Any]] = []
    for n, f in enumerate([x for x in (files or []) if isinstance(x, dict)], start=1):
        name = str(f.get("name") or (os.path.basename(str(f["path"])) if f.get("path") else f"file-{n}"))
        pre = "" if len(files) == 1 else f"f{n}-"
        try:
            if f.get("blob_path"):
                from app.agent_builder.files import BlobProblem, current_run_files

                rf = current_run_files.get()
                if rf is None:
                    raise BlobProblem("storage_unavailable", "no tenant storage is bound to this call")
                data = rf.fetch(str(f["blob_path"]))
            elif f.get("content_b64") is not None:
                data = base64.b64decode(f["content_b64"])
            elif f.get("path"):
                with open(str(f["path"]), "rb") as fh:
                    data = fh.read(max_file_bytes() + 1)
            else:
                raise ValueError("file has neither content_b64 nor path")
        except Exception as exc:  # noqa: BLE001
            reason = getattr(exc, "reason", None) or "file_not_found"  # BlobProblem carries file_too_large, storage_error, ...
            detail = getattr(exc, "detail", None) or f"{type(exc).__name__}: {exc}"
            docs[pre + "file"] = _fail(name, name, "other", "unreadable", reason, detail)
            continue
        if name.lower().endswith(".eml"):
            try:
                res = read_eml(data, name, cache=cache, ocr=ocr)
            except Exception as exc:  # noqa: BLE001
                docs[pre + "email"] = _fail(name, name, "email_body", "unreadable", "unreadable_eml", f"{type(exc).__name__}: {exc}")
                continue
            for k, d in res["documents"].items():
                docs[pre + k] = d
            e = dict(res["email"])
            e["attachments"] = [{**a, "doc_id": pre + a["doc_id"]} for a in e["attachments"]]
            emails.append(e)
        else:
            docs[pre + "file"] = _cached_read(data, name, name, str(f.get("content_type") or ""), cache, ocr)
    _drop_email_copies(docs, emails)
    for doc_id, d in docs.items():
        d["doc_id"] = doc_id
    out: dict[str, Any] = {"documents": docs, "prepared_by": PREPARED_BY_OCR if ocr is not None else PREPARED_BY}
    if emails:
        out["email"] = emails[0] if len(emails) == 1 else emails
    return out


def _drop_email_copies(docs: dict[str, Any], emails: list[dict[str, Any]]) -> None:
    """A request raised from an email keeps its attachments as files of their own too, so the same bytes arrive twice: once inside
    the .eml and once beside it. The copy beside it is left out (identical content only; the one the email lists stays)."""
    attached = {docs[a["doc_id"]].get("content_hash") for e in emails for a in e["attachments"] if a["doc_id"] in docs} - {None}
    for doc_id in [k for k, d in docs.items() if k == "file" or k.endswith("-file")]:
        if docs[doc_id].get("content_hash") in attached:
            del docs[doc_id]


def summarize(prepared: dict[str, Any]) -> list[dict[str, Any]]:
    """Per-document facts for the agent and for reports (no page text)."""
    return [{"doc_id": k, "name": d.get("name"), "kind": d.get("kind"), "status": d.get("status"), "reason": d.get("reason"),
             "page_count": d.get("page_count"), "text_chars": d.get("text_chars", 0),
             "form_fields": sum(1 for f in (d.get("form_fields") or []) if formfields.is_answered(f)), "form_fields_total": len(d.get("form_fields") or []), "pages_needing_ocr": d.get("pages_needing_ocr") or [],
             "ocr_pages": d.get("ocr_pages") or []}
            for k, d in (prepared.get("documents") or {}).items()]


# A PDF or Word attachment is the specification an RFQ stands on. When every one of them is unreadable the preparation cannot be
# `partial`: the message text being readable does not make up for a specification nobody could read (found in the nonprod replay:
# scanned PDFs plus a readable email came out `partial` and went on to Qualify). Other attachments (images, spreadsheets, unsupported
# types) do not decide this: signature graphics and site photos must not stop a ticket.
SPEC_KINDS = ("pdf", "docx")


def spec_unreadable(docs: list[dict[str, Any]]) -> bool:
    """True when there is at least one PDF/DOCX attachment and none of them is readable."""
    spec = [d for d in docs if d.get("kind") in SPEC_KINDS]
    return bool(spec) and not any(d["status"] == "ok" for d in spec)


def overall_status(prepared: dict[str, Any]) -> str:
    """The status the agent must report: ``prepared`` (all readable), ``partial`` (some readable, some not),
    ``needs_ocr`` (the specification is unreadable and a file needs OCR, or nothing is readable and at least one file needs OCR),
    ``failed`` (nothing readable / no readable specification, no OCR remedy)."""
    docs = list((prepared.get("documents") or {}).values())
    ok = [d for d in docs if d["status"] == "ok"]
    bad = [d for d in docs if d["status"] != "ok"]
    if spec_unreadable(docs):
        spec = [d for d in docs if d.get("kind") in SPEC_KINDS]
        return "needs_ocr" if any(d["status"] == "needs_ocr" for d in spec) else "failed"
    if ok and not bad:
        return "prepared"
    if ok and bad:
        return "partial"
    if any(d["status"] == "needs_ocr" for d in docs):
        return "needs_ocr"
    return "failed"
