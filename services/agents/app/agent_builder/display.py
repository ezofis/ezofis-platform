"""Resolve the ``display`` block of an agent definition against a run's output (contract: contracts/agent-builder/display.schema.json).

Pure functions, no I/O. The run envelope carries the result as ``display`` so the engine, the ticket summary projection and the ticket
view all read the same headline facts; a definition without a ``display`` block yields only ``None`` values (and the envelope falls back
to the Phase 1 keys ``summary`` / ``insight`` of the output).
"""
from __future__ import annotations

from typing import Any, Optional

INSIGHT_MAX = 120


def get_path(obj: Any, dotted: Optional[str]) -> Any:
    """Value at a dotted path of nested objects (arrays are not traversed); ``None`` when absent."""
    if not dotted or not isinstance(obj, dict):
        return None
    cur: Any = obj
    for part in dotted.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return None
        cur = cur[part]
    return cur


def _text(value: Any) -> Optional[str]:
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return None


def _number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value  # type: ignore[return-value]


def resolve_display(display: Optional[dict[str, Any]], output: Optional[dict[str, Any]], outcome: Optional[str]) -> dict[str, Any]:
    """``display``: the definition's display block as a dict (or None). Returns the envelope's ``display`` object."""
    d = display or {}
    out = output if isinstance(output, dict) else None
    insight = _text(get_path(out, d.get("insight_field")))
    chip = (d.get("status_map") or {}).get(outcome) if outcome else None
    return {
        "tab_title": d.get("tab_title"),
        "insight": insight[:INSIGHT_MAX] if insight else None,
        "summary": _text(get_path(out, d.get("summary_field"))),
        "headline_amount": _number(get_path(out, d.get("headline_amount_field"))),
        "currency": _text(get_path(out, d.get("currency_field"))),
        "score": _number(get_path(out, d.get("score_field"))),
        "reference_no": _text(get_path(out, d.get("reference_field"))),
        "project": _text(get_path(out, d.get("project_field"))),
        "party": _text(get_path(out, d.get("party_field"))),
        "chip": dict(chip) if isinstance(chip, dict) else None,
    }


def full_display_block(display: Optional[dict[str, Any]]) -> dict[str, Any]:
    """The definition's display block with every key present (nulls included), as ``version-summary`` returns it."""
    from app.agent_builder.definition.schema import DisplaySpec

    return DisplaySpec.model_validate(display or {}).model_dump(mode="json")
