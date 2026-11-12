"""Request numbers are never shown in the chat.

Last check on every chat answer: the reply, every block (paragraphs, bullets,
cards, buttons) and the conversation text lose any request number they still
contain. A number counts as a request number when the answer's own data says so
(a hit's or ticket's requestNo) or when it looks like the default REQ-12 form.
Cards for a ticket are titled by their workflow instead ("Accounts Payable request").

The ids inside a card (used to open it) stay; they are never displayed.
"""
from __future__ import annotations

import re
from typing import Any, Iterable

_DEFAULT_RE = re.compile(r"\bREQ[-_ ]?\d+\b", re.I)
_TEXT_KEYS = ("text", "title", "subtitle", "description", "label")


def _numbers_in(value: Any, out: set[str]) -> None:
    """Every requestNo / request_no value anywhere in the answer's data."""
    if isinstance(value, dict):
        for key, item in value.items():
            if key in ("requestNo", "request_no", "RequestNo") and isinstance(item, (str, int)):
                text = str(item).strip()
                # Only real request numbers (with letters, like AP-0012): a bare "12" would
                # also take "12 rows" out of a sentence.
                if len(text) >= 3 and re.search(r"[A-Za-z]", text) and re.search(r"\d", text):
                    out.add(text)
            else:
                _numbers_in(item, out)
    elif isinstance(value, list):
        for item in value:
            _numbers_in(item, out)


def _pattern(numbers: Iterable[str]) -> re.Pattern:
    parts = sorted({re.escape(n) for n in numbers if n}, key=len, reverse=True)
    parts.append(_DEFAULT_RE.pattern)
    return re.compile(r"(?<![\w-])(?:" + "|".join(parts) + r")(?![\w-])", re.I)


def _clean(text: str, pattern: re.Pattern) -> str:
    if not text or not pattern.search(text):
        return text
    out = pattern.sub("the request", text)
    out = re.sub(r"\bthe request\s*\(\s*the request\s*\)", "the request", out)
    out = re.sub(r"(?:the request)(?:\s*,\s*the request)+", "these requests", out)
    # "the request" that starts a sentence gets a capital letter.
    out = re.sub(r"(^|[.!?]\s+)the request", lambda m: m.group(1) + "The request", out)
    out = re.sub(r"\bthe the request\b", "the request", out, flags=re.I)
    return re.sub(r"[ \t]{2,}", " ", out).strip()


def _card_title(card: dict, pattern: re.Pattern) -> str:
    title = str(card.get("title") or "")
    if not pattern.fullmatch(title.strip() or "-"):
        return _clean(title, pattern)
    id_obj = card.get("id") if isinstance(card.get("id"), dict) else {}
    workflow = str(id_obj.get("workflowName") or card.get("workflowName") or "").strip()
    return f"{workflow} request" if workflow else "Request"


def _clean_block(block: Any, pattern: re.Pattern) -> Any:
    if isinstance(block, str):
        return _clean(block, pattern)
    if not isinstance(block, dict):
        return block
    out = dict(block)
    if "title" in out and isinstance(out.get("title"), str) and isinstance(out.get("id"), dict):
        out["title"] = _card_title(out, pattern)
    for key in _TEXT_KEYS:
        if isinstance(out.get(key), str):
            out[key] = _clean(out[key], pattern)
    if isinstance(out.get("items"), list):
        out["items"] = [_clean_block(item, pattern) for item in out["items"]]
    return out


def hide_request_numbers(packed: dict, known: Iterable[str] = ()) -> dict:
    """The answer with every request number taken out of what the user sees."""
    if not isinstance(packed, dict):
        return packed
    result = packed.get("chatbot_result") if isinstance(packed.get("chatbot_result"), dict) else {}
    numbers: set[str] = {str(n).strip() for n in known if str(n or "").strip()}
    _numbers_in(result, numbers)
    pattern = _pattern(numbers)
    if isinstance(packed.get("reply"), str):
        packed["reply"] = _clean(packed["reply"], pattern)
    text = result.get("text") if isinstance(result.get("text"), dict) else None
    if text and isinstance(text.get("blocks"), list):
        text["blocks"] = [_clean_block(b, pattern) for b in text["blocks"]]
    for turn in result.get("conversation") or []:
        if isinstance(turn, dict) and turn.get("role") == "assistant" and isinstance(turn.get("content"), str):
            turn["content"] = _clean(turn["content"], pattern)
    return packed
