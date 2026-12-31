"""Tune a custom email category for EZOFIS Decide, the way WatchFox tunes its custom types (Watchfax/watchfox/tuning/tuner.py).

From a name and one sentence:
  1. the LLM invents example emails (matches and look-alikes) and a few wordings of the yes/no question, and names the
     built-in sample kinds that are close to the new type (those are not used as "not this type");
  2. Decide scores every sample email (the built-in library plus the invented ones) against every wording and the
     exclusion questions;
  3. the wording that separates matches from the rest best is kept, with the threshold that catches every match with
     the fewest false alarms, and up to three exclusion questions that remove the remaining false alarms.

Only invented and built-in sample emails are used: no real email is sent to the LLM. Takes about half a minute.

``kind="document"`` tunes a category of the workflow's Classification step the same way, on sample documents.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any, Optional, Sequence

from app.integrations.decide import DecideUnavailable, decide
from app.integrations.decide_document_library import DOCUMENT_INFO, DOCUMENTS
from app.integrations.decide_library import CATEGORY_INFO, LIBRARY

logger = logging.getLogger("orchestrator.decide_tune")

Example = tuple[str, str, str]  # (subject, sender, body)

MAX_QUESTIONS = 20  # one Decide call per sample email
CONCURRENCY = 8

EXCLUSION_BANK = [
    "Is this email an unsolicited marketing message, newsletter, advertisement or automated notification?",
    "Is this an invoice, bill, receipt or payment notice?",
    "Is the sender trying to sell us something or promote their own services?",
    "Is this a reminder, confirmation, statement or notice about something that already happened?",
    "Is this a meeting invitation, calendar item or scheduling message?",
    "Is this an automatic reply, delivery failure or system message?",
    "Is the sender asking for a refund, replacement, compensation or credit?",
    "Is the sender asking us to give a quote or price?",
    "Is the sender expressing dissatisfaction or giving feedback without asking for anything to be fixed?",
]

_SYSTEM = (
    "You help configure an email classifier. Reply with JSON only. "
    "All sample emails are invented, generic and realistic: no real people, companies or personal data."
)
_STYLE = (
    "Make them varied: different industries, tones, lengths (some one line, some a full paragraph), some with greetings "
    "and signatures, some written as forwarded or replied threads, a few with typos or terse phrasing."
)


DOCUMENT_EXCLUSION_BANK = [
    "Is this document an invoice or bill asking for payment?",
    "Is this document a receipt or proof that a payment was made?",
    "Is this document a purchase order?",
    "Is this document a quotation or price offer?",
    "Is this document a contract or agreement?",
    "Is this document an account or bank statement?",
    "Is this document only a covering letter, reminder or notice?",
]


class TuneError(Exception):
    """The category could not be tuned (bad input, LLM or Decide failed). The caller keeps the untuned question."""


def candidate_wordings(label: str, description: str, extra: Sequence[str] = ()) -> list[str]:
    d = description.strip().rstrip(".")
    base = [
        f"Is this email about: {d}?",
        f"Is the sender sending us {label.lower()}: {d}?",
        f"Is the main purpose of this email to deliver or request the following: {d}?",
        f"Does the sender write about {d[0].lower() + d[1:]}, and is it the reason for the email?" if d else "",
        f"Would an employee file this email under '{label}' ({d})?",
    ]
    seen: set[str] = set()
    out: list[str] = []
    for q in list(extra) + base:
        q = (q or "").strip()
        if q and q not in seen:
            seen.add(q)
            out.append(q)
    return out[: MAX_QUESTIONS - len(EXCLUSION_BANK)]


def candidate_document_wordings(label: str, description: str, extra: Sequence[str] = ()) -> list[str]:
    d = description.strip().rstrip(".")
    base = [
        f"Is this document about: {d}?",
        f"Is this document a {label.lower()}: {d}?",
        f"Is the main purpose of this document the following: {d}?",
        f"Would an employee file this document under '{label}' ({d})?",
    ]
    wordings = dict.fromkeys(q.strip() for q in list(extra) + base if q and q.strip())
    return list(wordings)[: MAX_QUESTIONS - len(DOCUMENT_EXCLUSION_BANK)]


def auc(pos: Sequence[float], neg: Sequence[float]) -> float:
    if not pos or not neg:
        return 0.0
    wins = sum((p > n) + 0.5 * (p == n) for p in pos for n in neg)
    return wins / (len(pos) * len(neg))


def best_threshold(pos: Sequence[float], neg: Sequence[float]) -> tuple[float, int, int]:
    """Threshold that catches every match when possible (a miss counts three false alarms), then fewest false alarms."""
    cands = sorted(set(round(x, 3) for x in list(pos) + list(neg)))
    best = None
    for t in [0.05 * k for k in range(1, 20)] + cands:
        missed = sum(p < t for p in pos)
        fa = sum(n >= t for n in neg)
        key = (missed * 3 + fa, -t)
        if best is None or key < best[0]:
            best = (key, t)
    t = best[1] if best else 0.5
    below = max([n for n in neg if n < t], default=None)
    above = min([p for p in pos if p >= t], default=None)
    if below is not None and above is not None and above > below:
        t = round((below + above) / 2, 3)
    return round(t, 3), sum(p < t for p in pos), sum(n >= t for n in neg)


def _words(text: str) -> set[str]:
    stop = {"email", "sende", "someo", "about", "which", "their", "there", "using", "asking", "sendi", "thing"}
    return {w[:5] for w in re.findall(r"[a-z]{4,}", text.lower())} - stop


def _median(xs: Sequence[float]) -> float:
    xs = sorted(xs)
    return xs[len(xs) // 2] if xs else 0.0


def _json_object(text: str) -> dict[str, Any]:
    text = (text or "").strip()
    m = re.search(r"\{.*\}", text, re.S)
    try:
        data = json.loads(m.group(0) if m else text)
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def _emails(xs: Any, limit: int) -> list[Example]:
    out: list[Example] = []
    for e in xs if isinstance(xs, list) else []:
        if isinstance(e, dict) and str(e.get("body", "")).strip():
            out.append((str(e.get("subject", ""))[:200], "", str(e["body"])[:1500]))
    return out[:limit]


async def _ask_llm(llm: Any, prompt: str) -> dict[str, Any]:
    result = await llm.chat_completion([{"role": "system", "content": _SYSTEM}, {"role": "user", "content": prompt}])
    return _json_object(str((result or {}).get("content") or ""))


async def draft(llm: Any, label: str, description: str) -> tuple[list[Example], list[Example], list[str], list[str]]:
    """Invented matches and look-alikes, extra wordings, and the library kinds that resemble the type (one LLM call)."""
    kinds = "\n".join(f"{k}: {v[0]}" for k, v in CATEGORY_INFO.items())
    prompt = (
        f"Type name: {label}\nWhat counts: {description}\n\n"
        "1. Write 10 emails that clearly match this type and 10 look-alike emails that must NOT match: same vocabulary or "
        "situation, but a different intent (for example a reminder, a confirmation, a complaint, a marketing message, a "
        f"reply that mentions it in passing, or an automatic notification). {_STYLE}\n"
        "2. Write 5 different yes/no questions about an email whose answer is yes exactly for this type. Each starts with "
        "'Is' or 'Does', is specific, and names the sender's intent.\n"
        f"3. From these kinds of email, list the ids that are the same as, a part of, or very close to this type:\n{kinds}\n\n"
        'Return {"positives": [{"subject":..,"body":..}], "negatives": [...], "wordings": [..], "kinds": [ids]}.'
    )
    d = await _ask_llm(llm, prompt)
    wordings = [w.strip() for w in d.get("wordings", []) if isinstance(w, str) and w.strip()][:6]
    similar = [k for k in d.get("kinds", []) if isinstance(k, str) and k in CATEGORY_INFO]
    return _emails(d.get("positives"), 10), _emails(d.get("negatives"), 10), wordings, similar


async def draft_documents(llm: Any, label: str, description: str) -> tuple[list[Example], list[Example], list[str], list[str]]:
    """The same as :func:`draft`, for documents."""
    kinds = "\n".join(f"{k}: {v}" for k, v in DOCUMENT_INFO.items())
    prompt = (
        f"Type name: {label}\nWhat counts: {description}\n\n"
        "1. Write the text of 10 documents that clearly match this type and 10 look-alike documents that must NOT match: same "
        "vocabulary, but a different kind of document. Write them as text read from a scan: different layouts, lengths and "
        "industries, a few with small reading mistakes.\n"
        "2. Write 5 different yes/no questions about a document whose answer is yes exactly for this type. Each starts with "
        "'Is' or 'Does'.\n"
        f"3. From these kinds of document, list the ids that are the same as, a part of, or very close to this type:\n{kinds}\n\n"
        'Return {"positives": [{"body":..}], "negatives": [...], "wordings": [..], "kinds": [ids]}.'
    )
    d = await _ask_llm(llm, prompt)
    wordings = [w.strip() for w in d.get("wordings", []) if isinstance(w, str) and w.strip()][:6]
    similar = [k for k in d.get("kinds", []) if isinstance(k, str) and k in DOCUMENT_INFO]
    return _emails(d.get("positives"), 10), _emails(d.get("negatives"), 10), wordings, similar


async def _score(
    examples: Sequence[Example], questions: Sequence[str], tenant_id: Optional[str], document: bool = False
) -> list[list[float]]:
    """scores[email or document][question]: one Decide call per example, a few at a time."""
    qs = {f"q{i}": {"type": "noul", "instructions": q} for i, q in enumerate(questions)}
    gate = asyncio.Semaphore(CONCURRENCY)

    async def one(ex: Example) -> list[float]:
        state = {"document_text": ex[2]} if document else {"subject": ex[0] or "(no subject)", "sender": ex[1], "body": ex[2]}
        async with gate:
            for attempt in range(3):
                try:
                    result = await decide(state, qs, tenant_id=tenant_id, caller="document_category_tune" if document else "email_category_tune")
                    return [result.score(f"q{i}", "noul") or 0.0 for i in range(len(questions))]
                except DecideUnavailable as exc:
                    if exc.reason in {"off", "not_configured"} or attempt == 2:
                        raise
                    await asyncio.sleep(2 * (attempt + 1))
        return [0.0] * len(questions)

    return list(await asyncio.gather(*(one(ex) for ex in examples)))


async def tune(llm: Any, label: str, description: str, tenant_id: Optional[str] = None, kind: str = "email") -> dict[str, Any]:
    """Tune a custom category of emails or documents. Returns question, threshold, excludes and a short report."""
    document = kind == "document"
    bank = DOCUMENT_EXCLUSION_BANK if document else EXCLUSION_BANK
    label, description = label.strip()[:60], description.strip()[:500]
    if not label or len(description) < 10:
        raise TuneError("Give the category a name and describe it in a sentence.")

    try:
        made_pos, made_neg, wordings, similar = await (draft_documents if document else draft)(llm, label, description)
    except Exception as exc:  # the LLM is optional help: tune on the library and the templates alone
        logger.warning("decide_tune_draft_failed", extra={"error_type": type(exc).__name__})
        made_pos, made_neg, wordings, similar = [], [], [], []
    if len(made_pos) < 3:
        raise TuneError("Could not write enough examples for this category. Try again or describe it more clearly.")

    pos = list(made_pos)
    lib = [(c, ("", "", b)) for c, b in DOCUMENTS] if document else [(c, (s, f, b)) for c, s, f, b in LIBRARY]
    neg = [e for _, e in lib] + list(made_neg)
    kind_of: list[Optional[str]] = [c for c, _ in lib] + [None] * len(made_neg)

    questions = (candidate_document_wordings if document else candidate_wordings)(label, description, wordings)
    allq = questions + bank
    try:
        P = await _score(pos, allq, tenant_id, document)
        N = await _score(neg, allq, tenant_id, document)
    except DecideUnavailable as exc:
        raise TuneError(f"EZOFIS Decide is not available ({exc.reason}).") from exc
    nq = len(questions)

    # Library kinds that look like this type are not "not this type" (see WatchFox's tuner).
    own = _words(label)
    k0 = max(range(nq), key=lambda k: _median([r[k] for r in P]) - _median([N[i][k] for i, c in enumerate(kind_of) if c]))
    pm = _median([r[k0] for r in P])
    dropped = list(dict.fromkeys(c for c in similar if c in kind_of))
    for c in sorted({c for c in kind_of if c and c not in dropped}):
        rows_c = [N[i][k0] for i, kc in enumerate(kind_of) if kc == c]
        name = DOCUMENT_INFO.get(c, c) if document else CATEGORY_INFO.get(c, (c, ""))[0]
        if (own & _words(name)) or (_median(rows_c) > 0.5 and _median(rows_c) >= pm):
            dropped.append(c)
    keep = [i for i, c in enumerate(kind_of) if c not in dropped]
    N = [N[i] for i in keep]

    rows = []
    for k in range(nq):
        ps, ns = [r[k] for r in P], [r[k] for r in N]
        t, missed, fa = best_threshold(ps, ns)
        rows.append({"question": questions[k], "auc": round(auc(ps, ns), 3), "threshold": t, "missed": missed, "false_alarms": fa})
    rows.sort(key=lambda r: (-r["auc"], r["missed"] * 3 + r["false_alarms"]))
    top = rows[0]
    k = questions.index(top["question"])
    threshold = top["threshold"]

    fa_idx = [i for i, r in enumerate(N) if r[k] >= threshold]
    excludes: list[dict[str, Any]] = []
    removed: set[int] = set()
    for _ in range(3):
        best = None
        for e, q in enumerate(bank):
            col = nq + e
            for et in (0.4, 0.5, 0.6, 0.7):
                if any(P[i][col] >= et for i in range(len(P)) if P[i][k] >= threshold):
                    continue  # would lose a real catch
                gain = [i for i in fa_idx if i not in removed and N[i][col] >= et]
                if gain and (best is None or len(gain) > len(best[0])):
                    best = (gain, {"question": q, "threshold": et})
        if not best:
            break
        excludes.append(best[1])
        removed.update(best[0])

    missed = sum(1 for r in P if r[k] < threshold)
    left = len([i for i in fa_idx if i not in removed])
    return {
        "label": label,
        "description": description,
        "question": top["question"],
        "threshold": threshold,
        "excludes": excludes,
        "report": {
            "samples": {"should_catch": len(pos), "should_ignore": len(N)},
            "caught": len(pos) - missed,
            "missed": missed,
            "false_alarms_after": left,
            "separation": top["auc"],
        },
    }
