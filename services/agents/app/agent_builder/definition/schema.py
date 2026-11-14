"""Pydantic models for the agent definition document (design section 4).

One document per agent version; it is also the YAML/JSON import/export format.
Models forbid unknown keys so typos surface as readable errors instead of being
silently dropped.
"""
from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")

# Built-in tools from design section 6. Others are referenced with a prefix:
# "agent:<slug>" (call another agent), "http:<name>", "mcp:<name>".
BUILTIN_TOOLS = frozenset(
    {
        "search_memory",
        "lookup",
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


class ModelSpec(_Strict):
    # Resolved from tenant Settings at run time; never a provider key here.
    source: Literal["tenant_default", "tenant_byo"] = "tenant_default"
    params: ModelParams = Field(default_factory=ModelParams)


class Skill(_Strict):
    name: str = Field(min_length=1)
    mode: Literal["always", "on_demand"] = "always"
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


class OnFailure(_Strict):
    max_repairs: int = Field(2, ge=0, le=10)
    outcome: str = "needs_review"
    reason: str = "validator_errors"


class AgentDefinition(_Strict):
    agent: str  # slug
    version: Optional[int] = Field(None, ge=1)
    name: Optional[str] = None
    description: str = ""
    kind: Literal["extract", "classify", "decide", "generate"] = "extract"
    model: ModelSpec = Field(default_factory=ModelSpec)
    instructions: str = Field(min_length=1)
    skills: list[Skill] = Field(default_factory=list)
    rules: list[Rule] = Field(default_factory=list)
    rulebooks: list[RulebookRef] = Field(default_factory=list)
    resources: list[ResourceRef] = Field(default_factory=list)
    tools: list[str] = Field(default_factory=lambda: ["submit_output"])
    inputs: Inputs = Field(default_factory=Inputs)
    output: OutputSpec = Field(default_factory=OutputSpec)
    validators: list[Validator] = Field(default_factory=list)
    on_failure: OnFailure = Field(default_factory=OnFailure)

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

        if "submit_output" not in self.tools:
            problems.append("tools must include 'submit_output' (the only way for the agent to finish)")
        if any(s.mode == "on_demand" for s in self.skills) and not ({"load_skill"} & set(self.tools)):
            problems.append("skills with mode 'on_demand' need the 'load_skill' tool")
        if any(r.mode == "on_demand" for r in self.rules) and not ({"load_rule", "load_skill", "search_rules"} & set(self.tools)):
            problems.append("rules with mode 'on_demand' need the 'load_rule' (or 'search_rules') tool")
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


def json_schema() -> dict[str, Any]:
    """JSON Schema of the definition document (for editor tooling)."""
    return AgentDefinition.model_json_schema()
