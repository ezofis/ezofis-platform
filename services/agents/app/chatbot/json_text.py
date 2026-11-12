"""Turn JSON stored in a file field (for example the AI summary) into plain text.

Some files keep the AI summary as a JSON string in a field or in the description.
The chat must never show that raw JSON: cards show the summary sentence, and the
reply gets the useful values (amount, date, supplier) as separate fields.
"""

from __future__ import annotations

import json
import re
from typing import Any

# Keys that are about the AI run itself, not about the file.
_SKIP_KEYS = frozenset(
    {
        "confidence_score",
        "confidence",
        "document_language",
        "language",
        "model",
        "version",
        "schema_version",
        "tokens",
        "usage",
    }
)
_SUMMARY_KEYS = ("document_summary", "summary", "description", "document_title", "title")
_SUMMARY_RE = re.compile(r'"(?:document_summary|summary)"\s*:\s*"((?:[^"\\]|\\.)*)', re.S)
_TITLE_RE = re.compile(r'"(?:document_title|title)"\s*:\s*"((?:[^"\\]|\\.)*)"', re.S)


def looks_like_json(value: Any) -> bool:
    text = str(value or "").lstrip()
    return text.startswith("{") or text.startswith("[{")


def parse_json(value: Any) -> Any:
    """The parsed JSON, or None when it isn't valid JSON (for example cut off)."""
    if not looks_like_json(value):
        return None
    try:
        return json.loads(str(value).strip())
    except (TypeError, ValueError):
        return None


def _unescape(text: str) -> str:
    try:
        return json.loads(f'"{text}"')
    except ValueError:
        return text.replace('\\"', '"').replace("\\n", " ")


def readable_text(value: Any, limit: int = 300) -> str:
    """Plain text for a card or a snippet. JSON becomes its summary sentence; other text stays."""
    text = str(value or "").strip()
    if not looks_like_json(text):
        return text
    data = parse_json(text)
    if isinstance(data, list) and data and isinstance(data[0], dict):
        data = data[0]
    summary = ""
    if isinstance(data, dict):
        for key in _SUMMARY_KEYS:
            if isinstance(data.get(key), str) and data[key].strip():
                summary = data[key].strip()
                break
    else:
        # Cut-off JSON: pull the summary (or the title) out by pattern.
        match = _SUMMARY_RE.search(text) or _TITLE_RE.search(text)
        if match:
            summary = _unescape(match.group(1)).strip()
            if text.endswith("...") and not summary.endswith("..."):
                summary = summary.rstrip() + "..."
    if len(summary) > limit:
        summary = summary[: limit - 3].rstrip() + "..."
    return summary


def _label(key: str) -> str:
    return re.sub(r"\s+", " ", str(key).replace("_", " ")).strip().title()


def flatten_fields(key: str, value: Any, limit: int = 25) -> dict[str, str]:
    """One field whose value is JSON -> its useful values as separate fields.

    A plain value is returned as it is. Nested objects one level deep are included
    (for example {"fields": {"invoice_amount": ...}}); lists of plain values are joined.
    """
    data = parse_json(value)
    if isinstance(data, list) and data and isinstance(data[0], dict):
        data = data[0]
    if not isinstance(data, dict):
        text = readable_text(value, limit=200) if looks_like_json(value) else str(value).strip()[:200]
        return {str(key): text} if text else {}
    out: dict[str, str] = {}

    def add(name: str, item: Any) -> None:
        if len(out) >= limit or name.lower() in _SKIP_KEYS:
            return
        if isinstance(item, bool) or item is None:
            return
        if isinstance(item, (int, float)):
            out[_label(name)] = str(item)
        elif isinstance(item, str) and item.strip():
            out[_label(name)] = item.strip()[:300]
        elif isinstance(item, list):
            plain = [str(x).strip() for x in item if isinstance(x, (str, int, float)) and str(x).strip()]
            if plain:
                out[_label(name)] = ", ".join(plain)[:300]

    for name, item in data.items():
        if isinstance(item, dict):
            for sub_name, sub_item in item.items():
                if isinstance(sub_item, dict):
                    # {"invoice_amount": {"value": "4,500.00"}} -> the value.
                    sub_item = sub_item.get("value") if "value" in sub_item else None
                add(str(sub_name), sub_item)
        else:
            add(str(name), item)
    return out
