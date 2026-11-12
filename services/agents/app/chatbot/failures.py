"""What the chat says when a step it started fails.

Every failure gets one of four plain replies, never the technical error text:

  fixable     the user can correct something (a required field, a bad value)
  permission  the user may not do this here
  temporary   network, timeout or a service briefly down: safe to retry
  unexpected  anything else: retry once, or the Help Center

Each reply says whether anything was changed and offers the next step as buttons.
"""
from __future__ import annotations

import re

from app.chatbot.help_center import HELP_CENTER_URL

_PERMISSION_RE = re.compile(
    r"\b(401|403|forbidden|unauthori[sz]ed|not allowed|no permission|permission|access denied|"
    r"not permitted)\b",
    re.I,
)
_TEMPORARY_RE = re.compile(
    r"\b(408|429|500|502|503|504|time ?d? ?out|timeout|network|connection|unavailable|"
    r"failed to fetch|try again later|too many requests|econn\w*|socket)\b",
    re.I,
)
_FIXABLE_RE = re.compile(
    r"\b(400|422|required|missing|invalid|please (enter|fill|select)|must be|not valid|"
    r"too (large|big|long)|unsupported|duplicate)\b",
    re.I,
)


def classify(error: str) -> str:
    text = error or ""
    if _PERMISSION_RE.search(text):
        return "permission"
    if _TEMPORARY_RE.search(text):
        return "temporary"
    if _FIXABLE_RE.search(text):
        return "fixable"
    return "unexpected"


def _short(error: str) -> str:
    """A readable hint from the error, without codes, ids or stack details."""
    text = re.sub(r"\b[0-9a-f]{8}-[0-9a-f-]{27,}\b", "", error or "", flags=re.I)
    text = re.sub(r"\s+", " ", re.sub(r"[{}\[\]\"<>]", " ", text)).strip(" .:")
    return text[:160]


def failure_reply(
    what: str,
    error: str,
    *,
    changed: str = "Nothing was saved.",
    can_retry: bool = True,
) -> tuple[str, list[dict]]:
    """(reply, blocks) for a failed step. `what` reads like: index the file."""
    kind = classify(error)
    if kind == "permission":
        reply = (
            f"You don't have permission to {what}. {changed} "
            "Ask your admin for access, or choose something else."
        )
        return reply, [{"type": "paragraph", "text": reply}]
    if kind == "temporary":
        reply = f"I couldn't {what} because of a connection problem. {changed}"
        buttons = [{"label": "Retry"}, {"label": "Cancel"}] if can_retry else [{"label": "Cancel"}]
        return reply, [
            {"type": "paragraph", "text": reply},
            {"type": "choices", "items": buttons},
        ]
    if kind == "fixable":
        hint = _short(error)
        reply = (
            f"I couldn't {what}: {hint}. {changed} Tell me what to change"
            + (", then say Retry." if can_retry else ".")
        )
        blocks: list[dict] = [{"type": "paragraph", "text": reply}]
        if can_retry:
            blocks.append({"type": "choices", "items": [{"label": "Retry"}, {"label": "Cancel"}]})
        return reply, blocks
    reply = (
        f"Something went wrong on our side while trying to {what}. {changed} "
        "You can try again, or check the Help Center."
    )
    blocks = [{"type": "paragraph", "text": reply}]
    if can_retry:
        blocks.append({"type": "choices", "items": [{"label": "Retry"}, {"label": "Cancel"}]})
    blocks.append({"type": "link", "label": "Open Help Center", "url": HELP_CENTER_URL})
    return reply, blocks
