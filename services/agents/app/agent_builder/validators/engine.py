"""Expression engine interface (so the CEL library can be swapped).

Nothing here imports the CEL library; see ``cel_engine.py`` for the Google
``cel-expr-python`` implementation.

Strictness rule (the spike hit 790 false passes without it): the engine returns
*typed* results. A result that is an error value is ``EvalResult.error``; callers
decide "passed" with ``result.is_true`` only, which requires a boolean ``true``.
"""
from __future__ import annotations

import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Callable, Collection, Mapping, Optional, Union

from app.agent_builder.validators.results import ExpressionIssue

# Type tokens used in ExpressionSchema (engine independent).
TYPE_TOKENS = ("dyn", "bool", "int", "double", "string", "list", "map")


@dataclass(frozen=True)
class EngineLimits:
    """Our own caps. The library has fixed limits of its own (cel-expr-python
    0.1.4, not configurable from Python): 100,000 codepoints, 32 nesting levels,
    10,000 iteration steps per evaluation (e.g. one ``all`` over 9,999 items, or
    two nested ones over 99 items)."""

    max_expression_chars: int = 2000
    max_eval_seconds: float = 0.5  # wall clock, checked inside platform functions and after evaluation


@dataclass(frozen=True)
class ExpressionSchema:
    """Variables an expression may use: name -> type token."""

    variables: Mapping[str, str]

    def key(self) -> tuple[tuple[str, str], ...]:
        return tuple(sorted(self.variables.items()))


LookupSource = Union[Mapping[str, Mapping[Any, Any]], Callable[[str, Any], Any], None]


@dataclass(frozen=True)
class EvalContext:
    """Per-evaluation, tenant-scoped data for the platform functions.

    ``lookup_tables``: ``{table: {key: value}}`` or a callable ``(table, key) ->
    value`` (raise ``KeyError`` when the row does not exist). Values are
    *integer cents* for money. ``rule_ids``: the ids of the agent's rule book;
    when given, ``has_rule`` rejects unknown ids. Never stored globally.
    """

    tenant_id: Optional[str] = None
    lookup_tables: LookupSource = None
    rule_ids: Optional[Collection[str]] = None
    run: Any = None  # app.agent_builder.run_facts.RunFacts; None outside a run (tester, replay): the run functions then pass
    notes: list[str] = field(default_factory=list)  # what the run functions found, added to the failing check's message


class Deadline:
    """Wall-clock guard shared by the platform functions of one evaluation."""

    def __init__(self, seconds: float) -> None:
        self.seconds = seconds
        self.end = time.monotonic() + seconds

    def check(self) -> None:
        if time.monotonic() > self.end:
            raise EvaluationTimeout(f"evaluation exceeded {self.seconds:g}s")

    def expired(self) -> bool:
        return time.monotonic() > self.end


class EvaluationTimeout(Exception):
    pass


class PlatformFunctionError(ValueError):
    """Raised by platform functions; the message is shown to users (no data)."""


class ExpressionCompileError(Exception):
    def __init__(self, issues: list[ExpressionIssue]) -> None:
        self.issues = issues
        super().__init__("; ".join(str(i) for i in issues))


@dataclass(frozen=True)
class EvalFailure:
    code: str  # missing_field | type | budget | timeout | runtime | not_boolean
    message: str


@dataclass(frozen=True)
class EvalResult:
    type_name: str  # "bool", "int", "double", "string", "list", "map", "null", "error", ...
    value: Any = None  # plain Python value; None for errors
    error: Optional[EvalFailure] = None

    @property
    def is_error(self) -> bool:
        return self.error is not None

    @property
    def is_bool(self) -> bool:
        return self.error is None and self.type_name == "bool"

    @property
    def is_true(self) -> bool:
        """The only way to pass: a boolean ``true`` (never truthiness)."""
        return self.is_bool and self.value is True


class CompiledExpression(ABC):
    source: str
    return_type: str  # type token or "dyn"


class ExpressionEngine(ABC):
    limits: EngineLimits

    @abstractmethod
    def compile(self, expression: str, schema: ExpressionSchema) -> CompiledExpression:
        """Parse and type-check. Raises ``ExpressionCompileError`` with positions."""

    @abstractmethod
    def activation(self, data: Mapping[str, Any], context: Optional[EvalContext] = None) -> Any:
        """Bind variables and tenant-scoped functions once for many evaluations."""

    @abstractmethod
    def evaluate(
        self,
        compiled: CompiledExpression,
        activation: Any,
        context: Optional[EvalContext] = None,
    ) -> EvalResult:
        """Never raises for expression problems: they come back as ``EvalResult.error``.
        ``activation`` is an object from ``activation()`` or a plain mapping."""
