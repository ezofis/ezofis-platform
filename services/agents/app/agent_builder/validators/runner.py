"""Compile a list of validators once, run them against many outputs.

    vset = ValidatorSet.compile(defs, OutputSchema(json_schema), engine, known_rule_ids=ids)
    report = vset.run(output, EvalContext(tenant_id=..., lookup_tables=..., rule_ids=ids))

A validator passes only when ``expect`` is the boolean ``true``. A ``when`` guard
that is ``false`` skips the validator; a guard that errors or is not boolean makes
it ``errored`` (it is never silently skipped).
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from typing import Any, Collection, Mapping, Optional, Sequence

from app.agent_builder.validators.engine import (
    CompiledExpression,
    EvalContext,
    EvalResult,
    ExpressionCompileError,
    ExpressionEngine,
)
from app.agent_builder.validators.model import ValidatorDef, validator_from_any
from app.agent_builder.validators.results import (
    ERRORED,
    FAILED,
    PASSED,
    SKIPPED,
    ValidationReport,
    ValidatorIssue,
    ValidatorResult,
)
from app.agent_builder.validators.schema_info import OutputSchema
from app.agent_builder.validators.static_checks import check_expression


class ValidatorCompileError(Exception):
    def __init__(self, issues: list[ValidatorIssue]) -> None:
        self.issues = issues
        super().__init__("; ".join(str(i) for i in issues))


@dataclass(frozen=True)
class CompiledValidator:
    definition: ValidatorDef
    when: Optional[CompiledExpression]
    expect: CompiledExpression


def _failure_text(res: EvalResult, what: str) -> str:
    if res.is_error:
        return f"{what} could not be evaluated: {res.error.message}"  # type: ignore[union-attr]
    return f"{what} must be true or false but gave a {res.type_name} value"


def evaluate_validator(
    engine: ExpressionEngine, cv: CompiledValidator, activation: Any
) -> tuple[ValidatorResult, Optional[bool], Optional[bool]]:
    """-> (result, when_value, expect_value); the values are None when not boolean/not run."""
    d = cv.definition
    path = d.applies_to or ""
    base = dict(validator_id=d.id, rule_id=d.effective_rule_id, severity=d.severity, path=path)
    when_value: Optional[bool] = None
    if cv.when is not None:
        w = engine.evaluate(cv.when, activation)
        if not w.is_bool:
            return (
                ValidatorResult(**base, outcome=ERRORED, message=_failure_text(w, "the 'when' condition")),
                None,
                None,
            )
        when_value = bool(w.value)
        if not when_value:
            return ValidatorResult(**base, outcome=SKIPPED, message=""), False, None
    r = engine.evaluate(cv.expect, activation)
    if not r.is_bool:
        return ValidatorResult(**base, outcome=ERRORED, message=_failure_text(r, "the check")), when_value, None
    if r.value is True:
        return ValidatorResult(**base, outcome=PASSED, message=""), when_value, True
    msg = d.message or f"the check failed: {d.expect}"
    return ValidatorResult(**base, outcome=FAILED, message=msg), when_value, False


class ValidatorSet:
    def __init__(self, engine: ExpressionEngine, schema: OutputSchema, validators: Sequence[CompiledValidator]) -> None:
        self.engine = engine
        self.schema = schema
        self.validators = tuple(validators)

    @classmethod
    def check(
        cls,
        defs: Sequence[Any],
        schema: OutputSchema,
        engine: ExpressionEngine,
        *,
        known_rule_ids: Optional[Collection[str]] = None,
        known_tables: Optional[Collection[str]] = None,
    ) -> list[ValidatorIssue]:
        """Publish-time static checks of every ``when`` and ``expect``."""
        issues: list[ValidatorIssue] = []
        for src in defs:
            d = validator_from_any(src)
            for fld, expr in (("when", d.when), ("expect", d.expect)):
                if expr is None:
                    continue
                for issue in check_expression(
                    expr, engine, schema, known_rule_ids=known_rule_ids, known_tables=known_tables
                ):
                    issues.append(ValidatorIssue(d.id, fld, issue))
            if d.rule_id and known_rule_ids is not None and d.rule_id not in known_rule_ids:
                from app.agent_builder.validators.results import ExpressionIssue

                issues.append(
                    ValidatorIssue(d.id, "rule_id", ExpressionIssue(f"unknown rule id '{d.rule_id}'", code="unknown_rule"))
                )
        return issues

    @classmethod
    def compile(
        cls,
        defs: Sequence[Any],
        schema: OutputSchema,
        engine: ExpressionEngine,
        *,
        known_rule_ids: Optional[Collection[str]] = None,
        known_tables: Optional[Collection[str]] = None,
    ) -> "ValidatorSet":
        issues = cls.check(defs, schema, engine, known_rule_ids=known_rule_ids, known_tables=known_tables)
        if issues:
            raise ValidatorCompileError(issues)
        es = schema.expression_schema()
        compiled = []
        try:
            for src in defs:
                d = validator_from_any(src)
                w = engine.compile(d.when, es) if d.when else None
                compiled.append(CompiledValidator(d, w, engine.compile(d.expect, es)))
        except ExpressionCompileError as exc:  # pragma: no cover - check() already compiled them
            raise ValidatorCompileError([ValidatorIssue("?", "expect", i) for i in exc.issues]) from exc
        return cls(engine, schema, compiled)

    def run(self, output: Mapping[str, Any], context: Optional[EvalContext] = None) -> ValidationReport:
        activation = self.engine.activation(self.schema.bind(output), context)
        results = []
        for cv in self.validators:
            if context is not None:
                context.notes.clear()
            r = evaluate_validator(self.engine, cv, activation)[0]
            if r.outcome == FAILED and context is not None and context.notes:
                r = replace(r, message="\n".join([r.message, *context.notes]))
            results.append(r)
        return ValidationReport(tuple(results))
