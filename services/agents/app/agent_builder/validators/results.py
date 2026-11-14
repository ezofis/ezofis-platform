"""Result objects of the validator engine.

Small, dependency-free and stable: the runner imports these (never the CEL
library). Every object has ``to_dict()`` with JSON-safe values for the run
trace and for repair feedback to the model.

Outcomes of one validator:

``passed``   the ``expect`` expression evaluated to the boolean ``true``.
``failed``   it evaluated to the boolean ``false``.
``errored``  it could not be evaluated, or did not return a boolean (missing
             field, wrong operand types, limit hit, ...). Never a pass.
``skipped``  the ``when`` guard evaluated to ``false``: the rule does not apply.

A validator with severity ``error`` that is ``failed`` or ``errored`` blocks the
output (repair round, then review). Severity ``warn`` is recorded and shown only.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal, Optional

Severity = Literal["error", "warn"]
Outcome = Literal["passed", "failed", "errored", "skipped"]

PASSED: Outcome = "passed"
FAILED: Outcome = "failed"
ERRORED: Outcome = "errored"
SKIPPED: Outcome = "skipped"


@dataclass(frozen=True)
class ValidatorResult:
    validator_id: str
    rule_id: str
    severity: Severity
    outcome: Outcome
    message: str = ""  # human text; for errored validators the evaluation problem
    path: str = ""  # output path the rule is about ("" when unknown)

    @property
    def blocking(self) -> bool:
        return self.severity == "error" and self.outcome in (FAILED, ERRORED)

    def to_dict(self) -> dict[str, Any]:
        return {
            "validator_id": self.validator_id,
            "rule_id": self.rule_id,
            "severity": self.severity,
            "outcome": self.outcome,
            "message": self.message,
            "path": self.path,
        }

    def feedback(self) -> dict[str, str]:
        """The ``{rule_id, path, message}`` triple shown to the model / reviewer."""
        return {"rule_id": self.rule_id, "path": self.path, "message": self.message}


@dataclass(frozen=True)
class ValidationReport:
    results: tuple[ValidatorResult, ...] = ()
    computed_issues: tuple[dict[str, str], ...] = field(default_factory=tuple)

    @property
    def blocking(self) -> tuple[ValidatorResult, ...]:
        return tuple(r for r in self.results if r.blocking)

    @property
    def warnings(self) -> tuple[ValidatorResult, ...]:
        return tuple(r for r in self.results if r.severity == "warn" and r.outcome in (FAILED, ERRORED))

    @property
    def errored(self) -> tuple[ValidatorResult, ...]:
        return tuple(r for r in self.results if r.outcome == ERRORED)

    @property
    def ok(self) -> bool:
        """True when nothing blocks the output."""
        return not self.blocking

    def feedback(self) -> list[dict[str, str]]:
        return [r.feedback() for r in self.blocking]

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "results": [r.to_dict() for r in self.results],
            "computed_issues": list(self.computed_issues),
        }


@dataclass(frozen=True)
class ExpressionIssue:
    """A problem found in an expression at save/publish time."""

    message: str
    line: Optional[int] = None  # 1-based
    column: Optional[int] = None  # 1-based
    code: str = "syntax"  # syntax | type | unknown_field | unknown_rule | unknown_table | limit | return_type

    def __str__(self) -> str:
        where = f" (line {self.line}, column {self.column})" if self.line else ""
        return f"{self.message}{where}"

    def to_dict(self) -> dict[str, Any]:
        return {"message": self.message, "line": self.line, "column": self.column, "code": self.code}


@dataclass(frozen=True)
class ValidatorIssue:
    """A publish-time problem in one validator (or computed field)."""

    validator_id: str
    field: str  # "when" | "expect" | "computed" | "rule_id" | ...
    issue: ExpressionIssue

    def __str__(self) -> str:
        return f"{self.validator_id}.{self.field}: {self.issue}"

    def to_dict(self) -> dict[str, Any]:
        return {"validator_id": self.validator_id, "field": self.field, **self.issue.to_dict()}


@dataclass(frozen=True)
class RuleTestResult:
    """Answer of the rule tester for one validator against one stored output."""

    validator_id: str
    outcome: Outcome
    passed: bool
    explanation: str
    when_value: Optional[bool] = None
    expect_value: Optional[bool] = None
    result: Optional[ValidatorResult] = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "validator_id": self.validator_id,
            "outcome": self.outcome,
            "passed": self.passed,
            "explanation": self.explanation,
            "when_value": self.when_value,
            "expect_value": self.expect_value,
        }
