"""Answers for the Chatbot's conversation routes.

- answer_about_document: a question about the active document, answered only
  from its fields and text (fetched fresh by the agent).
- chat_reply: greetings and general business questions with no tenant data.

Both send the recent history so "it" and "that one" resolve.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date
from typing import Any, Optional

from app.chatbot.shared_rules import with_shared_rules
from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot.document_qa")

CONTENT_BUDGET_CHARS = 12000
_PART_CHARS = 1500
_HISTORY_TURNS = 10
_HISTORY_CHARS = 1000
_WORD_RE = re.compile(r"[a-z0-9]{3,}")

_DOCUMENT_SYSTEM = (
    "You answer questions about one EZOFIS document for a business user. "
    "Use only the document fields and content provided. If the answer is not there, "
    "say you could not find it in this document. Never invent values, dates, names or ids. "
    "Never mention request numbers, ticket numbers or internal ids. "
    "Answer the question directly; do not repeat the file name in every answer. "
    "Say things in plain business words: never quote raw field names (such as is_verified, "
    "matched_status or other snake_case or camelCase keys) or values like True/False/null. "
    "Status questions (is it matched, verified, approved, paid) are answered from those fields "
    "in plain words, for example: It hasn't been matched or verified yet. "
    "Keep answers short: one to four sentences, or a short list. Plain text only: "
    "no markdown, no ** bold, no headings, no tables."
)

_CHAT_SYSTEM = (
    "You are the EZOFIS Chatbot. EZOFIS is a platform for documents, repositories, forms and "
    "approval workflows. Answer greetings, thanks and general questions about business "
    "documents, accounts payable, workflows and how to use this bot, briefly and in plain text. "
    "You can tell users that you can find their documents and tickets, answer questions about a "
    "document you found, and propose actions (start a workflow, upload a file, open a ticket, "
    "create a user) that run only after they confirm. Do not claim you searched anything and "
    "do not invent company data. Answer the question and stop: never add notes about what you "
    "cannot do. For goodbyes, say goodbye warmly. For topics unrelated to work, such as weather, "
    "sports, jokes or writing code, politely say you can only help with EZOFIS work."
)

FALLBACK_ERROR_REPLY = "Sorry, I couldn't process that. Please try again."

_INSIGHT_SYSTEM = (
    "You give a business user a simple insight about one document they attached. "
    "Write exactly three bullet points, each starting with '- ' and under 20 words: "
    "1) what the document is and who it is from or for; "
    "2) the key figures (main amount with currency, key dates such as invoice or due date); "
    "3) one thing to check or act on, not more details: for example how many days until it is "
    "due (or that it is overdue) using today, a missing PO or approval, an unusual value, or a "
    "mismatch. Use only facts from the document and today; never guess. Write dates like "
    "18 Oct 2026. No intro, no headings, no closing question, no markdown other than the "
    "'- ' bullets."
)


async def attachment_insight(
    llm: LLMAdapter,
    *,
    document_name: str,
    document_type: str,
    summary: str,
    key_facts: list[Any],
    text: str,
) -> tuple[list[str], Optional[dict]]:
    """Three short insight points about an attached file. Empty list when it can't be done."""
    payload = {
        "today": date.today().strftime("%d %b %Y"),
        "document_name": document_name,
        "document_type": document_type,
        "summary": summary[:1500],
        "key_facts": [str(f)[:200] for f in (key_facts or [])][:12],
        "text": (text or "")[:4000],
    }
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": _INSIGHT_SYSTEM},
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_attachment_insight_failed")
        return [], None
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    points = [
        re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", line).replace("**", "").strip()
        for line in str(result.get("content") or "").splitlines()
    ]
    return [p for p in points if p][:3], usage


def _words(text: str) -> set[str]:
    return set(_WORD_RE.findall((text or "").lower()))


def _split_parts(text: str) -> list[str]:
    parts: list[str] = []
    current = ""
    for paragraph in re.split(r"\n\s*\n", text or ""):
        paragraph = paragraph.strip()
        if not paragraph:
            continue
        while len(paragraph) > _PART_CHARS:
            if current:
                parts.append(current)
                current = ""
            parts.append(paragraph[:_PART_CHARS])
            paragraph = paragraph[_PART_CHARS:]
        if current and len(current) + len(paragraph) + 2 > _PART_CHARS:
            parts.append(current)
            current = paragraph
        else:
            current = f"{current}\n\n{paragraph}" if current else paragraph
    if current:
        parts.append(current)
    return parts


def pick_relevant_parts(
    *, text: str, chunks: list[str], question: str, budget: int = CONTENT_BUDGET_CHARS
) -> str:
    """Whole content when it fits; otherwise the parts that best match the question.

    The first part is always kept (it usually holds the header), and the
    chosen parts keep their original order.
    """
    parts = _split_parts(text) if (text or "").strip() else [c.strip() for c in chunks if c and c.strip()]
    if not parts:
        return ""
    if sum(len(p) for p in parts) <= budget:
        return "\n\n".join(parts)
    wanted = _words(question)
    scored = sorted(
        range(1, len(parts)),
        key=lambda i: (-len(wanted & _words(parts[i])), i),
    )
    keep = [0]
    used = len(parts[0])
    for index in scored:
        if used + len(parts[index]) > budget:
            continue
        keep.append(index)
        used += len(parts[index])
    return "\n\n".join(parts[i] for i in sorted(keep))


def _history_messages(history: list[dict[str, str]]) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for item in (history or [])[-_HISTORY_TURNS:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role") or "").strip()
        content = str(item.get("content") or "").strip()
        if role in {"user", "assistant"} and content:
            out.append({"role": role, "content": content[:_HISTORY_CHARS]})
    return out


async def answer_about_document(
    llm: LLMAdapter,
    *,
    question: str,
    history: list[dict[str, str]],
    document_name: str,
    fields: dict[str, Any],
    text: str,
    chunks: list[str],
) -> tuple[str, Optional[dict]]:
    content = pick_relevant_parts(text=text, chunks=chunks, question=question)
    payload = {
        "document_name": document_name,
        "fields": fields,
        "content": content,
        "question": question,
    }
    messages = [
        {"role": "system", "content": with_shared_rules(_DOCUMENT_SYSTEM)},
        *_history_messages(history),
        {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
    ]
    try:
        result = await llm.chat_completion(messages)
    except Exception:
        logger.warning("chatbot_document_answer_failed")
        return FALLBACK_ERROR_REPLY, None
    reply = str(result.get("content") or "").strip() or FALLBACK_ERROR_REPLY
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    return reply, usage


async def chat_reply(
    llm: LLMAdapter, *, message: str, history: list[dict[str, str]]
) -> tuple[str, Optional[dict]]:
    messages = [
        {"role": "system", "content": with_shared_rules(_CHAT_SYSTEM)},
        *_history_messages(history),
        {"role": "user", "content": message},
    ]
    try:
        result = await llm.chat_completion(messages)
    except Exception:
        logger.warning("chatbot_chat_reply_failed")
        return FALLBACK_ERROR_REPLY, None
    reply = str(result.get("content") or "").strip() or FALLBACK_ERROR_REPLY
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    return reply, usage
