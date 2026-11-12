"""How-to answers for the Chatbot, only from the help articles in skills/chatbot-help/.

Articles cover the AI agents. A question no article answers gets the support
contact instead, so the model never invents steps or menu paths.
"""
from __future__ import annotations

import json
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from app.llm.adapter import LLMAdapter

logger = logging.getLogger("orchestrator.chatbot.help_articles")

SUPPORT_EMAIL = os.getenv("CHATBOT_SUPPORT_EMAIL", "support@ezofis.com").strip() or "support@ezofis.com"
NO_GUIDE_TOKEN = "NO_GUIDE"

_FOLDER = "chatbot-help"
_ROOTS = (
    Path(__file__).resolve().parents[2] / "skills",  # agents/skills (Docker /app/skills)
    Path(__file__).resolve().parents[1] / "skills",  # app/skills when only ./app is mounted
)
_ALL_ARTICLES_CHARS = 14000
_TOP_ARTICLES = 5
_HISTORY_TURNS = 6
_WORD_RE = re.compile(r"[a-z0-9]{3,}")

_SYSTEM = (
    "You are the EZOFIS AI Assistant answering a how-to question. "
    "Use only the help articles provided. If they do not answer the question, reply with "
    f"exactly {NO_GUIDE_TOKEN} and nothing else. Do not use outside knowledge, and never "
    "invent menu names, buttons, steps or features. "
    "Answer in plain text, briefly: one or two sentences, or short numbered steps. "
    "No markdown, no ** bold, no headings. Do not mention the articles themselves."
)


@dataclass(frozen=True)
class HelpArticle:
    name: str
    title: str
    keywords: str
    body: str


_cache: dict[str, tuple[float, list[HelpArticle]]] = {}


def _help_dir() -> Optional[Path]:
    for root in _ROOTS:
        folder = root / _FOLDER
        if folder.is_dir():
            return folder
    return None


def _parse(path: Path) -> Optional[HelpArticle]:
    text = path.read_text(encoding="utf-8")
    title, keywords, body = path.stem, "", text
    if text.startswith("---"):
        _, _, rest = text.partition("---")
        header, _, body = rest.partition("---")
        for line in header.splitlines():
            key, _, value = line.partition(":")
            if key.strip().lower() == "title":
                title = value.strip()
            elif key.strip().lower() == "keywords":
                keywords = value.strip()
    body = body.strip()
    if not body:
        return None
    return HelpArticle(name=path.stem, title=title, keywords=keywords, body=body)


def load_articles() -> list[HelpArticle]:
    """All articles, re-read when a file in the folder changes."""
    folder = _help_dir()
    if folder is None:
        logger.warning("chatbot_help_folder_missing")
        return []
    files = sorted(p for p in folder.glob("*.md") if p.name.lower() != "readme.md")
    stamp = max((p.stat().st_mtime for p in files), default=0.0) + len(files)
    cached = _cache.get(str(folder))
    if cached and cached[0] == stamp:
        return cached[1]
    articles = [a for a in (_parse(p) for p in files) if a is not None]
    _cache[str(folder)] = (stamp, articles)
    return articles


def _words(text: str) -> set[str]:
    return set(_WORD_RE.findall((text or "").lower()))


def pick_articles(question: str, articles: list[HelpArticle]) -> list[HelpArticle]:
    """Every article when they fit; otherwise the best keyword and title matches."""
    if sum(len(a.body) for a in articles) <= _ALL_ARTICLES_CHARS:
        return articles
    wanted = _words(question)

    def score(article: HelpArticle) -> tuple[int, int]:
        head = _words(f"{article.title} {article.keywords}")
        return (3 * len(wanted & head) + len(wanted & _words(article.body)), -len(article.body))

    ranked = sorted(articles, key=score, reverse=True)
    return [a for a in ranked[:_TOP_ARTICLES] if score(a)[0] > 0]


# The model sometimes says "not covered" in its own words instead of the token.
_NOT_COVERED_RE = re.compile(
    r"(cannot|can't|can not|unable to) (answer|help)|"
    r"(do|does|did)(n't| not) (contain|cover|include|mention|have)|"
    r"(no|not any) (guide|article|instructions?|information|details)|"
    r"not (covered|mentioned|included|available) in|"
    r"(provided|available|given) (articles?|guides?)",
    re.I,
)


def support_reply() -> str:
    return f"I don't have a guide for that yet. For further support, please contact {SUPPORT_EMAIL}."


async def answer_how_to(
    llm: LLMAdapter,
    *,
    question: str,
    history: list[dict[str, str]],
) -> tuple[str, Optional[dict], bool]:
    """(reply, usage, answered). Not answered means the support contact was returned."""
    articles = pick_articles(question, load_articles())
    if not articles:
        return support_reply(), None, False
    payload = {
        "question": question,
        "articles": [{"title": a.title, "text": a.body} for a in articles],
    }
    recent = [
        {"role": m["role"], "content": str(m.get("content") or "")[:500]}
        for m in (history or [])[-_HISTORY_TURNS:]
        if isinstance(m, dict) and m.get("role") in {"user", "assistant"} and m.get("content")
    ]
    try:
        result = await llm.chat_completion(
            [
                {"role": "system", "content": _SYSTEM},
                *recent,
                {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
            ]
        )
    except Exception:
        logger.warning("chatbot_how_to_failed")
        return support_reply(), None, False
    usage = result.get("usage") if isinstance(result.get("usage"), dict) else None
    text = str(result.get("content") or "").strip()
    if not text or NO_GUIDE_TOKEN in text or _NOT_COVERED_RE.search(text):
        logger.info("chatbot_how_to_no_guide")
        return support_reply(), usage, False
    return text, usage, True
