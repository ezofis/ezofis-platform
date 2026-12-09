"""Passwords, keys and tokens typed into EZOFIS AI are removed before the message is stored or sent to a model."""

from __future__ import annotations

import re

REPLACEMENT = "[removed]"

# A secret word followed by "is", "=" or ":" and a value: "my password is Abc123", "api_key: xyz".
_LABELLED = re.compile(
    r"(?i)\b(password|passwd|pwd|passcode|pin|secret|client[ _-]?secret|api[ _-]?key|access[ _-]?key|token|app[ _-]?password)"
    r"(\s*(?:is|was|=|:)\s*)(\"[^\"]+\"|'[^']+'|\S+)"
)
_PATTERNS = [
    re.compile(r"\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}"),  # JWT
    re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{16,}"),
    re.compile(r"\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b"),  # OpenAI-style keys
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),  # AWS access key id
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b"),  # GitHub tokens
    re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}\b"),  # Slack tokens
]


def redact(message: str) -> tuple[str, bool]:
    """The message with secrets replaced, and whether any were found."""
    found = False

    def _labelled(m: re.Match) -> str:
        nonlocal found
        found = True
        return f"{m.group(1)}{m.group(2)}{REPLACEMENT}"

    text = _LABELLED.sub(_labelled, message or "")
    for pattern in _PATTERNS:
        text, n = pattern.subn(REPLACEMENT, text)
        found = found or n > 0
    return text, found


SAFETY_REPLY = {
    "type": "text",
    "text": "For safety, please don't share passwords or keys here. I removed it. Use the Connect button to connect a mailbox or an app.",
}
