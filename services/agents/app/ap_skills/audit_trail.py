"""AP Agent: plain-language steps and outcome for Settings > Audit & Logs (see app/control/agent_request_log.py).

Only short summaries and small evidence (decisions, reasons, scores, tolerances) are kept: never the invoice text,
extracted line items or prompts.
"""
from __future__ import annotations

from typing import Any, Optional

STEP_LABELS = {
    "extract_invoice": "Read invoice",
    "duplicate_detect": "Check for duplicates",
    "vendor_validate": "Check vendor",
    "matter_validate": "Check matter",
    "hana_po": "Look up PO in SAP",
    "po_lookup_sap": "Look up PO in SAP",
    "po_lookup_quickbooks": "Look up PO in QuickBooks",
    "po_lookup_sage": "Look up PO in Sage",
    "po_auto_master": "Find PO master data",
    "line_pair_llm": "Pair invoice lines with PO lines",
    "line_repair": "Repair invoice lines",
    "po_match": "Match to PO",
    "grn_match": "Match to goods receipt",
    "gl_match": "Match GL codes",
    "payment_terms": "Check payment terms",
    "backorder_detect": "Check back orders",
    "finalize_decision": "Decide",
    "workflow_move_next": "Move the workflow on",
}

# Scalar artifact keys worth showing as evidence.
_EVIDENCE_KEYS = {
    "decision", "reason", "status", "ok", "skipped", "matched", "score", "confidence", "tolerance",
    "tolerance_pct", "price_tolerance_pct", "qty_tolerance_pct", "difference", "difference_pct",
    "po_number", "vendor", "vendor_status", "matter_status", "gl_decision", "grn_decision",
    "is_duplicate", "duplicate_of", "used_mock_data", "lines_matched", "lines_total",
}
_EVIDENCE_SUFFIXES = ("_score", "_tolerance", "_pct", "_confidence", "_count")

_REVIEW_DECISIONS = {"NOT_MATCHED", "PARTIALLY_MATCHED", "REVIEW", "REVIEWING"}


def step_label(skill_id: str) -> str:
    return STEP_LABELS.get(skill_id) or skill_id.replace("_", " ").strip().capitalize()


def _evidence(artifact: dict[str, Any]) -> Optional[dict[str, Any]]:
    picked: dict[str, Any] = {}
    for key, value in artifact.items():
        if not (key in _EVIDENCE_KEYS or key.endswith(_EVIDENCE_SUFFIXES)):
            continue
        if isinstance(value, (str, int, float, bool)) or value is None:
            picked[key] = value[:500] if isinstance(value, str) else value
    data_quality = artifact.get("data_quality")
    if isinstance(data_quality, dict) and "fields_found" in data_quality:
        picked["fields_found"] = data_quality.get("fields_found")
    return picked or None


def step_from_artifact(skill_id: str, artifact: dict[str, Any]) -> dict[str, Any]:
    """Status, plain summary and evidence of one AP skill's result."""
    artifact = artifact if isinstance(artifact, dict) else {}
    decision = str(artifact.get("decision") or "").upper()
    reason = str(artifact.get("reason") or "").strip() or None
    if artifact.get("skipped"):
        status = "skipped"
    elif artifact.get("ok") is False:
        status = "failed"
    elif decision in _REVIEW_DECISIONS:
        status = "review"
    else:
        status = "done"

    if decision and reason:
        summary = f"{decision.replace('_', ' ').capitalize()}: {reason}"
    elif reason:
        summary = reason
    elif decision:
        summary = decision.replace("_", " ").capitalize()
    elif skill_id == "extract_invoice" and isinstance(artifact.get("invoice"), dict):
        found = (artifact.get("data_quality") or {}).get("fields_found")
        summary = f"Read the invoice ({found} key fields found)" if found is not None else "Read the invoice"
    elif status == "skipped":
        summary = "Skipped"
    else:
        summary = None
    return {"name": step_label(skill_id), "status": status, "summary": summary, "evidence": _evidence(artifact)}


def run_outcome(finalize: dict[str, Any], decision: Optional[str], move_failed: bool) -> tuple[str, Optional[str]]:
    """finished | review | failed, and the reason in plain words."""
    finalize = finalize if isinstance(finalize, dict) else {}
    reason = str(finalize.get("reason") or "").strip() or None
    if move_failed:
        return "failed", "The workflow could not be moved to the next step."
    if str(decision or "").upper() in _REVIEW_DECISIONS:
        return "review", reason
    return "finished", None


__all__ = ["STEP_LABELS", "step_label", "step_from_artifact", "run_outcome"]
