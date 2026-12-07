"""Per-node run overrides (contracts/agent-builder/agents-service-additions.md section 4, ``overrides``).

``{"node_note": "<=1000 chars appended to the instructions", "validator_severity": {"<id>": "error|warn"}, "ocr": "auto|off",
"record_sources": {"<source name>": "<form id>" | "connector:<connection id>"}}``.
``record_sources`` points one of the definition's master forms (``records``) at another form of the tenant for this run, so each
workflow node can use its own master (a PO master per workflow) with the same agent version. Only names the definition declares.
``connector:<id>`` reads that master from a connected system (QuickBooks, ...) instead of a form; only for a master with an ``entity``.
``ocr`` decides whether images and scanned PDF pages are read through the OCR service (default ``auto``). A severity may TIGHTEN a
validator (warn -> error); loosening one that is ``error`` in the definition is refused unless the definition sets
``on_failure.allow_node_loosen: true``. Overrides never change the stored version: they are applied to an in-memory copy and recorded in
``run.input_refs.effective_config`` together with the version number.
"""
from __future__ import annotations

import uuid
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
    unknown = set(overrides) - {"node_note", "validator_severity", "ocr", "record_sources"}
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
    sources = overrides.get("record_sources")
    if sources is not None:
        out_sources = _record_sources(definition, sources)
        if out_sources:
            out["record_sources"] = out_sources
    return out


CONNECTOR_PREFIX = "connector:"


def _record_sources(definition: AgentDefinition, sources: Any) -> dict[str, str]:
    """Source name -> form id or ``connector:<connection id>`` (canonical), for names the definition declares in ``records``."""
    if not isinstance(sources, dict):
        raise ValueError("overrides.record_sources must be an object of master name -> form id")
    known = {r.name: r for r in (definition.records or [])}
    out: dict[str, str] = {}
    for name, value in sources.items():
        if name not in known:
            raise ValueError(f"overrides.record_sources names an unknown master {name!r}; this agent has: {sorted(known)}")
        text = str(value).strip()
        is_connection = text.lower().startswith(CONNECTOR_PREFIX)
        if is_connection and not known[name].entity:
            raise ValueError(f"master {name!r} can be read only from a form, not from a connection")
        try:
            canonical = str(uuid.UUID(text[len(CONNECTOR_PREFIX):] if is_connection else text))
        except ValueError:
            raise ValueError(f"overrides.record_sources.{name} must be a form id or connector:<connection id>") from None
        out[name] = CONNECTOR_PREFIX + canonical if is_connection else canonical
    return out


def _pointed(record: dict[str, Any], value: str) -> dict[str, Any]:
    """A ``records`` entry pointed at a form id or at a connection (``connector:<id>``) for this run."""
    kept = {k: v for k, v in record.items() if k not in ("form", "form_id", "connector_id")}
    if value.startswith(CONNECTOR_PREFIX):
        return {**kept, "connector_id": value[len(CONNECTOR_PREFIX):]}
    return {**kept, "form_id": value}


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
    sources = overrides.get("record_sources") or {}
    if sources:
        data["records"] = [_pointed(r, sources[r["name"]]) if r.get("name") in sources else r for r in data.get("records", [])]
    return AgentDefinition.model_validate(data)


def resolve_optional_records(definition: AgentDefinition) -> AgentDefinition:
    """The definition a run uses for its ``optional`` master forms (``RecordSource.optional``). Applied after ``apply_overrides``.

    An optional master with a form (the workflow chose one, or the definition names a default) is kept; one without a form is removed, so
    ``find_record`` cannot read it. The instructions get one short section that tells the model which optional masters it has in this run
    and which it does not, so it skips the work that needs a missing one. An agent without optional masters is returned unchanged.
    """
    optional = [r for r in (definition.records or []) if r.optional]
    if not optional:
        return definition
    present = [r for r in optional if r.form or r.form_id or r.connector_id]
    missing = [r for r in optional if not (r.form or r.form_id or r.connector_id)]
    data = definition.to_dict()
    lines = ["## Optional master forms in this run"]
    lines += [f"- `{r.name}`: available (find_record source `{r.name}`)." for r in present]
    lines += [f"- `{r.name}`: not chosen for this workflow. Do not call find_record with it, and skip the work that needs it." for r in missing]
    data["instructions"] = data["instructions"].rstrip() + "\n\n" + "\n".join(lines)
    if missing:
        names = {r.name for r in missing}
        kept = [r for r in data.get("records", []) if r.get("name") not in names]
        data["records"] = kept or None
        if not kept:  # nothing left to read: find_record would only fail
            data["tools"] = [t for t in data.get("tools", []) if t != "find_record"]
            data["required_tools"] = [t for t in data.get("required_tools", []) if t != "find_record"]
    return AgentDefinition.model_validate(data)
