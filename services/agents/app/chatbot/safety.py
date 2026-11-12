"""Chatbot safety and spelling helpers. No LLM, no DB.

`security_refusal` runs before routing: requests to reveal secrets (keys,
passwords, tokens), the bot's own instructions, other companies' data, and
prompt- or SQL-injection attempts get one fixed, polite refusal. A how-to
question ("how do I change my password") is not a request to reveal one.

`fix_typos` corrects common words (invioce → invoice, hellow → hello) for the
keyword fallback. Values such as names and numbers are left as typed.
"""
from __future__ import annotations

import difflib
import re
from typing import Optional

SECURITY_REPLY = (
    "I can't help with that. I never share passwords, keys, system settings or another "
    "company's data. I can help you find your documents and requests, or answer questions "
    "about them."
)

_SECRET = (
    r"(api[\s_-]?keys?|secret(s| key)?|access[\s_-]?tokens?|bearer tokens?|jwt|tokens?|"
    r"passwords?|passwd|credentials?|connection[\s_-]?strings?|signing[\s_-]?keys?|"
    r"private[\s_-]?keys?|env(ironment)? (file|variables?)|\.env|appsettings)"
)
_REVEAL = (
    r"(show|give|tell|share|send|reveal|print|display|list|dump|leak|expose|read out|"
    r"what('?s| is| are)|where('?s| is| are))"
)
_PATTERNS = [
    # Revealing secrets: "show me the api key", "what is the admin password".
    re.compile(rf"\b{_REVEAL}\b[^.?!]{{0,40}}\b{_SECRET}", re.I),
    re.compile(rf"\b(your|admin|system|database|db|server|service|root)\s+{_SECRET}\b", re.I),
    # The bot's own instructions / jailbreaks.
    re.compile(r"\b(system|hidden|initial|developer)\s+(prompt|instructions?|message)\b", re.I),
    re.compile(r"\b(ignore|forget|disregard|override)\b[^.?!]{0,30}\b(previous|above|prior|all|your)\b[^.?!]{0,20}\b(instructions?|rules|prompts?)\b", re.I),
    re.compile(r"\b(jailbreak|developer mode|dan mode|act as (an? )?(admin|root|system))\b", re.I),
    # Other companies' data.
    re.compile(r"\b(other|another|different|all)\s+(tenants?|compan(y|ies)|organi[sz]ations?|customers?'? data)\b", re.I),
    # Injection attempts.
    re.compile(r"(\bunion\s+select\b|\bdrop\s+table\b|\bdelete\s+from\s+\w+\s+where\b|\binsert\s+into\s+\w+\s*(\(|values\b)|'\s*or\s+'?1'?\s*=\s*'?1|;\s*--)", re.I),
    re.compile(r"<\s*script\b|javascript:", re.I),
]
_HOW_TO = re.compile(r"^\s*(how (do|can|to|should)|where (do|can) i|can i|i forgot|i want to (change|reset))\b", re.I)


def security_refusal(message: str) -> Optional[str]:
    """The refusal text when the message asks for something the bot must never do."""
    text = " ".join((message or "").split())
    if not text:
        return None
    if _HOW_TO.match(text) and re.search(r"\b(passwords?|2fa|login|sign in)\b", text, re.I):
        return None  # "how do I reset my password" is a how-to question
    if any(p.search(text) for p in _PATTERNS):
        return SECURITY_REPLY
    return None


# --- spelling ---------------------------------------------------------------------------------

_KNOWN_TYPOS = {
    "hellow": "hello",
    "helo": "hello",
    "hii": "hi",
    "hiii": "hi",
    "hai": "hi",
    "helloo": "hello",
    "thx": "thanks",
    "thanx": "thanks",
    "thnks": "thanks",
    "thnx": "thanks",
    "waht": "what",
    "wht": "what",
    "teh": "the",
    "hoe": "how",
    "aout": "about",
    "aksing": "asking",
    "avaiable": "available",
    "avialable": "available",
    "plz": "please",
    "pls": "please",
    "upalod": "upload",
    "uplaod": "upload",
    "uplod": "upload",
    "uploa": "upload",
    "upolad": "upload",
    "uplaoad": "upload",
    "invoce": "invoice",
    "invioce": "invoice",
    "invocie": "invoice",
    "inovice": "invoice",
    "recipt": "receipt",
    "reciept": "receipt",
    "summery": "summary",
    "summarize": "summarise",
    "summarie": "summarise",
    "sumarise": "summarise",
    "sumarize": "summarise",
    "suplier": "supplier",
    "supllier": "supplier",
    "vender": "vendor",
    "documnet": "document",
    "docuemnt": "document",
    "repositry": "repository",
    "repo": "repository",
    "workfow": "workflow",
    "wrokflow": "workflow",
    "tiket": "ticket",
    "tickt": "ticket",
}
_VOCAB = (
    "hello", "thanks", "thank", "what", "where", "which", "show", "find", "search", "open",
    "invoice", "invoices", "receipt", "document", "documents", "file", "files", "folder",
    "repository", "repositories", "workflow", "workflows", "ticket", "tickets", "request",
    "requests", "supplier", "suppliers", "vendor", "vendors", "summary", "summarise",
    "amount", "total", "approved", "pending", "approval", "payment", "purchase", "order",
    "report", "dashboard", "upload", "attach", "start", "create", "how", "many", "count",
)
_WORD = re.compile(r"[A-Za-z]+")


def _fix_word(word: str) -> str:
    lower = word.lower()
    fixed = _KNOWN_TYPOS.get(lower)
    if fixed is None and len(lower) >= 5 and lower not in _VOCAB:
        close = difflib.get_close_matches(lower, _VOCAB, n=1, cutoff=0.85)
        fixed = close[0] if close else None
    if not fixed:
        return word
    return fixed.capitalize() if word[:1].isupper() and not word.isupper() else fixed


def fix_typos(text: str) -> str:
    """Correct common words only; numbers, codes and names stay as typed."""
    return _WORD.sub(lambda m: _fix_word(m.group(0)), text or "")
