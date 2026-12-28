"""Pydantic models for the agent definition document (design section 4).

One document per agent version; it is also the YAML/JSON import/export format.
Models forbid unknown keys so typos surface as readable errors instead of being
silently dropped.
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, ClassVar, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.agent_builder.definition.connectors import (
    MAX_AGENT_TOOLS,
    MAX_CONNECTOR_TOOLS,
    MAX_HTTP_TOOLS,
    AgentTool,
    ConnectorTool,
    HttpTool,
)
from app.agent_builder.definition.formula import MAX_TOOLS, CustomTool

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")

# Built-in tools from design section 6. Others are referenced with a prefix:
# "agent:<slug>" (call another agent), "http:<name>", "mcp:<name>".
BUILTIN_TOOLS = frozenset(
    {
        "search_memory",
        "lookup",
        "lookup_many",
        "search_table",
        "derive_variant",
        "find_record",
        "add_record",
        "search_records",
        "find_rows",
        "change_rows",
        "search_tickets",
        "ez_decide",
        "search_rules",
        "get_rule",
        "load_skill",
        "load_rule",
        "read_document",
        "calculate",
        "submit_output",
        "call_agent",
        "http_connector",
        # Document Preparation (text layer, no OCR): app/agent_builder/docprep/tools.py
        "list_attachments",
        "read_email",
        "read_attachment",
        "detect_headings",
        "read_form_fields",
    }
)
TOOL_PREFIXES = ("agent:", "http:", "mcp:")

LATEST_ACTIVE = "latest-active"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ModelParams(_Strict):
    temperature: float = Field(0, ge=0, le=2)
    seed: Optional[int] = None
    max_tool_rounds: int = Field(6, ge=1, le=50)
    timeout_s: int = Field(120, ge=1, le=3600)
    max_tokens: Optional[int] = Field(None, ge=1)
    # Reasoning models only (none | low | medium | high); None = the model preset's default. Not sent to models without reasoning.
    reasoning_effort: Optional[Literal["none", "low", "medium", "high"]] = None
    token_budget: Optional[int] = Field(None, ge=1)
    # How much an input token served from the provider's prompt cache counts towards token_budget (0..1). None = the old behaviour
    # (full weight, 1.0). A cached token costs far less than a fresh one, so an agent with a long fixed prompt may opt in (e.g. 0.25).
    cached_token_weight: Optional[float] = Field(None, ge=0, le=1)
    # Hard ceiling on RAW tokens (input + output, cached counted in full), whatever the weight. None = 2 x token_budget.
    token_ceiling: Optional[int] = Field(None, ge=1)


class ModelSpec(_Strict):
    # Resolved from tenant Settings at run time; never a provider key here.
    source: Literal["tenant_default", "tenant_byo"] = "tenant_default"
    params: ModelParams = Field(default_factory=ModelParams)


class Skill(_Strict):
    name: str = Field(min_length=1)
    mode: Literal["always", "on_demand", "example"] = "always"
    description: str = ""
    body: str = Field(min_length=1)
    enabled: bool = True


class Rule(_Strict):
    name: str = Field(min_length=1)
    mode: Literal["always", "on_demand", "example"] = "always"
    description: str = ""
    body: str = Field(min_length=1)


class ResourceRef(_Strict):
    """Reference to an uploaded resource (rule book, price book, catalogue...).

    ``revision`` is ``latest-active`` (default) or a pinned integer revision.
    """

    name: str = Field(min_length=1)
    kind: Literal["document", "table", "catalog", "rulebook"] = "document"
    revision: Union[Literal["latest-active"], int] = LATEST_ACTIVE

    @field_validator("revision")
    @classmethod
    def _positive(cls, v: Any) -> Any:
        if isinstance(v, int) and not isinstance(v, bool) and v < 1:
            raise ValueError("a pinned revision must be >= 1")
        return v


MAX_RECORD_SOURCES = 10
RECORD_SOURCE_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,39}$")


MAX_DATA_TABLES = 10


class DataTableWrite(_Strict):
    """The agent may add and update rows of the table (``change_rows``); ``key`` is the column that says which row is meant."""

    key: str = Field(min_length=1, max_length=100)


class DataTableLink(_Strict):
    """A shared table of Settings > Tables the agent reads with ``find_rows`` ("Dynamic" table). The rows stay there; only the link is
    part of the agent version."""

    name: str = Field(min_length=1)  # what the model passes as ``table``
    table_id: str = Field(min_length=1, max_length=40)
    description: str = ""
    write: Optional[DataTableWrite] = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not RECORD_SOURCE_NAME_RE.match(v):
            raise ValueError("must be lowercase letters, digits and '_', starting with a letter (at most 40 characters)")
        return v


class SandboxAdd(_Strict):
    """In a sandbox workspace the agent may add an entry it did not find (``add_record``), when the workflow keeps the master in a table.
    Other workspaces never offer it. ``key``: the names the key column may have, best first; ``auto_prefix``: a missing key value becomes
    this prefix and the next number; ``instructions``: what the model is told, only in a run that has the tool."""

    key: list[str] = Field(min_length=1, max_length=10)
    auto_prefix: str = Field("", max_length=20)
    instructions: str = Field("", max_length=4000)


class TextSearch(_Strict):
    """The master may also be searched by words (``search_records``), when the workflow keeps it in a table. ``instructions``: what the
    model is told, only in a run that has the tool."""

    instructions: str = Field("", max_length=4000)


class RecordSource(_Strict):
    """A master form of this tenant that ``find_record`` may read (a PO master, a vendor list...). Read only.

    The form is named by ``form`` (its name in the tenant) or ``form_id``. ``key_fields`` limits the fields a search may use (empty: any
    field of the form); ``fields`` limits the fields returned (empty: every field of the form). Field names are the form's own labels.

    ``optional: true``: a master each workflow may choose (node setting ``recordSources``, sent as ``overrides.record_sources``). It needs
    no ``form``; a run whose workflow chose none does not have it (``overrides.resolve_optional_records``), so the part of the agent's
    work that reads it is switched off. None (not false) when unset, so older definitions keep their content hash.

    ``table_id``: a table of Settings > Tables read in place of a form. Normally set for one run by the workflow step
    (``record_sources: {"po_master": "table:<id>"}``); ``find_record`` then answers in the same shape as for a form.

    ``lookup_table``: one of this agent's own tables (its Tables list, read by ``lookup`` too) read in place of a form, at the revision the
    run uses for it. Set for one run by the workflow step (``record_sources: {"matter_master": "agent:<table name>"}``). The table travels
    with the agent, so a released copy keeps it.

    ``connector_id`` + ``entity``: read from a connected system (QuickBooks, ...) through the API's record sources. Set for one run by
    a connected-system tool of the agent (``connector_tools``, see ``connected.resolve_connector_tools``), never stored by hand.
    """

    name: str = Field(min_length=1)  # what the model passes as ``source``
    description: str = ""
    form: Optional[str] = None
    form_id: Optional[str] = None
    table_id: Optional[str] = None
    lookup_table: Optional[str] = None
    connector_id: Optional[str] = None
    entity: Optional[str] = None
    key_fields: list[str] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)
    optional: Optional[bool] = None
    sandbox_add: Optional[SandboxAdd] = None
    text_search: Optional[TextSearch] = None
    # Only with ``optional``: what the model is told in a run whose workflow chose this master (nothing in any other run).
    instructions: Optional[str] = Field(None, max_length=6000)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not RECORD_SOURCE_NAME_RE.match(v):
            raise ValueError("must be lowercase letters, digits and '_', starting with a letter (at most 40 characters)")
        return v

    @model_validator(mode="after")
    def _form(self) -> "RecordSource":
        self.form = (self.form or "").strip() or None
        self.form_id = (self.form_id or "").strip() or None
        self.table_id = (self.table_id or "").strip() or None
        self.lookup_table = (self.lookup_table or "").strip() or None
        self.connector_id = (self.connector_id or "").strip() or None
        self.entity = (self.entity or "").strip() or None
        if bool(self.connector_id) != bool(self.entity):
            raise ValueError("a master read from a connected system needs both 'connector_id' and 'entity'")
        if self.connector_id and (self.form or self.form_id or self.table_id or self.lookup_table):
            raise ValueError("a master read from a connected system has no form or table")
        if self.optional is False:
            self.optional = None
        self.instructions = (self.instructions or "").strip() or None
        if self.instructions and not self.optional:
            raise ValueError("'instructions' are for a master with 'optional: true'; put the others in the agent's instructions")
        if self.table_id and (self.form or self.form_id):
            raise ValueError("give either a master form ('form' or 'form_id') or a table ('table_id'), not both")
        if self.lookup_table and (self.form or self.form_id or self.table_id):
            raise ValueError("give one place to read the master from: a form, a table ('table_id') or one of the agent's tables ('lookup_table')")
        if not self.form and not self.form_id and not self.table_id and not self.lookup_table and not self.connector_id and not self.optional:
            raise ValueError("give the master form as 'form' (its name) or 'form_id' (or mark it 'optional: true' to let each workflow choose it)")
        return self


MAX_TICKET_SOURCES = 5


class TicketSource(_Strict):
    """Earlier tickets of a workflow that ``search_tickets`` may search (for duplicates, a PO already invoiced...). Read only.

    No ``workflow`` / ``workflow_id``: the workflow of the ticket the run works on. ``form``: which of the workflow's forms to search when it
    has more than one. ``key_fields`` / ``fields``: like ``RecordSource``. The ticket the run works on is never returned.
    """

    name: str = Field(min_length=1)
    description: str = ""
    workflow: Optional[str] = None
    workflow_id: Optional[str] = None
    form: Optional[str] = None
    key_fields: list[str] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not RECORD_SOURCE_NAME_RE.match(v):
            raise ValueError("must be lowercase letters, digits and '_', starting with a letter (at most 40 characters)")
        return v

    @model_validator(mode="after")
    def _blank(self) -> "TicketSource":
        self.workflow = (self.workflow or "").strip() or None
        self.workflow_id = (self.workflow_id or "").strip() or None
        self.form = (self.form or "").strip() or None
        return self


class RulebookRef(_Strict):
    name: str = Field(min_length=1)
    revision: Union[Literal["latest-active"], int] = LATEST_ACTIVE

    @field_validator("revision")
    @classmethod
    def _positive(cls, v: Any) -> Any:
        if isinstance(v, int) and not isinstance(v, bool) and v < 1:
            raise ValueError("a pinned revision must be >= 1")
        return v


class Inputs(_Strict):
    documents: list[str] = Field(default_factory=list)
    fields: list[str] = Field(default_factory=list)


class Routing(_Strict):
    field: str = Field(min_length=1)
    map: dict[str, str] = Field(default_factory=dict)


class OutputSpec(_Strict):
    # Either a named schema (generated from a form) or an inline JSON Schema.
    schema_ref: Optional[str] = None
    json_schema: Optional[dict[str, Any]] = None
    routing: Optional[Routing] = None


class Validator(_Strict):
    """Declarative check. Expressions are stored verbatim; they are parsed and
    evaluated by the validator engine (CEL, a later work package)."""

    id: str = Field(min_length=1)
    severity: Literal["error", "warn"] = "error"
    when: Optional[str] = None
    expect: str = Field(min_length=1)
    message: str = ""
    applies_to: Optional[str] = None
    rule_id: Optional[str] = None  # rule-book id this check enforces; defaults to ``id``
    # Written by the Checks editor (P4-4); the engine ignores all three. ``builder`` is the plain-language form the CEL was compiled from
    # (kept so the editor can reopen it; ``when`` / ``expect`` stay authoritative at run time), ``explanation`` a plain-language reading
    # of an advanced (CEL-only) check, ``name`` the display name (``id`` stays the stable key).
    name: Optional[str] = None
    builder: Optional[dict[str, Any]] = None
    explanation: Optional[str] = None


class OnFailure(_Strict):
    max_repairs: int = Field(2, ge=0, le=10)
    outcome: str = "needs_review"
    reason: str = "validator_errors"
    # A node may loosen an `error` validator to `warn` only when true (None = false; kept out of the stored definition when unset).
    allow_node_loosen: Optional[bool] = None


Tone = Literal["neutral", "info", "success", "warning", "danger"]


class StatusChip(_Strict):
    label: str = Field(min_length=1)
    tone: Tone


class DisplaySpec(_Strict):
    """Where the headline facts of an output are (contracts/agent-builder/display.schema.json#/$defs/agentDisplay). Every ``*_field`` is
    a dotted path into the output; ``status_map`` maps an outcome value to a chip."""

    tab_title: Optional[str] = Field(None, max_length=40)
    insight_field: Optional[str] = None
    summary_field: Optional[str] = None
    headline_amount_field: Optional[str] = None
    currency_field: Optional[str] = None
    score_field: Optional[str] = None
    reference_field: Optional[str] = None
    project_field: Optional[str] = None
    party_field: Optional[str] = None
    status_map: dict[str, StatusChip] = Field(default_factory=dict)

    PATH_FIELDS: ClassVar[tuple[str, ...]] = ("insight_field", "summary_field", "headline_amount_field", "currency_field", "score_field",
                                              "reference_field", "project_field", "party_field")


# ---------------------------------------------------------------- x-display hints (inside output.json_schema)
_FORMATS = ("text", "number", "integer", "currency", "percent", "date", "datetime", "status", "boolean", "link")
_LAYOUTS = ("text", "kv", "card", "cards", "table", "tabs", "chips", "list")
XDISPLAY_KEYS = frozenset({"section", "order", "label", "layout", "format", "currency", "columns", "headline", "tone", "warning", "editable",
                           "hidden", "evidence", "rule_id"})


class _Column(_Strict):
    path: str = Field(min_length=1)
    label: Optional[str] = None
    format: Optional[Literal[_FORMATS]] = None  # type: ignore[valid-type]
    width: Optional[int] = Field(None, ge=1, le=100)


class XDisplay(BaseModel):
    """One ``x-display`` hint. Hints never change validation. An unknown key is a warning (see ``definition_warnings``), a bad value
    of a known key is an error."""

    model_config = ConfigDict(extra="ignore")

    section: Optional[str] = Field(None, max_length=60)
    order: Optional[int] = None
    label: Optional[str] = Field(None, max_length=80)
    layout: Optional[Literal[_LAYOUTS]] = None  # type: ignore[valid-type]
    format: Optional[Literal[_FORMATS]] = None  # type: ignore[valid-type]
    currency: Optional[str] = Field(None, pattern=r"^[A-Z]{3}$")
    columns: Optional[list[_Column]] = None
    headline: Optional[bool] = None
    tone: Optional[Tone] = None
    warning: Optional[bool] = None
    editable: Optional[bool] = None
    hidden: Optional[bool] = None
    evidence: Optional[bool] = None
    rule_id: Optional[bool] = None


def _iter_hints(schema: Any, path: str = "output.json_schema") -> Any:
    """Yield ``(path, hint)`` for every ``x-display`` keyword in a JSON Schema tree (properties, items, combinators)."""
    if isinstance(schema, dict):
        for key, val in schema.items():
            if key == "x-display":
                yield path, val
            elif key in ("properties", "$defs", "definitions", "patternProperties") and isinstance(val, dict):
                for name, sub in val.items():
                    yield from _iter_hints(sub, f"{path}.{key}.{name}" if key != "properties" else f"{path}.{name}")
            elif key in ("items", "additionalProperties", "not", "if", "then", "else") and isinstance(val, dict):
                yield from _iter_hints(val, f"{path}[]" if key == "items" else path)
            elif key in ("allOf", "anyOf", "oneOf", "prefixItems") and isinstance(val, list):
                for i, sub in enumerate(val):
                    yield from _iter_hints(sub, f"{path}.{key}[{i}]")


def _hint_problems(path: str, hint: Any) -> tuple[list[str], list[str]]:
    if not isinstance(hint, dict):
        return [f"{path}: x-display must be an object"], []
    errors: list[str] = []
    warnings = [f"{path}: unknown x-display hint {k!r} (ignored)" for k in sorted(set(hint) - XDISPLAY_KEYS)]
    try:
        XDisplay.model_validate(hint)
    except Exception as exc:  # noqa: BLE001 - pydantic ValidationError
        for e in getattr(exc, "errors", lambda: [])():
            loc = ".".join(str(p) for p in e["loc"])
            errors.append(f"{path}: x-display.{loc}: {e['msg']}")
        if not errors:
            errors.append(f"{path}: x-display is not valid")
    return errors, warnings


def _resolve_schema_path(schema: dict[str, Any], dotted: str) -> bool:
    """True when the dotted path names a property chain of an object schema (arrays are not traversed)."""
    node: Any = schema
    for part in dotted.split("."):
        props = node.get("properties") if isinstance(node, dict) else None
        if not isinstance(props, dict) or part not in props:
            return False
        node = props[part]
    return True


class ChatSpec(_Strict):
    max_follow_ups: int = Field(3, ge=0, le=10)


class AgentDefinition(_Strict):
    agent: str  # slug
    version: Optional[int] = Field(None, ge=1)
    name: Optional[str] = None
    description: str = ""
    kind: Literal["extract", "classify", "decide", "generate", "chat"] = "extract"
    model: ModelSpec = Field(default_factory=ModelSpec)
    instructions: str = Field(min_length=1)
    skills: list[Skill] = Field(default_factory=list)
    rules: list[Rule] = Field(default_factory=list)
    rulebooks: list[RulebookRef] = Field(default_factory=list)
    resources: list[ResourceRef] = Field(default_factory=list)
    tools: list[str] = Field(default_factory=lambda: ["submit_output"])
    required_tools: list[str] = Field(default_factory=list)  # submit_output is refused until each was called successfully
    # User-defined formula tools (P4-6a; definition/formula.py): offered to the model under their own name next to ``tools``. None (not [])
    # when there are none, so an agent without them keeps its stored form and content hash.
    custom_tools: Optional[list[CustomTool]] = Field(None, max_length=MAX_TOOLS)
    # Web-service tools and agent-as-tool (P4-6 b, c; definition/connectors.py): same rule, None when there are none.
    http_tools: Optional[list[HttpTool]] = Field(None, max_length=MAX_HTTP_TOOLS)
    agent_tools: Optional[list[AgentTool]] = Field(None, max_length=MAX_AGENT_TOOLS)
    # Connected-system tools (definition/connectors.py): read a master from QuickBooks, ... None when there are none (content hash).
    connector_tools: Optional[list[ConnectorTool]] = Field(None, max_length=MAX_CONNECTOR_TOOLS)
    # Master forms ``find_record`` may read. None (not an empty list) when unused, so older definitions keep their content hash.
    records: Optional[list[RecordSource]] = Field(None, max_length=MAX_RECORD_SOURCES)
    # Shared tables ``find_rows`` may read. None when unused (content hash, as ``records``).
    data_tables: Optional[list[DataTableLink]] = Field(None, max_length=MAX_DATA_TABLES)
    # Earlier tickets ``search_tickets`` may search. None when unused (content hash, as ``records``).
    tickets: Optional[list[TicketSource]] = Field(None, max_length=MAX_TICKET_SOURCES)
    inputs: Inputs = Field(default_factory=Inputs)
    output: OutputSpec = Field(default_factory=OutputSpec)
    validators: list[Validator] = Field(default_factory=list)
    on_failure: OnFailure = Field(default_factory=OnFailure)
    display: Optional[DisplaySpec] = None
    chat: Optional[ChatSpec] = None  # chat agents only; None (not a default object) keeps other agents' content hash

    @field_validator("agent")
    @classmethod
    def _slug(cls, v: str) -> str:
        if not SLUG_RE.match(v):
            raise ValueError("must be a slug: lowercase letters, digits and '-', starting with a letter or digit")
        return v

    @field_validator("tools")
    @classmethod
    def _tools(cls, v: list[str]) -> list[str]:
        bad = [t for t in v if t not in BUILTIN_TOOLS and not (t.startswith(TOOL_PREFIXES) and len(t.split(":", 1)[1]) > 0)]
        if bad:
            raise ValueError(
                f"unknown tool(s) {bad}; built-in tools are {sorted(BUILTIN_TOOLS)}, "
                f"or use a prefix {list(TOOL_PREFIXES)} followed by a name"
            )
        return v

    @model_validator(mode="after")
    def _cross_refs(self) -> "AgentDefinition":
        problems: list[str] = []

        def dupes(label: str, names: list[str]) -> None:
            seen: set[str] = set()
            for n in names:
                if n in seen:
                    problems.append(f"duplicate {label} {n!r}")
                seen.add(n)

        dupes("skill name", [s.name for s in self.skills])
        dupes("rule name", [r.name for r in self.rules])
        dupes("rulebook name", [r.name for r in self.rulebooks])
        dupes("resource name", [r.name for r in self.resources])
        dupes("validator id", [v.id for v in self.validators])
        dupes("tool name", self.tools)
        dupes("required_tools entry", self.required_tools)
        formula = {t.name: t for t in (self.custom_tools or [])}
        dupes("formula tool name", [t.name for t in (self.custom_tools or [])])
        for n in formula:
            if n in self.tools:
                problems.append(f"formula tool {n!r} has the same name as a tool in tools")
        table_names = {r.name for r in self.resources if r.kind in ("table", "catalog")}
        for t in formula.values():
            for tn in sorted(t.table_names() - table_names):
                problems.append(f"custom_tools[{t.name}]: lookup table {tn!r} is not one of this agent's tables; add a resource of kind 'table'")
        http = {t.name: t for t in (self.http_tools or [])}
        agents = {t.name: t for t in (self.agent_tools or [])}
        dupes("web-service tool name", [t.name for t in (self.http_tools or [])])
        dupes("agent tool name", [t.name for t in (self.agent_tools or [])])
        for kind, group in (("web-service", http), ("agent", agents)):
            for n in group:
                if n in self.tools:
                    problems.append(f"{kind} tool {n!r} has the same name as a tool in tools")
                if n in formula:
                    problems.append(f"{kind} tool {n!r} has the same name as a formula tool")
        for n in http:
            if n in agents:
                problems.append(f"web-service tool {n!r} has the same name as an agent tool")
        dupes("connected-system tool name", [t.name for t in (self.connector_tools or [])])
        # Only tools that are on read a master (resolve_connector_tools skips the others): an Off QuickBooks tool must not block Xero.
        dupes("master of a connected-system tool", [t.master for t in (self.connector_tools or []) if t.enabled])
        record_names = {r.name for r in (self.records or [])}
        for t in self.connector_tools or []:
            if t.master not in record_names:
                problems.append(f"connected-system tool {t.name!r}: master {t.master!r} is not an entry of 'records' {sorted(record_names)}")
        for t in agents.values():
            if t.agent == self.agent:
                problems.append(f"agent tool {t.name!r}: an agent cannot ask itself")
        enabled_extra = {n for n, t in {**formula, **http, **agents}.items() if not t.enabled}
        for rt in self.required_tools:
            if rt in http or rt in agents:
                if rt in enabled_extra:
                    problems.append(f"required_tools: tool {rt!r} is switched off")
            elif rt == "submit_output":
                problems.append("required_tools must not list 'submit_output' (it is the tool that is gated)")
            elif rt in formula:
                if not formula[rt].enabled:
                    problems.append(f"required_tools: formula tool {rt!r} is switched off")
            elif rt not in self.tools:
                problems.append(f"required_tools: {rt!r} is not in this agent's tools {self.tools}")
        props = (self.output.json_schema or {}).get("properties") if isinstance(self.output.json_schema, dict) else None
        for fname, fspec in (props or {}).items():  # output fields the platform fills from a tool's results
            ft = fspec.get("from_tool") if isinstance(fspec, dict) else None
            source = fspec.get("from_source") if isinstance(fspec, dict) else None
            if source is not None and (ft is None or source not in {r.name for r in (self.records or [])}):
                problems.append(f"output field {fname!r}: from_source {source!r} needs from_tool and the name of an entry in 'records'")
            if isinstance(fspec, dict) and "for_source" in fspec and (
                    fspec["for_source"] not in {r.name for r in (self.records or [])} or not isinstance(fspec.get("otherwise"), str)):
                problems.append(f"output field {fname!r}: for_source needs the name of an entry in 'records' and an 'otherwise' expression")
            if ft is None:
                continue
            if not isinstance(ft, str) or ft == "submit_output" or (ft not in self.tools and ft not in {**formula, **http, **agents}):
                problems.append(f"output field {fname!r}: from_tool {ft!r} is not one of this agent's tools")
            elif "computed" in fspec:
                problems.append(f"output field {fname!r}: give from_tool or computed, not both")

        if self.custom_tools is not None and not self.custom_tools:
            self.custom_tools = None
        if self.http_tools is not None and not self.http_tools:
            self.http_tools = None
        if self.agent_tools is not None and not self.agent_tools:
            self.agent_tools = None
        if self.connector_tools is not None and not self.connector_tools:
            self.connector_tools = None
        if self.records is not None and not self.records:
            self.records = None
        dupes("record source name", [r.name for r in (self.records or [])])
        if "find_record" in self.tools and not self.records:
            problems.append("the 'find_record' tool needs at least one entry in 'records' (the master forms it may read)")
        if self.records and "find_record" not in self.tools:
            problems.append("'records' are read by the 'find_record' tool; add it to tools")
        addable = any(r.sandbox_add for r in (self.records or []))
        if "add_record" in self.tools and not addable:
            problems.append("the 'add_record' tool needs a 'records' entry with 'sandbox_add' (the key column of the master it may add to)")
        if addable and "add_record" not in self.tools:
            problems.append("a 'records' entry with 'sandbox_add' is filled by the 'add_record' tool; add it to tools")
        if "add_record" in self.required_tools:
            problems.append("'add_record' is offered only in a sandbox, so it cannot be a required tool")
        searchable = any(r.text_search for r in (self.records or []))
        if "search_records" in self.tools and not searchable:
            problems.append("the 'search_records' tool needs a 'records' entry with 'text_search' (the master it may search by words)")
        if searchable and "search_records" not in self.tools:
            problems.append("a 'records' entry with 'text_search' is searched by the 'search_records' tool; add it to tools")
        if "search_records" in self.required_tools:
            problems.append("'search_records' is offered only when the workflow keeps that master in a table, so it cannot be a required tool")
        if self.data_tables is not None and not self.data_tables:
            self.data_tables = None
        dupes("table name", [t.name for t in (self.data_tables or [])] + [r.name for r in self.resources])
        if "find_rows" in self.tools and not self.data_tables:
            problems.append("the 'find_rows' tool needs at least one entry in 'data_tables' (the shared tables it may read)")
        if self.data_tables and "find_rows" not in self.tools:
            problems.append("'data_tables' are read by the 'find_rows' tool; add it to tools")
        writable = any(t.write for t in (self.data_tables or []))
        if "change_rows" in self.tools and not writable:
            problems.append("the 'change_rows' tool needs a 'data_tables' entry with 'write' (the key column of the table it may change)")
        if writable and "change_rows" not in self.tools:
            problems.append("a 'data_tables' entry with 'write' is changed by the 'change_rows' tool; add it to tools")
        if self.tickets is not None and not self.tickets:
            self.tickets = None
        dupes("ticket source name", [t.name for t in (self.tickets or [])])
        if "search_tickets" in self.tools and not self.tickets:
            problems.append("the 'search_tickets' tool needs at least one entry in 'tickets' (the workflows it may search)")
        if self.tickets and "search_tickets" not in self.tools:
            problems.append("'tickets' are read by the 'search_tickets' tool; add it to tools")
        if "submit_output" not in self.tools:
            problems.append("tools must include 'submit_output' (the only way for the agent to finish)")
        if any(s.mode in ("on_demand", "example") for s in self.skills) and not ({"load_skill"} & set(self.tools)):
            problems.append("skills with mode 'on_demand' or 'example' need the 'load_skill' tool")
        if any(r.mode == "on_demand" for r in self.rules) and not ({"load_rule", "load_skill", "search_rules"} & set(self.tools)):
            problems.append("rules with mode 'on_demand' need the 'load_rule' (or 'search_rules') tool")
        if ({"lookup_many", "search_table", "derive_variant"} & set(self.tools)) and not any(r.kind in ("table", "catalog") for r in self.resources):
            problems.append("tools 'lookup_many', 'search_table' and 'derive_variant' read lookup tables; add a resource of kind 'table'")
        if self.rulebooks and not ({"search_rules", "get_rule"} & set(self.tools)):
            problems.append("rulebooks are used through the 'search_rules' / 'get_rule' tools; enable one")
        if self.output.schema_ref and self.output.json_schema:
            problems.append("output: give either schema_ref or json_schema, not both")
        js = self.output.json_schema
        if js is not None:
            if js.get("type") != "object" or not isinstance(js.get("properties"), dict):
                problems.append("output.json_schema must be an object schema with a 'properties' map")
            elif self.output.routing and self.output.routing.field not in js["properties"]:
                problems.append(f"output.routing.field {self.output.routing.field!r} is not a property of output.json_schema")
            else:
                for hint_path, hint in _iter_hints(js):
                    problems.extend(_hint_problems(hint_path, hint)[0])
                if self.display is not None:
                    for name in DisplaySpec.PATH_FIELDS:
                        val = getattr(self.display, name)
                        if val and not _resolve_schema_path(js, val):
                            problems.append(f"display.{name} {val!r} is not a property path of output.json_schema")
        if problems:
            raise ValueError("; ".join(problems))
        return self

    # ---------------------------------------------------------- serialisation
    def to_dict(self) -> dict[str, Any]:
        """Canonical, fully explicit (defaults included) JSON-safe dict."""
        return self.model_dump(mode="json", exclude_none=True)

    def content_hash(self) -> str:
        return content_hash(self.to_dict())


def content_hash(definition: dict[str, Any]) -> str:
    """SHA-256 of the canonical JSON, ignoring ``version`` (assigned by the DB)."""
    body = {k: v for k, v in definition.items() if k != "version"}
    canonical = json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def definition_warnings(definition: "AgentDefinition") -> list[str]:
    """Non-fatal findings: unknown ``x-display`` hint keys (hints never affect validation; a newer editor may know more)."""
    js = definition.output.json_schema
    return [w for path, hint in _iter_hints(js) for w in _hint_problems(path, hint)[1]] if js else []


def json_schema() -> dict[str, Any]:
    """JSON Schema of the definition document (for editor tooling)."""
    return AgentDefinition.model_json_schema()
