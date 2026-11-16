"""Computed fields: ``computed: <expression>`` on output properties, at any depth.

The platform evaluates them over the output *after* the model has answered and
validators have not yet run, in schema order (a later field may use an earlier
one). The model's own value, if any, is replaced. Money in cents, rounding half
up, via the same platform functions.

Where a ``computed`` may sit:

* a top-level property (as in Phase 1): variables ``output`` and every top-level property;
* a property of a nested object (``header.total``) or of the objects in an array
  (``quotes[].lines[].line_total``): the expression runs ONCE PER ELEMENT with the extra variables
  ``item`` (the object that holds the field), ``parent`` (the object one level up: the enclosing array
  element or object, or the whole output for a first-level item) and ``index`` (0-based position in the nearest
  enclosing array; 0 for a plain nested object).

Evaluation order is the schema order, depth first: an object's properties go in the order written, and an object
or array property is descended into (every element) before the property's own ``computed``. So a line's total is
set before the quote's subtotal that sums the lines, and a top-level ``quote_1_total`` written after ``quotes`` can
read ``quotes[0].total``. A nested expression that reads a LATER computed sibling through ``item`` is a publish
error. An array or object that is absent, null or empty simply has nothing to compute.
"""
from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from typing import Any, Mapping, Optional

from app.agent_builder.validators.engine import EvalContext, ExpressionEngine
from app.agent_builder.validators.results import ExpressionIssue, ValidatorIssue
from app.agent_builder.validators.schema_info import ComputedEntry, OutputSchema, _object_node
from app.agent_builder.validators.static_checks import check_expression, tokenize


@dataclass(frozen=True)
class ComputedResult:
    output: dict[str, Any]  # a copy with the computed values set
    issues: tuple[dict[str, str], ...] = field(default_factory=tuple)  # {rule_id, path, message}
    changed: tuple[str, ...] = ()  # fields whose value differs from what the model gave (paths like quotes[0].subtotal)

    @property
    def ok(self) -> bool:
        return not self.issues


def _used_before_computed(entry: ComputedEntry) -> list[str]:
    """Siblings read through ``item.<name>`` that are computed later (or are this very field)."""
    owner = entry.item_schema
    if owner is None:
        return []
    props = list(owner.get("properties", {}))
    me = props.index(entry.name) if entry.name in props else -1
    later = {
        n
        for i, n in enumerate(props)
        if isinstance(owner["properties"][n], Mapping) and isinstance(owner["properties"][n].get("computed"), str) and i >= me
    }
    toks = tokenize(entry.expression)
    bad = []
    for i, t in enumerate(toks[:-2]):
        if t.kind == "ident" and t.text == "item" and (i == 0 or toks[i - 1].text != ".") and toks[i + 1].text == "." and toks[i + 2].kind == "ident":
            if toks[i + 2].text in later and toks[i + 2].text not in bad:
                bad.append(toks[i + 2].text)
    return bad


def check_computed(
    schema: OutputSchema, engine: ExpressionEngine, *, known_rule_ids=None, known_tables=None
) -> list[ValidatorIssue]:
    out: list[ValidatorIssue] = []
    for e in schema.computed_entries():
        # validator_id carries the schema path of the property so the publish issue points at
        # output.json_schema.properties.<validator_id after "computed:">.computed (nested: ...quotes.items.properties.x.computed)
        vid = f"computed:{e.json_pointer_path}"
        scope = None
        if e.nested:
            scope = {"item": e.item_schema}
            if e.parent_schema is not None:
                scope["parent"] = e.parent_schema
        for issue in check_expression(
            e.expression, engine, schema, known_rule_ids=known_rule_ids, known_tables=known_tables,
            expect_bool=False, scope=scope,
        ):
            out.append(ValidatorIssue(vid, "computed", issue))
        for name in _used_before_computed(e):
            out.append(
                ValidatorIssue(
                    vid, "computed",
                    ExpressionIssue(f"item.{name} is computed after (or is) this field; write '{name}' above '{e.name}' in the schema", code="order"),
                )
            )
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


def _join(prefix: str, name: str) -> str:
    return f"{prefix}.{name}" if prefix else name


def compute_fields(
    schema: OutputSchema,
    output: Mapping[str, Any],
    engine: ExpressionEngine,
    context: Optional[EvalContext] = None,
) -> ComputedResult:
    result = copy.deepcopy(dict(output))
    issues: list[dict[str, str]] = []
    changed: list[str] = []
    entries = {e.path: e for e in schema.computed_entries()}
    compiled: dict[tuple[str, ...], Any] = {}  # one compile per property, not per element
    broken: set[tuple[str, ...]] = set()

    def run_one(e: ComputedEntry, container: dict[str, Any], scope_objs: list[Any], index: int, disp: str) -> None:
        rule_id = f"computed:{e.label}"
        path = _join(disp, e.name)
        if e.path in broken:
            return
        if e.path not in compiled:
            try:
                compiled[e.path] = engine.compile(e.expression, schema.expression_schema(scoped=e.nested))
            except Exception as exc:  # compile problems are publish-time errors; report, do not crash a run
                broken.add(e.path)
                issues.append({"rule_id": rule_id, "path": path, "message": f"expression is invalid: {exc}"})
                return
        data = schema.bind(result)
        if e.nested:
            data["item"] = container
            data["parent"] = scope_objs[-2] if len(scope_objs) > 1 else result
            data["index"] = index
        res = engine.evaluate(compiled[e.path], engine.activation(data, context))
        if res.is_error:
            issues.append({"rule_id": rule_id, "path": path, "message": f"could not be computed: {res.error.message}"})  # type: ignore[union-attr]
            return
        value = res.value
        problem = _fits(e.spec, value)
        if problem:
            issues.append({"rule_id": rule_id, "path": path, "message": f"computed value {problem}"})
            return
        if isinstance(value, float) and value.is_integer() and e.spec.get("type") == "integer":
            value = int(value)
        if container.get(e.name) != value:
            changed.append(path)
        container[e.name] = value

    def walk(node: Mapping[str, Any], container: dict[str, Any], scope_objs: list[Any], schema_path: tuple[str, ...], index: int, disp: str) -> None:
        for name, spec in node.get("properties", {}).items():
            child, is_array = _object_node(spec)
            if child is not None:
                value = container.get(name)
                if is_array and isinstance(value, list):
                    for i, el in enumerate(value):
                        if isinstance(el, dict):
                            walk(child, el, scope_objs + [el], schema_path + (name, "[]"), i, f"{_join(disp, name)}[{i}]")
                elif not is_array and isinstance(value, dict):
                    walk(child, value, scope_objs + [value], schema_path + (name,), 0, _join(disp, name))
            e = entries.get(schema_path + (name,))
            if e is not None:
                run_one(e, container, scope_objs, index, disp)

    if schema.json_schema:
        walk(schema.json_schema, result, [result], (), 0, "")
    return ComputedResult(result, tuple(issues), tuple(changed))
