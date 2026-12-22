"""Per-node run overrides (contracts/agent-builder/agents-service-additions.md section 4, ``overrides``).

``{"node_note": "<=1000 chars appended to the instructions", "validator_severity": {"<id>": "error|warn"}, "ocr": "auto|off",
"record_sources": {"<source name>": "<form id>" or "table:<table id>"}}``.
``record_sources`` points one of the definition's master forms (``records``) at another form of the tenant, at a table of Settings > Tables, or
(``agent:<table name>``) at one of the agent's own tables, for this run, so each
workflow node can use its own master (a PO master per workflow) with the same agent version. Only names the definition declares.
``ocr`` decides whether images and scanned PDF pages are read through the OCR service (default ``auto``). A severity may TIGHTEN a
validator (warn -> error); loosening one that is ``error`` in the definition is refused unless the definition sets
``on_failure.allow_node_loosen: true``. Overrides never change the stored version: they are applied to an in-memory copy and recorded in
``run.input_refs.effective_config`` together with the version number.
"""
from __future__ import annotations

import re
import uuid
from typing import Any, Optional

from app.agent_builder.definition import AgentDefinition
from app.agent_builder.docprep.ocr import OCR_MODES

NOTE_MAX = 1000
TABLE_PREFIX = "table:"  # the same reference workflows save for an SLA table (SlaDataTable in the API)
AGENT_TABLE_PREFIX = "agent:"  # one of the agent's own tables (its Tables list), by name
CONNECTOR_PREFIX = "connector:"  # a connected system (QuickBooks), by the tenant's connection id: read live, never written
# The masters a connection can serve: name -> (record entity, the fields it may be searched by).
CONNECTOR_MASTERS = {"po_master": ("purchase_order", ("PO Number",))}
AGENT_TABLE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$")  # the names the web gives a new table (tableNameFrom)
SOURCE_HINT = "a form id, table:<table id> or agent:<table name> (the PO master also takes connector:<connection id>)"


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


def _record_sources(definition: AgentDefinition, sources: Any) -> dict[str, str]:
    """Source name -> form id, ``table:<table id>`` or ``agent:<table name>`` (canonical), for names the definition declares in ``records``."""
    if not isinstance(sources, dict):
        raise ValueError(f"overrides.record_sources must be an object of master name -> {SOURCE_HINT}")
    known = {r.name for r in (definition.records or [])}
    out: dict[str, str] = {}
    for name, source_id in sources.items():
        if name not in known:
            raise ValueError(f"overrides.record_sources names an unknown master {name!r}; this agent has: {sorted(known)}")
        try:
            out[name] = _source_ref(str(source_id))
        except ValueError:
            raise ValueError(f"overrides.record_sources.{name} must be {SOURCE_HINT}") from None
        if out[name].startswith(CONNECTOR_PREFIX) and name not in CONNECTOR_MASTERS:
            raise ValueError(f"overrides.record_sources.{name} cannot be read from a connected system")
    return out


def _source_ref(value: str) -> str:
    text = value.strip()
    if text.lower().startswith(AGENT_TABLE_PREFIX):
        name = text[len(AGENT_TABLE_PREFIX):].strip()
        if not AGENT_TABLE_NAME_RE.match(name):
            raise ValueError("not a table name")
        return AGENT_TABLE_PREFIX + name
    if text.lower().startswith(CONNECTOR_PREFIX):
        return CONNECTOR_PREFIX + str(uuid.UUID(text[len(CONNECTOR_PREFIX):]))
    if text.lower().startswith(TABLE_PREFIX):
        return TABLE_PREFIX + str(uuid.UUID(text[len(TABLE_PREFIX):]))
    return str(uuid.UUID(text))


def _with_source(record: dict[str, Any], ref: str) -> dict[str, Any]:
    """The ``records`` entry reading the chosen form, table or connection instead of its own."""
    kept = {k: v for k, v in record.items() if k not in ("form", "form_id", "table_id", "lookup_table")}
    if ref.startswith(CONNECTOR_PREFIX):
        entity, key_fields = CONNECTOR_MASTERS[record["name"]]
        return {**kept, "connector_id": ref[len(CONNECTOR_PREFIX):], "entity": entity, "key_fields": list(key_fields)}
    if ref.startswith(AGENT_TABLE_PREFIX):
        return {**kept, "lookup_table": ref[len(AGENT_TABLE_PREFIX):]}
    if ref.startswith(TABLE_PREFIX):
        return {**kept, "table_id": ref[len(TABLE_PREFIX):]}
    return {**kept, "form_id": ref}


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
        data["records"] = [_with_source(r, sources[r["name"]]) if r.get("name") in sources else r for r in data.get("records", [])]
        live = [name for name, ref in sources.items() if ref.startswith(CONNECTOR_PREFIX)]
        if live:
            lines = ["## Read live from a connected system"]
            for name in live:
                keys = " or ".join(f'"{k}"' for k in CONNECTOR_MASTERS[name][1])
                lines.append(f"- `{name}` is read live (find_record source `{name}`). Search it only by {keys}, with the value exactly as "
                             "printed on the document. Nothing can be added to it.")
            data["instructions"] = data["instructions"].rstrip() + "\n\n" + "\n".join(lines)
    return AgentDefinition.model_validate(data)


