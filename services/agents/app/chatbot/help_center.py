"""Help questions go to the EZOFIS Help Center: one short reply and a button.

The chat does not answer how-to questions itself. The web chat draws the
`link` block as a button that opens the Help Center in a new tab.
"""
from __future__ import annotations

import os

HELP_CENTER_URL = (os.getenv("CHATBOT_HELP_URL") or "https://help.ezofis.com").strip().rstrip("/")

HELP_CENTER_REPLY = "You can find step-by-step guides for this in the EZOFIS Help Center."


def help_center_blocks() -> list[dict]:
    return [
        {"type": "paragraph", "text": HELP_CENTER_REPLY},
        {"type": "link", "label": "Open Help Center", "url": HELP_CENTER_URL},
    ]
