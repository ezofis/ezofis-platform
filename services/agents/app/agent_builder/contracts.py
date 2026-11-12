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
from typing import Any, Awaitable, Callable, Literal, Optional, Protocol, Union, runtime_checkable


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


@runtime_checkable
class Validator(Protocol):
    def validate(
        self, output: dict[str, Any], context: ValidationContext
    ) -> Union[list[ValidationIssue], Awaitable[list[ValidationIssue]]]: ...


class NullValidator:
    """No validators defined: nothing to check."""

    def validate(self, output: dict[str, Any], context: ValidationContext) -> list[ValidationIssue]:
        return []


# Builds the validator for one definition. The runner REFUSES to run a definition that
# has validators when no factory is configured (rules must never be skipped silently).
ValidatorFactory = Callable[[Any], Validator]  # Callable[[AgentDefinition], Validator]
