"""Tools of the Document Preparation agent (WP7). Text layer, plus OCR for images and scanned pages when the run has an OCR reader.

The files come from the run's ``inputs.files`` (``[{"name", "path" | "content_b64"}]``, supplied by the platform, never by the
model), are prepared once (cached by content hash) and read through these tools:

    list_attachments   facts per document: status (ok | needs_ocr | unreadable), reason, pages, characters, + the overall status
    read_email         the message headers and body text
    read_attachment    text of a document, optionally a page range, with [page n] markers
    detect_headings    heading index of a document (heuristic, from text)
    read_form_fields   typed values in PDF form fields

A document without a usable text layer that OCR could not read (or OCR is off) returns ``status: needs_ocr`` and no text: nothing
is guessed. Reading runs in a worker thread (OCR can take seconds per page), never on the event loop; results are cached.
"""
from __future__ import annotations

import asyncio
from typing import Any

from app.agent_builder.docprep import formfields, textlayer as tl
from app.agent_builder.tools.base import Tool, ToolContext, ToolError

MAX_READ_CHARS = 20000


async def _prepared(ctx: ToolContext) -> dict[str, Any]:
    files = ctx.inputs.get("files")
    if not files:
        if ctx.documents:  # already prepared upstream: use as is
            return {"documents": {k: {"status": ("needs_ocr" if d.get("reason") == "needs_ocr" else "unreadable" if d.get("unreadable") else "ok"),
                                      "kind": d.get("kind", "other"), "doc_id": k, **d} for k, d in ctx.documents.items()}}
        raise ToolError("this run has no input files (inputs.files is empty)")
    return await asyncio.to_thread(tl.prepare_files, files)  # the thread copies this context: run files and the OCR reader


def _doc(prepared: dict[str, Any], doc_id: str) -> dict[str, Any]:
    d = prepared["documents"].get(doc_id)
    if d is None:
        raise ToolError(f"unknown document {doc_id!r}; available: {sorted(prepared['documents'])}")
    return d


