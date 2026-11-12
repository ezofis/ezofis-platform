"""Count questions: what the message asks for, worked out in code (no LLM, no DB).

The router says a message is a count and names the workflow, stage, supplier or
repository. This module reads the rest from the words: a period (this month,
last week, in October 2026), "pending with me", and filters the chat can't
apply yet (amounts, approved/rejected). A count it can't do exactly gets an
honest reply, never a total that ignores what was asked.
"""
from __future__ import annotations

import calendar
import re
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Optional

_MONTHS = {name.lower(): i for i, name in enumerate(calendar.month_name) if name}
_MONTHS.update({name.lower(): i for i, name in enumerate(calendar.month_abbr) if name})

_PENDING_ME_RE = re.compile(
    r"\b(pending|waiting|assigned|open)\b[^.?!]{0,20}\b(with|for|to|on)\s+me\b|"
    r"\bmy\s+(inbox|tasks?|pending|queue)\b|\bin\s+my\s+inbox\b",
    re.I,
)
_AMOUNT_RE = re.compile(
    r"\b(above|below|over|under|more than|less than|greater than|higher than|lower than|"
    r"at least|at most|between)\s+[$€£₹]?\s*\d",
    re.I,
)
_STATUS_RE = re.compile(r"\b(approved|rejected|declined|on hold|overdue|paid|unpaid)\b", re.I)


@dataclass(frozen=True)
class Period:
    label: str
    start: date
    end: date  # inclusive

    def iso(self) -> tuple[str, str]:
        return self.start.isoformat(), (self.end + timedelta(days=1)).isoformat()


def _month(year: int, month: int, label: str) -> Period:
    last = calendar.monthrange(year, month)[1]
    return Period(label, date(year, month, 1), date(year, month, last))


def parse_period(text: str, today: Optional[date] = None) -> Optional[Period]:
    """The period a count question names, if any."""
    t = " ".join((text or "").lower().split())
    today = today or date.today()
    if re.search(r"\btoday\b", t):
        return Period("today", today, today)
    if re.search(r"\byesterday\b", t):
        y = today - timedelta(days=1)
        return Period("yesterday", y, y)
    if re.search(r"\b(this|current)\s+week\b", t):
        start = today - timedelta(days=today.weekday())
        return Period("this week", start, today)
    if re.search(r"\b(last|previous|past)\s+week\b", t):
        start = today - timedelta(days=today.weekday() + 7)
        return Period("last week", start, start + timedelta(days=6))
    if re.search(r"\b(this|current)\s+month\b", t):
        return Period("this month", today.replace(day=1), today)
    if re.search(r"\b(last|previous|past)\s+month\b", t):
        first = today.replace(day=1) - timedelta(days=1)
        return _month(first.year, first.month, "last month")
    if re.search(r"\b(this|current)\s+year\b", t):
        return Period("this year", date(today.year, 1, 1), today)
    if re.search(r"\b(last|previous|past)\s+year\b", t):
        return Period("last year", date(today.year - 1, 1, 1), date(today.year - 1, 12, 31))
    m = re.search(r"\b(?:in|during|for|of)?\s*([a-z]{3,9})\s+(\d{4})\b", t)
    if m and m.group(1) in _MONTHS:
        month, year = _MONTHS[m.group(1)], int(m.group(2))
        return _month(year, month, f"{calendar.month_name[month]} {year}")
    m = re.search(r"\b(?:in|during)\s+([a-z]{3,9})\b", t)
    if m and m.group(1) in _MONTHS:
        month = _MONTHS[m.group(1)]
        year = today.year if month <= today.month else today.year - 1
        return _month(year, month, f"{calendar.month_name[month]} {year}")
    return None


def asks_pending_with_me(text: str) -> bool:
    return bool(_PENDING_ME_RE.search(text or ""))


def unsupported_filter(text: str) -> str:
    """'amount' or 'status' when the count asks for a filter the chat can't apply yet."""
    if _AMOUNT_RE.search(text or ""):
        return "amount"
    if _STATUS_RE.search(text or ""):
        return "status"
    return ""


def merge_stages(stages: list[dict]) -> list[dict]:
    """Stages with the same name (two Verifier steps) counted together, in design order."""
    merged: dict[str, dict] = {}
    for stage in stages:
        if not isinstance(stage, dict):
            continue
        name = str(stage.get("name") or "").strip()
        if not name:
            continue
        key = name.lower()
        if key in merged:
            merged[key]["count"] += int(stage.get("count") or 0)
        else:
            merged[key] = {"name": name, "count": int(stage.get("count") or 0)}
    return list(merged.values())


def cannot_count_reply(kind: str, what: str) -> str:
    """Honest reply for a count the chat can't do exactly yet."""
    reason = {
        "amount": "by amount",
        "status": "by approval status",
        "period": "by date",
    }.get(kind, "that way")
    return (
        f"I can't count {what} {reason} yet, so I won't guess. I can count tickets per workflow "
        "and stage, your inbox, files in a repository (also by date), and files per supplier."
    )
