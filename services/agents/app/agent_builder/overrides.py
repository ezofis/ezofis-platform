"""Per-node run overrides (contracts/agent-builder/agents-service-additions.md section 4, ``overrides``).

``{"node_note": "<=1000 chars appended to the instructions", "validator_severity": {"<id>": "error|warn"}, "ocr": "auto|off"}``.
``ocr`` decides whether images and scanned PDF pages are read through the OCR service (default ``auto``). A severity may TIGHTEN a
validator (warn -> error); loosening one that is ``error`` in the definition is refused unless the definition sets
``on_failure.allow_node_loosen: true``. Overrides never change the stored version: they are applied to an in-memory copy and recorded in
``run.input_refs.effective_config`` together with the version number.
"""
from __future__ import annotations

from typing import Any, Optional

from app.agent_builder.definition import AgentDefinition
from app.agent_builder.docprep.ocr import OCR_MODES

NOTE_MAX = 1000


def validate_overrides(definition: AgentDefinition, overrides: Optional[dict[str, Any]]) -> dict[str, Any]:
    """Normalized overrides, or ``ValueError`` (short message, becomes a 422)."""
    if overrides is None:
        return {}
    if not isinstance(overrides, dict):
        raise ValueError("overrides must be an object")
    unknown = set(overrides) - {"node_note", "validator_severity", "ocr"}
    if unknown:
        raise ValueError(f"overrides has unknown key(s) {sorted(unknown)}")
    out: dict[str, Any] = {}
    note = overrides.get("node_note")
    if note is not None:
        if not isinstance(note, str) or len(note) > NOTE_MAX:
            raise ValueError(f"overrides.node_note must be a string of at most {NOTE_MAX} characters")
        if note.strip():
            out["node_note"] = note.strip()
    ocr = overrides.get("ocr")
    if ocr is not None:
        if ocr not in OCR_MODES:
            raise ValueError("overrides.ocr must be 'auto' or 'off'")
        out["ocr"] = ocr
    sev = overrides.get("validator_severity")
    if sev is not None:
        if not isinstance(sev, dict):
            raise ValueError("overrides.validator_severity must be an object of validator id -> error|warn")
        by_id = {v.id: v for v in definition.validators}
        loosen_ok = bool(definition.on_failure.allow_node_loosen)
        for vid, level in sev.items():
            if level not in ("error", "warn"):
                raise ValueError(f"overrides.validator_severity.{vid} must be 'error' or 'warn'")
            if vid not in by_id:
                raise ValueError(f"overrides.validator_severity names an unknown validator {vid!r}")
            if by_id[vid].severity == "error" and level == "warn" and not loosen_ok:
                raise ValueError(f"validator {vid!r} is an error in the definition; it cannot be loosened for a node")
        if sev:
            out["validator_severity"] = dict(sev)
    return out


def apply_overrides(definition: AgentDefinition, overrides: dict[str, Any]) -> AgentDefinition:
    """A copy of the definition with the (already validated) overrides applied."""
    if not overrides:
        return definition
    data = definition.to_dict()
    if overrides.get("node_note"):
        data["instructions"] = data["instructions"].rstrip() + "\n\n## Note for this node\n" + overrides["node_note"]
    sev = overrides.get("validator_severity") or {}
    if sev:
        data["validators"] = [{**v, "severity": sev.get(v["id"], v.get("severity", "error"))} for v in data.get("validators", [])]
    return AgentDefinition.model_validate(data)
