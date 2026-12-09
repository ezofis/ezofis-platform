"""Interfaces shared by the runner and the tools.

``Validator`` is the seam for the CEL validator engine (built separately in
``app/agent_builder/validators/``). The runner and the ``submit_output`` tool only
know this Protocol, so the engine can be plugged in without touching them.

A validator implementation:
* is built for ONE agent definition (it already holds ``definition.validators``),
* is given the model's output plus a ``ValidationContext``,
* returns issues; ``severity == "error"`` triggers a repair round, ``"warn"`` is
  recorded and shown but never blocks,
* may be sync or async (the runner awaits the result when it is awaitable).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Collection, Literal, Optional, Protocol, Union, runtime_checkable


@dataclass
class ValidationIssue:
    id: str  # validator / rule id, e.g. "V-NEWCONST" or "schema"
    message: str
    severity: Literal["error", "warn"] = "error"
    path: str = ""  # JSON path of the offending field, "" when not specific

    def to_dict(self) -> dict[str, Any]:
        return {"id": self.id, "severity": self.severity, "path": self.path, "message": self.message}


@dataclass
class ValidationContext:
    agent: str
    inputs: dict[str, Any] = field(default_factory=dict)
    # exact lookup for tool-backed checks; tenant-scoped, returns {"revision", "row"} or None
    lookup: Optional[Callable[[str, Any], Awaitable[Optional[dict[str, Any]]]]] = None
    # additive, filled by the runner for engines that need them
    tenant_id: Optional[str] = None
    run: Any = None  # run_facts.RunFacts: what the agent has read, for the checks that ask; None outside a run
    rule_ids: Optional[Collection[str]] = None  # rule_keys of the agent's rule books (None = not known)
    tables: Optional[Collection[str]] = None  # lookup tables available to the run (None = not known)


@runtime_checkable
class Validator(Protocol):
    def validate(
        self, output: dict[str, Any], context: ValidationContext
    ) -> Union[list[ValidationIssue], Awaitable[list[ValidationIssue]]]: ...


@dataclass
class FinalizeResult:
    output: dict[str, Any]
    issues: list[ValidationIssue] = field(default_factory=list)  # errors reject the output like validator errors


@runtime_checkable
class OutputFinalizer(Protocol):
    """Optional second step of a validator: runs on an output that PASSED validation and returns the
    output to store (the platform fills ``computed`` fields here, never the model). May be sync or async."""

    def finalize(self, output: dict[str, Any], context: ValidationContext) -> Union[FinalizeResult, Awaitable[FinalizeResult]]: ...


class NullValidator:
    """No validators defined: nothing to check."""

    def validate(self, output: dict[str, Any], context: ValidationContext) -> list[ValidationIssue]:
        return []


# Builds the validator for one definition. The runner REFUSES to run a definition that
# has validators when no factory is configured (rules must never be skipped silently).
ValidatorFactory = Callable[[Any], Validator]  # Callable[[AgentDefinition], Validator]


# A rule-book row's ``status`` is stored lower-case from the source column, which is often a STRENGTH ("required", "recommended",
# "block", "standard") and not a lifecycle state. Only these values take a rule out of use; everything else is a usable rule.
INACTIVE_RULE_STATUSES = frozenset({"inactive", "retired", "superseded", "deprecated", "withdrawn", "obsolete", "disabled", "archived", "deleted", "draft"})


def rule_is_active(row: dict[str, Any]) -> bool:
    return str(row.get("status") or "active").strip().lower() not in INACTIVE_RULE_STATUSES
