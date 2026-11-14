"""Computed fields: ``computed: <expression>`` on top-level output properties.

The platform evaluates them over the output *after* the model has answered and
validators have not yet run, in schema order (a later field may use an earlier
one). The model's own value, if any, is replaced. Money in cents, rounding half
up, via the same platform functions. Top-level properties only in Phase 1.
"""
from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

from app.agent_builder.validators.engine import EvalContext, ExpressionEngine
from app.agent_builder.validators.results import ValidatorIssue
from app.agent_builder.validators.schema_info import OutputSchema
from app.agent_builder.validators.static_checks import check_expression


@dataclass(frozen=True)
class ComputedResult:
    output: dict[str, Any]  # a copy with the computed values set
    issues: tuple[dict[str, str], ...] = field(default_factory=tuple)  # {rule_id, path, message}
    changed: tuple[str, ...] = ()  # fields whose value differs from what the model gave

    @property
    def ok(self) -> bool:
        return not self.issues


def check_computed(
    schema: OutputSchema, engine: ExpressionEngine, *, known_rule_ids=None, known_tables=None
) -> list[ValidatorIssue]:
    out: list[ValidatorIssue] = []
    for name, expr in schema.computed_fields().items():
        for issue in check_expression(
            expr, engine, schema, known_rule_ids=known_rule_ids, known_tables=known_tables, expect_bool=False
        ):
            out.append(ValidatorIssue(f"computed:{name}", "computed", issue))
    return out


def _fits(spec: Any, value: Any) -> Optional[str]:
    t = spec.get("type") if isinstance(spec, Mapping) else None
    if t == "integer" and not (isinstance(value, int) and not isinstance(value, bool)):
        if isinstance(value, float) and value.is_integer():
            return None
        return "must be a whole number"
    if t == "number" and (isinstance(value, bool) or not isinstance(value, (int, float))):
        return "must be a number"
    if t == "string" and not isinstance(value, str):
        return "must be text"
    if t == "boolean" and not isinstance(value, bool):
        return "must be true or false"
    return None


def compute_fields(
    schema: OutputSchema,
    output: Mapping[str, Any],
    engine: ExpressionEngine,
    context: Optional[EvalContext] = None,
) -> ComputedResult:
    result = copy.deepcopy(dict(output))
    issues: list[dict[str, str]] = []
    changed: list[str] = []
    props = schema.properties
    for name, expr in schema.computed_fields().items():
        try:
            compiled = engine.compile(expr, schema.expression_schema())
        except Exception as exc:  # compile problems are publish-time errors; report, do not crash a run
            issues.append({"rule_id": f"computed:{name}", "path": name, "message": f"expression is invalid: {exc}"})
            continue
        res = engine.evaluate(compiled, engine.activation(schema.bind(result), context))
        if res.is_error:
            issues.append(
                {"rule_id": f"computed:{name}", "path": name, "message": f"could not be computed: {res.error.message}"}  # type: ignore[union-attr]
            )
            continue
        value = res.value
        problem = _fits(props.get(name), value)
        if problem:
            issues.append({"rule_id": f"computed:{name}", "path": name, "message": f"computed value {problem}"})
            continue
        if isinstance(value, float) and value.is_integer() and props[name].get("type") == "integer":
            value = int(value)
        if result.get(name) != value:
            changed.append(name)
        result[name] = value
    return ComputedResult(result, tuple(issues), tuple(changed))
