"""Manual and Auto mode for the chat's multi-step tasks.

Manual (the default): the chat asks before each step of an upload, a workflow
start, a report or a dashboard, and waits for the user's yes.

Auto: the chat runs those steps on its own and reports the result. It still
stops when it can't go on without the user: a required value is missing, a
name matches nothing, or a step failed. Creating a user always asks first,
because it gives someone access.

The web app sends the mode with each message (its Manual / Auto switch). The
user can also switch by typing ("just do it", "ask me first"); the chat then
returns the new mode so the switch follows.
"""
from __future__ import annotations

import re
from typing import Any

AUTO = "auto"
MANUAL = "manual"

# Actions that run straight away in Auto mode. Anything not listed (creating a user)
# keeps its Confirm button.
AUTO_CONFIRM_TOOLS = frozenset(
    {
        "chatbot_upload_repository_file",
        "chatbot_start_workflow",
        "chatbot_start_ticket_with_attachments",
    }
)

_AUTO_RE = re.compile(
    r"\b(?:"
    r"just do it|just go ahead|go ahead and do (?:it|everything)|do (?:it all|everything)|"
    r"complete (?:it|everything) (?:yourself|for me|without)|finish it (?:yourself|for me)|"
    r"(?:do not|don'?t|dont|no need to|never|stop) (?:ask|asking|confirm|confirming|check with)(?: me)?|"
    r"without (?:asking|confirm(?:ing|ation)?|my confirmation|checking)|"
    r"no (?:need for )?confirmation|no questions|"
    r"(?:switch|turn|go|change|set)(?: it)?(?: on| to| into)? auto(?:matic)?(?: mode)?|"
    r"auto(?:matic)? mode(?: on)?|(?:do|run|finish|complete) (?:it|everything|this|all) automatically"
    r")\b",
    re.I,
)

_MANUAL_RE = re.compile(
    r"\b(?:"
    r"ask me (?:first|before|each|every|at each|on each|for (?:each|every)|again)|"
    r"(?:check|confirm) with me|ask (?:for )?(?:my )?confirmation|ask before|"
    r"step by step|one step at a time|let me (?:check|confirm|review) (?:first|each step|every step)|"
    r"wait for me|"
    r"(?:switch|turn|go|change|set)(?: it)?(?: back)?(?: on| to| into)? manual(?: mode)?|"
    r"manual mode(?: on)?|stop auto(?: mode)?|turn off auto(?: mode)?|auto mode off"
    r")\b",
    re.I,
)

# What is left of "switch to auto mode please" once the switch words are gone: nothing to do.
_FILLER_RE = re.compile(
    r"\b(?:please|pls|ok|okay|now|from now on|then|and|so|just|mode|the|it|you|can|could|"
    r"will|would|i want|want|me|for|all|steps?|yes|yeah|sure|thanks|thank you|on|off|to|do|go|ahead)\b",
    re.I,
)


def normalize(value: Any) -> str:
    text = str(value or "").strip().lower()
    return text if text in (AUTO, MANUAL) else ""


def mode_from_text(text: str) -> str:
    """'auto' or 'manual' when the message switches the mode; '' otherwise."""
    text = text or ""
    if _MANUAL_RE.search(text):
        return MANUAL
    if _AUTO_RE.search(text):
        return AUTO
    return ""


def only_switch(text: str) -> bool:
    """True when the message does nothing but switch the mode ("switch to auto mode")."""
    rest = _MANUAL_RE.sub(" ", text or "")
    rest = _AUTO_RE.sub(" ", rest)
    rest = _FILLER_RE.sub(" ", rest)
    return not re.sub(r"[^a-z0-9]+", "", rest.lower())


def resolve(text: str, sent: Any, stored: Any) -> tuple[str, bool]:
    """(mode, typed) — typed is True when the user switched by typing in this message."""
    typed = mode_from_text(text)
    if typed:
        return typed, True
    return normalize(sent) or normalize(stored) or MANUAL, False


def switched_reply(mode: str) -> str:
    if mode == AUTO:
        return (
            "Auto mode is on. For uploads, starting workflows, reports and dashboards I'll do "
            "every step myself and tell you the result. I'll only stop if something required "
            "is missing. Say ask me first to go back to Manual mode."
        )
    return (
        "Manual mode is on. I'll ask you before each step and wait for your yes. "
        "Say just do it to switch to Auto mode."
    )
