"""Which of the user's categories does a document (or a form entry) belong to? Used by the workflow's Classification step.

Each category is one yes/no question for EZOFIS Decide, with its own threshold and optional "not this one" questions. The answer is

* ``matched``: one category clearly fits;
* ``other``: Decide read the text and no category fits;
* ``unsure``: no readable text, a near miss, two categories that fit almost equally, or a question left unanswered.

Decide being off or down is not an outcome: :class:`DecideUnavailable` goes to the caller, which retries and then uses its Unsure
route. No other AI is asked instead.
"""
from __future__ import annotations

import asyncio
from typing import Any, Mapping, Optional, Sequence

from app.config import get_settings
from app.integrations.decide import MAX_QUESTIONS, DecideInputError, decide

MAX_CATEGORIES = 20
MAX_EXCLUDES = 3
DEFAULT_THRESHOLD = 0.5
NEAR_MISS = 0.1  # this close under the threshold: a person should look
TIE = 0.05  # two fits closer than this: a person should choose

# Built-in categories: only the id is needed. The invoice question and threshold are the ones of the invoice classifier.
PRESETS: dict[str, str] = {
    "invoice": "Is this document an invoice or bill asking for payment?",
    "enquiry": "Is the sender asking about products, services, prices or a quote?",
    "purchase_order": "Is this document a purchase order from a buyer ordering goods or services?",
    "receipt": "Is this document a receipt or proof that a payment was made?",
    "contract": "Is this document a contract or agreement between parties?",
    "resume": "Is this document a resume or CV of a person looking for a job?",
    "claim": "Is this document a claim or complaint asking for a refund, replacement or compensation?",
}


def default_question(label: str, description: str) -> str:
    about = (description.strip() or label.strip()).rstrip(".")
    return f"Is this document about: {about}?"


def _threshold(value: Any, default: float) -> float:
    if value is None:
        return default
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not 0 < value <= 1:
        raise DecideInputError("a threshold must be a number above 0 and at most 1")
    return float(value)


def _prepare(categories: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    if not categories:
        raise DecideInputError("at least one category is needed")
    if len(categories) > MAX_CATEGORIES:
        raise DecideInputError(f"at most {MAX_CATEGORIES} categories")
    out: list[dict[str, Any]] = []
    for c in categories:
        cid, label = str(c.get("id") or "").strip(), str(c.get("label") or "").strip()
        if not cid or not label:
            raise DecideInputError("every category needs an id and a label")
        if any(o["id"] == cid for o in out):
            raise DecideInputError("category ids must be different")
        default = float(get_settings().decide_invoice_threshold) if cid == "invoice" else DEFAULT_THRESHOLD
        question = str(c.get("question") or "").strip() or PRESETS.get(cid) or default_question(label, str(c.get("description") or ""))
        excludes = [(str(x.get("question") or "").strip(), _threshold(x.get("threshold"), 0.6)) for x in (c.get("excludes") or [])]
        out.append({"id": cid, "label": label, "question": question, "threshold": _threshold(c.get("threshold"), default),
                    "excludes": [x for x in excludes if x[0]][:MAX_EXCLUDES]})
    return out


def _form_text(fields: Optional[Sequence[Mapping[str, Any]]]) -> str:
    """The form answers as "Label: answer" lines; empty answers are left out."""
    lines = ((str(f.get("label") or "").strip(), str(f.get("value") if f.get("value") is not None else "").strip()) for f in fields or [])
    return "\n".join(f"{label}: {value}" if label else value for label, value in lines if value)


def _pick(categories: Sequence[Mapping[str, Any]], scores: Mapping[str, float]) -> tuple[str, Optional[dict[str, Any]], str]:
    """(outcome, category, reason) from the scores ("c0" for the first category, "c0x1" for its second exclusion)."""
    fits: list[tuple[float, dict[str, Any]]] = []
    near = missing = False
    for i, c in enumerate(categories):
        score = scores.get(f"c{i}")
        if score is None:
            missing = True
            continue
        if any((scores.get(f"c{i}x{j}") or 0.0) >= t for j, (_, t) in enumerate(c["excludes"])):
            continue
        t = c["threshold"]
        if score >= t:
            fits.append(((score - t) / (1 - t) if t < 1 else 1.0, c))
        elif score >= t - NEAR_MISS:
            near = True
    fits.sort(key=lambda f: -f[0])
    if len(fits) > 1 and fits[0][0] - fits[1][0] < TIE:
        return "unsure", None, "tie"
    if fits:
        return "matched", fits[0][1], "matched"
    if missing:
        return "unsure", None, "no_score"
    return ("unsure", None, "near_miss") if near else ("other", None, "no_match")


async def classify(
    categories: Sequence[Mapping[str, Any]],
    *,
    document_text: Optional[str] = None,
    form_fields: Optional[Sequence[Mapping[str, Any]]] = None,
    tenant_id: Optional[str] = None,
) -> dict[str, Any]:
    """Classify one ticket. Raises DecideInputError for wrong categories and DecideUnavailable when Decide cannot answer."""
    cats = _prepare(categories)
    state = {k: v for k, v in {"document_text": (document_text or "").strip(), "form_fields": _form_text(form_fields)}.items() if v}
    if not state:
        return {"outcome": "unsure", "category": None, "reason": "no_text", "scores": {}, "truncated": []}

    # A category's own question and its exclusions stay in one call; a call takes at most MAX_QUESTIONS.
    calls: list[dict[str, Any]] = [{}]
    for i, c in enumerate(cats):
        questions = {f"c{i}": c["question"], **{f"c{i}x{j}": q for j, (q, _) in enumerate(c["excludes"])}}
        if len(calls[-1]) + len(questions) > MAX_QUESTIONS:
            calls.append({})
        calls[-1].update({name: {"type": "noul", "instructions": q} for name, q in questions.items()})
    results = await asyncio.gather(*(decide(state, q, tenant_id=tenant_id, caller="workflow_classification") for q in calls))

    scores = {name: s for r in results for name in r.answers if (s := r.score(name, "noul")) is not None}
    outcome, chosen, reason = _pick(cats, scores)
    return {
        "outcome": outcome,
        "category": {"id": chosen["id"], "label": chosen["label"]} if chosen else None,
        "reason": reason,
        "scores": {c["id"]: round(scores[f"c{i}"], 3) for i, c in enumerate(cats) if f"c{i}" in scores},
        "truncated": results[0].truncated,
    }