def resolve_optional_records(definition: AgentDefinition) -> AgentDefinition:
    """The definition a run uses for its ``optional`` master forms (``RecordSource.optional``). Applied after ``apply_overrides``.

    An optional master with a form or a table (the workflow chose one, or the definition names a default) is kept; one without a form is removed, so
    ``find_record`` cannot read it. The instructions get one short section that tells the model which optional masters it has in this run
    and which it does not, so it skips the work that needs a missing one. An agent without optional masters is returned unchanged.
    """
    optional = [r for r in (definition.records or []) if r.optional]
    if not optional:
        return definition
    present = [r for r in optional if r.form or r.form_id or r.table_id or r.lookup_table or r.connector_id]
    missing = [r for r in optional if r not in present]
    data = definition.to_dict()
    lines = ["## Optional master forms in this run"]
    lines += [f"- `{r.name}`: available (find_record source `{r.name}`)." for r in present]
    lines += [f"- `{r.name}`: not chosen for this workflow. Do not call find_record with it, and skip the work that needs it." for r in missing]
    notes = [r.instructions for r in present if r.instructions]
    data["instructions"] = "\n\n".join([data["instructions"].rstrip(), "\n".join(lines), *notes])
    for r in data["records"]:
        r.pop("instructions", None)
    if missing:
        names = {r.name for r in missing}
        _without_calls(data, "from_source", names)
        _without_answers(data, names)
        kept = [r for r in data.get("records", []) if r.get("name") not in names]
        data["records"] = kept or None
        if not kept:  # nothing left to read: find_record would only fail
            data["tools"] = [t for t in data.get("tools", []) if t != "find_record"]
            data["required_tools"] = [t for t in data.get("required_tools", []) if t != "find_record"]
        if not any(r.get("sandbox_add") for r in kept):
            data["tools"] = [t for t in data["tools"] if t != "add_record"]
            _without_calls(data, "from_tool", {"add_record"})
        if not any(r.get("text_search") for r in kept):
            _without_search(data)
    return AgentDefinition.model_validate(data)


def _without_search(data: dict[str, Any]) -> None:
    """Remove ``search_records`` from a definition. An output field it fills becomes null, so a check can tell "not available" (null) from
    "not used" (an empty list)."""
    data["tools"] = [t for t in data.get("tools", []) if t != "search_records"]
    _without_calls(data, "from_tool", {"search_records"})


def _without_calls(data: dict[str, Any], key: str, names: set[str]) -> None:
    """Output fields filled from a tool (``from_tool``) or a master (``from_source``) that this run does not have become null."""
    properties = ((data.get("output") or {}).get("json_schema") or {}).get("properties") or {}
    for name, spec in properties.items():
        if isinstance(spec, dict) and spec.get(key) in names:
            properties[name] = {**{k: v for k, v in spec.items() if k not in ("from_tool", "from_source")}, "computed": "null"}


def _without_answers(data: dict[str, Any], names: set[str]) -> None:
    """Answer fields that belong to a master (``for_source``) this run does not have get the value in ``otherwise``: the model is not asked."""
    schema = (data.get("output") or {}).get("json_schema") or {}
    properties = schema.get("properties") or {}
    for name, spec in properties.items():
        if isinstance(spec, dict) and spec.get("for_source") in names:
            properties[name] = {"type": spec["type"], "computed": spec["otherwise"], "description": spec.get("description", "")}
            schema["required"] = [r for r in schema.get("required", []) if r != name]


def resolve_text_search(definition: AgentDefinition) -> AgentDefinition:
    """``search_records`` and the instructions of ``text_search`` stay only for a master this run reads from a table. Applied after
    ``resolve_optional_records``."""
    records = definition.records or []
    if not any(r.text_search for r in records):
        return definition
    data = definition.to_dict()
    searching = [r for r in records if r.text_search and r.table_id]
    if not searching:
        _without_search(data)
    names = {r.name for r in searching}
    _without_answers(data, {r.name for r in records if r.text_search} - names)
    data["records"] = [r if r["name"] in names else {k: v for k, v in r.items() if k != "text_search"} for r in data["records"]]
    notes = [r.text_search.instructions.strip() for r in searching if r.text_search.instructions.strip()]
    if notes:
        data["instructions"] = data["instructions"].rstrip() + "\n\n" + "\n\n".join(notes)
    return AgentDefinition.model_validate(data)


def may_add_records(definition: AgentDefinition) -> bool:
    """A master with ``sandbox_add`` that this run reads from a table: only then does it matter whether the workspace is a sandbox."""
    return any(r.sandbox_add and r.table_id for r in (definition.records or []))


def resolve_sandbox_records(definition: AgentDefinition, sandbox: bool) -> AgentDefinition:
    """``add_record`` and its instructions stay only in a sandbox run whose workflow keeps the master in a table. Every other run gets the
    definition as if ``sandbox_add`` was not there."""
    records = definition.records or []
    if not any(r.sandbox_add for r in records):
        return definition
    data = definition.to_dict()
    adding = [r for r in records if sandbox and r.sandbox_add and r.table_id]
    if not adding:
        data["tools"] = [t for t in data["tools"] if t != "add_record"]
        _without_calls(data, "from_tool", {"add_record"})
    names = {r.name for r in adding}
    data["records"] = [r if r["name"] in names else {k: v for k, v in r.items() if k != "sandbox_add"} for r in data["records"]]
    notes = [r.sandbox_add.instructions.strip() for r in adding if r.sandbox_add.instructions.strip()]
    if notes:
        data["instructions"] = data["instructions"].rstrip() + "\n\n## This workspace is a sandbox\n" + "\n\n".join(notes)
    return AgentDefinition.model_validate(data)
