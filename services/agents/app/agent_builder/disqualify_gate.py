"""FTL Qualify: a disqualify is not accepted from an agent that has not looked.

Two platform checks on ``submit_output``, on every version of the agent, for a disqualify that is not a new-construction call:

1. every page of a document that was too long to put in the prompt has been read;
2. every FTL product family the documents name is either matched, or excluded with evidence from a page that names it.

Both were added after 171 Guelph was disqualified without page 17 ("Install new heavy-duty Wittur SGV Supra Linear Door Operator")
ever being seen. They decide nothing: the agent is asked to look again, and after the limit the case goes to a person.
"""
from __future__ import annotations

import re
from typing import Any, Optional

AGENT = "ftl-qualify"
GATE = "disqualify_check"
LINES_PER_FAMILY = 3

# category (as in matched_items) -> how a specification names it
FAMILIES: dict[str, re.Pattern[str]] = {
    "door_operator": re.compile(r"door[\s-]+operators?\b", re.I),
    "detector": re.compile(r"door[\s-]+(?:detectors?\b|protective[\s-]+devices?\b)|electronic[\s-]+door[\s-]+(?:detector|edge)|light[\s-]+curtain", re.I),
    "clutch": re.compile(r"\bclutch(?:es)?\b", re.I),
    "car_door_panel": re.compile(r"car[\s-]+door[\s-]+panels?\b", re.I),
    "governor": re.compile(r"\bgovernors?\b", re.I),
    "car_safety": re.compile(r"\bsafeties\b|\bsafety[\s-]+gears?\b", re.I),
    "roller_guide": re.compile(r"roller[\s-]+guides?\b", re.I),
}


def _pages(doc: dict[str, Any]) -> list[tuple[Optional[int], str]]:
    if doc.get("pages"):
        return [(int(p["page"]), str(p.get("text", ""))) for p in doc["pages"]]
    return [(None, str(doc.get("text", "")))]


def _ranges(pages: list[int]) -> str:
    out: list[list[int]] = []
    for p in pages:
        if out and p == out[-1][1] + 1:
            out[-1][1] = p
        else:
            out.append([p, p])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


def _unread(documents: dict[str, Any], by_reference: set[str], pages_read: dict[str, set[int]]) -> list[str]:
    out = []
    for doc_id in sorted(by_reference):
        doc = documents.get(doc_id) or {}
        if doc_id not in pages_read:
            out.append(f"{doc_id} (not read at all)")
        elif doc.get("pages"):
            missing = sorted({int(p["page"]) for p in doc["pages"] if str(p.get("text", "")).strip()} - pages_read[doc_id])
            if missing:
                out.append(f"{doc_id} page {_ranges(missing)}")
    return out


def _mentions(documents: dict[str, Any]) -> dict[str, list[tuple[str, Optional[int], str]]]:
    found: dict[str, list[tuple[str, Optional[int], str]]] = {}
    for doc_id, doc in sorted(documents.items()):
        if doc.get("unreadable"):
            continue
        for page, text in _pages(doc):
            flat = " ".join(text.split())  # a name broken over two lines is still the name
            for family, pattern in FAMILIES.items():
                m = pattern.search(flat)
                if m:
                    found.setdefault(family, []).append((doc_id, page, flat[max(0, m.start() - 80):m.end() + 60].strip()))
    return found


def _excluded(entry: dict[str, Any], pattern: re.Pattern[str], mentions: list[tuple[str, Optional[int], str]]) -> bool:
    evidence = entry.get("evidence") if isinstance(entry.get("evidence"), dict) else {}
    if not pattern.search(" ".join(str(v) for v in (entry.get("item"), entry.get("reason"), evidence.get("quote")))):
        return False
    if all(page is None for _, page, _ in mentions):
        return True  # nothing to point at: the documents have no page numbers
    return any(evidence.get("doc_id") == d and evidence.get("page") == p for d, p, _ in mentions)


def check(agent: str, output: dict[str, Any], documents: dict[str, Any], by_reference: set[str], pages_read: dict[str, set[int]]) -> list[dict[str, Any]]:
    """The errors that keep this answer from being accepted; empty when there is nothing to hold it for."""
    if agent != AGENT or output.get("decision") != "disqualify" or output.get("project_type") == "new_construction":
        return []
    errors: list[dict[str, Any]] = []
    unread = _unread(documents, by_reference, pages_read)
    if unread:
        errors.append({"id": "READ-ALL", "severity": "error", "path": "decision", "message": (
            f"A disqualify needs the whole document read. Not read yet: {'; '.join(unread)}. Read it with read_document, then submit "
            "again. If it cannot be read, set missing_content true and decide needs_review.")})
    matched = {m.get("category") for m in output.get("matched_items") or [] if isinstance(m, dict)}
    dropped = [e for e in output.get("excluded_items") or [] if isinstance(e, dict)]
    lines = []
    for family, mentions in _mentions(documents).items():
        if family in matched or any(_excluded(e, FAMILIES[family], mentions) for e in dropped):
            continue
        for doc_id, page, quote in mentions[:LINES_PER_FAMILY]:
            lines.append(f"{family}: {doc_id}{f' page {page}' if page else ''}: \"{quote}\"")
    if lines:
        errors.append({"id": "PRODUCT-MENTIONS", "severity": "error", "path": "excluded_items", "message": (
            "The documents name FTL product families that your answer neither matches nor rules out. Judge each line: add a "
            "requested item to matched_items (and decide again), or add it to excluded_items with the reason and the doc_id, page "
            "and quote of that line.\n" + "\n".join(lines))})
    return errors
