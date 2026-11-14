"""Rule tester: evaluate ONE validator against a stored output.

For the builder UI and the CLI. Returns pass/fail with a plain-language
explanation; never raises for problems in the expression or the output.
"""
from __future__ import annotations

from typing import Any, Mapping, Optional

from app.agent_builder.validators.engine import EvalContext, ExpressionCompileError, ExpressionEngine
from app.agent_builder.validators.model import validator_from_any
from app.agent_builder.validators.results import ERRORED, FAILED, PASSED, SKIPPED, RuleTestResult
from app.agent_builder.validators.runner import CompiledValidator, evaluate_validator
from app.agent_builder.validators.schema_info import OutputSchema
from app.agent_builder.validators.static_checks import check_expression


def test_validator(
    validator: Any,
    output: Mapping[str, Any],
    engine: ExpressionEngine,
    *,
    schema: Optional[OutputSchema] = None,
    context: Optional[EvalContext] = None,
) -> RuleTestResult:
    """``validator``: a ValidatorDef, a definition validator, a dict, or just an
    ``expect`` expression string."""
    if isinstance(validator, str):
        validator = {"id": "adhoc", "expect": validator}
    d = validator_from_any(validator)
    schema = schema or OutputSchema(None)
    es = schema.expression_schema()
    problems = []
    for fld, expr in (("when", d.when), ("expect", d.expect)):
        if expr:
            problems += [f"{fld}: {i}" for i in check_expression(expr, engine, schema)]
    if problems:
        return RuleTestResult(d.id, ERRORED, False, "The rule is not valid: " + "; ".join(problems))
    try:
        cv = CompiledValidator(d, engine.compile(d.when, es) if d.when else None, engine.compile(d.expect, es))
    except ExpressionCompileError as exc:  # pragma: no cover
        return RuleTestResult(d.id, ERRORED, False, f"The rule is not valid: {exc}")
    activation = engine.activation(schema.bind(output), context)
    res, when_v, expect_v = evaluate_validator(engine, cv, activation)
    if res.outcome == PASSED:
        text = "Passed: the check is true for this output." + (
            " The 'when' condition applied." if d.when else ""
        )
    elif res.outcome == SKIPPED:
        text = "Skipped: the 'when' condition is false for this output, so the rule does not apply."
    elif res.outcome == FAILED:
        text = f"Failed: {res.message}" + (" ('when' applied)." if d.when else "")
    else:
        text = f"Errored (counts as not passed): {res.message}"
    return RuleTestResult(d.id, res.outcome, res.outcome in (PASSED, SKIPPED), text, when_v, expect_v, res)
