"""Shared reply rules (grounding, not-found, tone) for every chatbot answer.

The data answers (records) already follow skills/chatbot/rules. The other answers
(finding a file, answering about a file, small talk) add the same kind of rules from
skills/chatbot-replies, so every reply sounds the same and never guesses.
Edit those .mdc files to change the rules; restart the agents container to apply.
If the files are missing, the prompt is used unchanged.
"""
from __future__ import annotations

import logging

logger = logging.getLogger("orchestrator.chatbot.shared_rules")


def with_shared_rules(system: str) -> str:
    """The prompt followed by the shared reply rules (or unchanged when they can't be read)."""
    try:
        from app.agent_skills.loader import get_skill

        rules = get_skill("chatbot-replies").system_prompt.strip()
    except Exception:
        logger.info("chatbot_shared_rules_missing")
        return system
    return f"{system}\n\n{rules}" if rules else system
