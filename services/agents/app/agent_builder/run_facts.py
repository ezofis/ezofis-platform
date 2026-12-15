"""What a check may ask about the run itself, not only the answer: which pages the agent has been shown, and what the documents say.

The checks decide nothing on their own; an agent's definition says when they apply (``when``) and which words to look for.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

LINES_PER_NAME = 3


@dataclass
class RunFacts:
    documents: Mapping[str, Any] = field(default_factory=dict)  # doc_id -> prepared document ({pages: [{page, text}]} or {text})
    by_reference: set[str] = field(default_factory=set)  # documents too long for the prompt, to be read with read_document
    pages_read: dict[str, set[int]] = field(default_factory=dict)  # pages read_document has returned, per document
    scans: dict[Any, Any] = field(default_factory=dict)  # work kept for the run: the documents do not change, so scan them once


def _ranges(pages: list[int]) -> str:
    out: list[list[int]] = []
    for p in pages:
        if out and p == out[-1][1] + 1:
            out[-1][1] = p
        else:
            out.append([p, p])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in out)


def unread(facts: RunFacts) -> list[str]:
    """What has not been read, e.g. ``spec page 17-20``. A document included in the prompt counts as read."""
    out = []
    for doc_id in sorted(facts.by_reference):
        doc = facts.documents.get(doc_id) or {}
        if doc_id not in facts.pages_read:
            out.append(f"{doc_id} (not read at all)")
        elif doc.get("pages"):
            missing = sorted({int(p["page"]) for p in doc["pages"] if str(p.get("text", "")).strip()} - facts.pages_read[doc_id])
            if missing:
                out.append(f"{doc_id} page {_ranges(missing)}")
    return out


def find_pages(doc: Mapping[str, Any], pattern: re.Pattern[str]) -> list[tuple[Optional[int], str]]:
    """``(page, snippet)`` of every page of one document that names the words."""
    return [(page, snippet) for _, page, snippet in _mentions({"": doc}, pattern)]


def _flat_pages(facts: RunFacts, doc_id: str) -> list[tuple[Optional[int], str, str]]:
    """``(page, text on one line, the same in lower case)`` of every page, made once per run."""
    key = ("flat", doc_id)
    if key not in facts.scans:
        flat = [(page, " ".join(text.split())) for page, text in _pages(facts.documents.get(doc_id) or {})]
        facts.scans[key] = [(page, text, text.lower()) for page, text in flat]
    return facts.scans[key]


def _pages_naming(facts: RunFacts, doc_id: str, entry: str, pattern: re.Pattern[str]) -> list[Optional[int]]:
    """The pages that name the words. Checks have a short time limit and this runs on long documents, so a page is searched with the
    pattern only when it holds the first word of one of the names (a plain string test, many times faster), and the answer is kept."""
    key = ("names", doc_id, entry)
    if key not in facts.scans:
        name, sep, words = entry.partition(":")
        firsts = [parts[0].lower() for phrase in (words if sep else name).split("|") if (parts := re.split(r"[\s\-]+", phrase.strip())) and parts[0]]
        facts.scans[key] = [page for page, text, low in _flat_pages(facts, doc_id) if any(w in low for w in firsts) and pattern.search(text)]
    return facts.scans[key]


def unread_mentions(facts: RunFacts, terms: list[Any]) -> list[str]:
    """Pages that name one of the words and have not been read, one line per document with the page ranges and the names.
    A document included in the prompt counts as read."""
    patterns = [(str(t), name, pattern) for t in terms for name, pattern in parse_terms([t])]
    out = []
    for doc_id in sorted(facts.by_reference):
        if (facts.documents.get(doc_id) or {}).get("unreadable"):
            continue
        read = facts.pages_read.get(doc_id)
        missing: dict[int, None] = {}
        names = []
        for entry, name, pattern in patterns:
            pages = _pages_naming(facts, doc_id, entry, pattern)
            left = [p for p in pages if (read is None if p is None else p not in (read or set()))]
            if left:
                names.append(name)
                missing.update(dict.fromkeys(p for p in left if p is not None))
        if names:
            where = f" page {_ranges(sorted(missing))}" if missing else " (not read at all)"
            out.append(f"{doc_id}{where} ({', '.join(names)})")
    return out


def parse_terms(entries: list[Any]) -> list[tuple[str, re.Pattern[str]]]:
    """``"name: words | other words"`` (or just words, which are also the name) -> (name, pattern). Case, line breaks, hyphens and a
    plural ``s`` do not matter."""
    out = []
    for entry in entries:
        name, sep, words = str(entry).partition(":")
        alternatives = []
        for phrase in (words if sep else name).split("|"):
            parts = [re.escape(w) for w in re.split(r"[\s\-]+", phrase.strip()) if w]
            if parts:
                alternatives.append(r"[\s\-]+".join(parts) + r"(?:es|s)?")
        if name.strip() and alternatives:
            out.append((name.strip(), re.compile(r"(?<!\w)(?:" + "|".join(alternatives) + r")(?!\w)", re.I)))
    return out


def _pages(doc: Mapping[str, Any]) -> list[tuple[Optional[int], str]]:
    if doc.get("pages"):
        return [(int(p["page"]), str(p.get("text", ""))) for p in doc["pages"]]
    return [(None, str(doc.get("text", "")))]


def _mentions(documents: Mapping[str, Any], pattern: re.Pattern[str]) -> list[tuple[str, Optional[int], str]]:
    out = []
    for doc_id, doc in sorted(documents.items()):
        if doc.get("unreadable"):
            continue
        for page, text in _pages(doc):
            flat = " ".join(text.split())  # a name broken over two lines is still the name
            m = pattern.search(flat)
            if m:
                out.append((doc_id, page, flat[max(0, m.start() - 80):m.end() + 60].strip()))
    return out


def _ruled_out(entry: Any, pattern: re.Pattern[str], mentions: list[tuple[str, Optional[int], str]]) -> bool:
    if not isinstance(entry, Mapping):
        return False
    evidence = entry.get("evidence") if isinstance(entry.get("evidence"), Mapping) else {}
    if not pattern.search(" ".join(str(v) for v in [*(entry.get(k) for k in entry if k != "evidence"), evidence.get("quote")])):
        return False
    if all(page is None for _, page, _ in mentions):
        return True  # nothing to point at: the documents have no page numbers
    return any(evidence.get("doc_id") == d and evidence.get("page") == p for d, p, _ in mentions)


def unaddressed(facts: RunFacts, terms: list[Any], matched: list[Any], excluded: list[Any]) -> list[str]:
    """One line per place the documents name something that the answer neither matched (a ``matched`` row whose ``category`` is the name)
    nor ruled out (an ``excluded`` row that names it, with evidence from a page that names it)."""
    categories = {m.get("category") for m in matched if isinstance(m, Mapping)}
    lines = []
    for name, pattern in parse_terms(terms):
        if name in categories:
            continue
        mentions = _mentions(facts.documents, pattern)
        if not mentions or any(_ruled_out(e, pattern, mentions) for e in excluded):
            continue
        lines += [f"{name}: {doc_id}{f' page {page}' if page else ''}: \"{quote}\"" for doc_id, page, quote in mentions[:LINES_PER_NAME]]
    return lines
