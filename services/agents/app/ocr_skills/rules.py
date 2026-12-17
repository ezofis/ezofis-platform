"""OCR rules: LLM instructions from SKILL.md/.mdc; field parse stays in code.

Replaceable packs live under `skills/ocr/` (or OCR_SKILL_DIR / AGENT_SKILLS_ROOT).
"""
from __future__ import annotations

import re
from dataclasses import replace
from typing import Iterable, Optional

from app.agent_skills.loader import get_skill
from app.agent_skills.types import LoadedRule

NEVER_INVENT_WHEN_PARAMETERS = True
DATE_FORMAT = "YYYY-MM-DD"
DEFAULT_MAX_RECOMMENDED_FIELDS = 15


def system_prompt(*, max_recommended_fields: int = 15, settings=None) -> str:
    """LLM system prompt = OCR SKILL.md + rules/*.mdc (N substituted)."""
    prompt = get_skill("ocr", settings=settings).system_prompt
    return prompt.replace("at most N ", f"at most {max_recommended_fields} ")


async def async_system_prompt(
    *,
    max_recommended_fields: int = 15,
    settings=None,
    tenant_id=None,
    field_names: Optional[Iterable[str]] = None,
    has_tables: bool = True,
    ocr_text: Optional[str] = None,
) -> str:
    """System prompt for one OCR job.

    With `field_names` given (the job's requested fields), only the rules the job needs are sent:
    receipt rules only for a receipt, the table rule only when table fields are requested. Leaving
    `field_names` out sends every rule, as before."""
    from app.agent_packs.overlay import get_agent_skill

    skill = await get_agent_skill("ocr", tenant_id=tenant_id, settings=settings)
    if field_names is not None:
        skill = replace(
            skill,
            rules=select_rules(skill.rules, field_names=field_names, has_tables=has_tables, ocr_text=ocr_text or ""),
        )
    return skill.system_prompt.replace("at most N ", f"at most {max_recommended_fields} ")


# Rule files (by file name / catalog slug) that only matter for some jobs.
RECEIPT_RULE_PREFIX = "receipt-"
TABLE_RULE_SLUGS = frozenset({"tables"})

# Requested fields that mean "this is a receipt job" (receipt rules explain how to fill them).
_RECEIPT_FIELD_WORDS = frozenset(
    {"merchant", "tip", "tips", "gratuity", "hst", "gst", "pst", "category", "expensefor", "billno"}
)
# Words that show the OCR text is a receipt, bill or card slip. Sending the receipt rules to a
# non-receipt only costs tokens, leaving them out of a real receipt costs accuracy, so when in doubt
# they are sent. Words that also appear on ordinary invoices (HST, server, approved) are not listed.
_RECEIPT_TEXT = re.compile(
    r"\b(receipts?|gratuity|tips?|cashier|change\s+due|table\s*#?\s*\d+|"
    r"customer\s+copy|merchant\s+copy|cardholder\s+copy|transaction\s+record|"
    r"auth(?:orization)?\s*(?:#|code|no)|approval\s*(?:#|code)|interac)\b",
    re.IGNORECASE,
)


def _field_word(name: str) -> str:
    return re.sub(r"[^a-z]", "", (name or "").lower())


def looks_like_receipt(*, field_names: Iterable[str], ocr_text: str) -> bool:
    """True when a receipt field is requested or the OCR text reads like a receipt."""
    if any(_field_word(name) in _RECEIPT_FIELD_WORDS for name in field_names):
        return True
    return bool(_RECEIPT_TEXT.search(ocr_text or ""))


def select_rules(
    rules: tuple[LoadedRule, ...],
    *,
    field_names: Iterable[str],
    has_tables: bool,
    ocr_text: str,
) -> tuple[LoadedRule, ...]:
    """Only the rules this job needs. Rules other than receipt-* and tables (including a tenant's
    own rules from the Console) are always kept."""
    names = list(field_names)
    receipt = looks_like_receipt(field_names=names, ocr_text=ocr_text)
    kept = []
    for rule in rules:
        slug = rule.path.stem.lower()
        if slug.startswith(RECEIPT_RULE_PREFIX) and not receipt:
            continue
        if slug in TABLE_RULE_SLUGS and not has_tables:
            continue
        kept.append(rule)
    return tuple(kept)


def __getattr__(name: str):
    if name == "SYSTEM_PROMPT":
        return system_prompt()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def build_user_prompt(
    *,
    instruction: str,
    page_label: str,
    param_lines: str,
    table_lines: str,
    ocr_text: str,
) -> str:
    return (
        f"Instruction:\n{instruction}\n\n"
        f"Page focus: {page_label}\n\n"
        f"Parameters:\n{param_lines}\n\n"
        f"Table parameters:\n{table_lines}\n\n"
        f"{DOCUMENT_TYPE_RULE}\n\n"
        f"OCR text:\n{ocr_text}"
    )


DOCUMENT_TYPE_RULE = (
    'Document type: also return a top-level "documentType" key next to "ocrResult" - a short '
    "label for the kind of document inferred from the OCR text (for example Passport, Invoice, "
    "Purchase Order, Bill of Lading, Agreement), or null when it cannot be determined."
)
