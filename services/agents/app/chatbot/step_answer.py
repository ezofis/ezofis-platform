"""Which offered option the user's answer means, read by the model.

When a step offers buttons (Open the screen / Cancel), a click sends the button's
exact text, so that is matched directly. Anything typed instead ("I'll pick one
of the samples", "i dont have it") is read by the model, not by keyword lists.
"""
from __future__ import annotations

import json
import logging
import re
from typing import Optional

from app.chatbot.search_plan import KEYWORD_PRESET_ID, _parse_json_object
from app.llm.adapter import LLMAdapter
from app.llm.model_presets import resolve_preset_overrides

logger = logging.getLogger("orchestrator.chatbot.step_answer")

_SYSTEM = (
    "The EZOFIS assistant asked the user a question and offered some options. Decide which "
    "option the user's reply means, in any wording or spelling. Reply with ONLY JSON, no "
    'markdown: {"option": "<one of options, exactly as given>"} or {"option": null} when the '
    "reply means none of them (a different question or request)."
)


def _norm(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


async def choose_option(
    llm: LLMAdapter, *, question: str, options: list[str], message: str
) -> Optional[str]:
    """The option the reply means, or None."""
    wanted = _norm(message)
    for option in options:
        if _norm(option) == wanted:
            return option
    payload = {"question": question, "options": options, "reply": message}
    overrides = resolve_preset_overrides(KEYWORD_PRESET_ID) or {}
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": _SYSTEM},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ],
            **overrides,
        )
    except Exception:
        logger.warning("chatbot_step_answer_failed")
        return None
    data = _parse_json_object(str(result.get("content") or "")) or {}
    picked = str(data.get("option") or "").strip()
    return next((o for o in options if _norm(o) == _norm(picked)), None)