async def list_attachments(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    p = await _prepared(ctx)
    em = p.get("email")
    first = em if isinstance(em, dict) else (em[0] if isinstance(em, list) and em else None)
    out: dict[str, Any] = {"documents": tl.summarize(p), "overall_status": tl.overall_status(p), "prepared_by": p.get("prepared_by", tl.PREPARED_BY)}
    if first:
        out["email"] = {k: first.get(k) for k in ("subject", "from", "to", "cc", "date")}
        out["email"]["attachments"] = first.get("attachments", [])
    out["needs_ocr"] = [d["name"] for d in p["documents"].values() if d["status"] == "needs_ocr"]
    return out


async def read_email(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    p = await _prepared(ctx)
    docs = [(k, d) for k, d in p["documents"].items() if d.get("kind") == "email_body"]
    if not docs:
        raise ToolError("the input has no email message")
    k, d = docs[0]
    em = p.get("email")
    head = em if isinstance(em, dict) else (em[0] if isinstance(em, list) and em else {})
    text = d.get("text") or ""
    return {"doc_id": k, "subject": head.get("subject"), "from": head.get("from"), "to": head.get("to"), "date": head.get("date"),
            "text": text[:MAX_READ_CHARS], "truncated": len(text) > MAX_READ_CHARS, "status": d["status"]}


async def read_attachment(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    d = _doc(await _prepared(ctx), args["doc_id"])
    base = {"doc_id": args["doc_id"], "name": d.get("name"), "status": d["status"]}
    if d["status"] != "ok":
        return {**base, "reason": d.get("reason"), "detail": d.get("detail"), "text": "",
                "next_step": "no readable text (OCR could not read it or is off): report status needs_ocr" if d["status"] == "needs_ocr" else "unreadable: report it, do not guess its content"}
    pages = d.get("pages")
    if pages:
        lo = int(args.get("page_start", 1))
        hi = int(args.get("page_end", lo + 4 if "page_start" in args else len(pages)))
        if lo > hi:
            raise ToolError("page_start must be <= page_end")
        chosen = [p for p in pages if lo <= p["page"] <= hi]
        if not chosen:
            raise ToolError(f"no pages in range {lo}-{hi}; the document has pages 1-{len(pages)}")
        text = "\n\n".join(f"[page {p['page']}]\n{p['text']}" for p in chosen)
        label = {"pages": [chosen[0]["page"], chosen[-1]["page"]], "page_count": len(pages)}
    else:
        text, label = d.get("text") or "", {"pages": None, "page_count": None}
    limit = min(int(args.get("max_chars", MAX_READ_CHARS)), MAX_READ_CHARS)
    out = {**base, **label, "text": text[:limit], "truncated": len(text) > limit}
    if d.get("warnings"):
        out["warnings"] = d["warnings"]
    return out


async def detect_headings(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    d = _doc(await _prepared(ctx), args["doc_id"])
    if d["status"] != "ok":
        return {"doc_id": args["doc_id"], "status": d["status"], "headings": []}
    return {"doc_id": args["doc_id"], "status": "ok", "headings": (d.get("headings") or [])[:200]}


async def read_form_fields(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
    """Answers of the PDF form with their printed captions: ``form_fields`` (filled boxes and selected check boxes / radio buttons, each
    ``{page, label, group, section, type, option, value, state}``), ``not_selected`` (captions of unselected boxes) and ``unfilled`` (captions of
    empty boxes with their columns), so an empty field is never mistaken for a missing one."""
    d = _doc(await _prepared(ctx), args["doc_id"])
    fields = d.get("form_fields") or []
    keep = ("page", "label", "group", "section", "type", "option", "value", "state")
    answered = [{k: f.get(k) for k in keep} | {"name": f.get("name")} for f in fields if formfields.is_answered(f)]
    for f in answered:
        f["label"] = f["label"] or f["name"]

    def grouped(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        by: dict[tuple[Any, str], list[str]] = {}
        for f in rows:
            by.setdefault((f.get("page"), f.get("label") or f.get("name") or ""), []).append(f.get("group") or "")
        return [{"page": p, "label": lab, "columns": [g for g in cols if g]} for (p, lab), cols in list(by.items())[:200]]

    return {"doc_id": args["doc_id"], "status": d["status"], "form_fields": answered[:300], "answered": len(answered),
            "not_selected": grouped([f for f in fields if f.get("state") == "not_selected"]),
            "unfilled": grouped([f for f in fields if f.get("state") == "empty"]), "total_fields": len(fields)}


def _obj(props: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {"type": "object", "properties": props, "required": required, "additionalProperties": False}


_DOC = {"doc_id": {"type": "string", "description": "A doc_id from list_attachments."}}
DOCPREP_TOOLS: list[Tool] = [
    Tool("list_attachments", "List the input message and every document with its status (ok, needs_ocr, unreadable), reason, page count and size, plus the overall status. Always call this first.",
         _obj({}, []), list_attachments),
    Tool("read_email", "Read the email headers and body text of the input message.", _obj({}, []), read_email),
    Tool("read_attachment", "Read the text of one document (optionally a page range, with [page n] markers). A document that needs OCR returns no text.",
         _obj({**_DOC, "page_start": {"type": "integer", "minimum": 1}, "page_end": {"type": "integer", "minimum": 1}, "max_chars": {"type": "integer", "minimum": 100}}, ["doc_id"]), read_attachment),
    Tool("detect_headings", "Heading index (page, level, text) of a document, to find the specification sections.", _obj(_DOC, ["doc_id"]), detect_headings),
    Tool("read_form_fields", "Answers typed into the PDF form fields of a document (e.g. a filled survey form): caption, column, value, selected / not selected for check boxes and radio buttons, and what is left unfilled. The same answers are also appended to the page text.", _obj(_DOC, ["doc_id"]), read_form_fields),
]
DOCPREP_TOOL_NAMES = frozenset(t.name for t in DOCPREP_TOOLS)
