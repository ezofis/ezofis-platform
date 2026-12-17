"""Classification through EZOFIS Decide: "is this an invoice?" on our GPU box instead of an LLM call.

Runs after OCR, before the LLM step of the classification pipeline, only for tenants listed in ``DECIDE_CLASSIFICATION_TENANTS``
(``*`` = every tenant) and only while EZOFIS Decide is on (``DECIDE_ENABLED``). It answers one question, so the result is INVOICE
(score >= ``DECIDE_INVOICE_THRESHOLD``) or OTHER; the CLASSIFICATION contract stays exactly the same (a non-invoice is FAILED with
"No invoice detected ... Detected: OTHER.", as today). When Decide is off, failing or gives no score, this returns None and the
pipeline uses the LLM as before.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

from app.config import get_settings
from app.integrations.decide import DecideInputError, DecideUnavailable, decide, is_enabled

logger = logging.getLogger("orchestrator.classification_decide")

QUESTION = "invoice"
ANSWER = "noul"
INSTRUCTIONS = "Is this document an invoice or bill asking for payment?"
MODEL_NAME = "EZOFIS Decide"  # the contract's classification.model when Decide answered


def applies_to(tenant_id: Any) -> bool:
    """True when Decide is on and this tenant is switched on for classification."""
    if not is_enabled():
        return False
    listed = {t.strip().lower() for t in (get_settings().decide_classification_tenants or "").split(",") if t.strip()}
    if "*" in listed:
        return True
    tenant = str(tenant_id or "").strip().lower()
    return bool(tenant) and tenant in listed


async def classify(ocr_text: str, job: dict[str, Any]) -> Optional[dict[str, Any]]:
    """The classifier's answer as the LLM would give it ({"content": json, ...}), or None to use the LLM."""
    tenant_id = job.get("tenant_id")
    if not (ocr_text or "").strip() or not applies_to(tenant_id):
        return None
    state = {
        "subject": job.get("email_subject"),
        "sender": job.get("email_sender"),
        "body": job.get("email_body"),
        "attachment_text": ocr_text,
    }
    try:
        result = await decide(state, {QUESTION: {"type": ANSWER, "instructions": INSTRUCTIONS}},
                              tenant_id=str(tenant_id) if tenant_id is not None else None, caller="classification")
    except (DecideUnavailable, DecideInputError) as exc:
        logger.warning("classification_decide_fallback", extra={"tenant": str(tenant_id), "reason": getattr(exc, "reason", "bad_request")})
        return None
    score = result.score(QUESTION, ANSWER)
    if score is None:
        logger.warning("classification_decide_fallback", extra={"tenant": str(tenant_id), "reason": "no_score"})
        return None
    threshold = float(get_settings().decide_invoice_threshold)
    is_invoice = score >= threshold
    label = "INVOICE" if is_invoice else "OTHER"
    reason = f"EZOFIS Decide: {'invoice' if is_invoice else 'not an invoice'} ({score:.2f})"
    # Confidence: how sure Decide is of the label it gave (the score for an invoice, 1 - score otherwise).
    confidence = round(score if is_invoice else 1.0 - score, 2)
    logger.info("classification_decided", extra={"tenant": str(tenant_id), "label": label, "score": round(score, 3), "ms": result.ms,
                                                 "truncated": result.truncated})
    return {
        "content": json.dumps({"label": label, "confidence": confidence, "reason": reason}),
        "decided_by": "ezofis_decide",
        "score": score,
        "ms": result.ms,
    }
