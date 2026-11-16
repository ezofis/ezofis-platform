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

Evaluation order is by DEPENDENCY, never by key order (a JSONB round trip does not keep the key order of a stored
schema). Each expression is scanned for the fields it reads (``item.x``, ``parent.x``, ``output.a.b``, a top-level
name, ``quotes[0].total``, through array items); a field that reads another computed field is evaluated after it.
Reading a container (``item.lines``) depends on the computed fields inside it whose NAME appears in the expression
(``sum_by(item.lines, "line_total")``, ``l.line_total``). Fields with no dependency between them keep the schema's
declared order (children of an object/array before the property's own ``computed``). Every field is evaluated for
all its elements before the next one. A loop (``a`` reads ``b`` reads ``a``) is a publish error naming the fields
and, at run time, an issue on each field in it. Not seen by the scan: reads through a bare ``output`` / ``item`` /
``parent`` passed whole to a function (use a named field).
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


_ROOT = ()


def _node_items(node: Any) -> Optional[Mapping[str, Any]]:
    items = node.get("items") if isinstance(node, Mapping) else None
    return items if isinstance(node, Mapping) and node.get("type") == "array" and isinstance(items, Mapping) else None


def _parent_path(item_path: tuple[str, ...]) -> tuple[str, ...]:
    p = item_path[:-1] if item_path and item_path[-1] == "[]" else item_path
    return p[:-1]


def _reads(entry: ComputedEntry, schema: OutputSchema) -> tuple[list[tuple[str, ...]], set[str]]:
    """(schema paths the expression reads, names/strings mentioned in it)."""
    toks = tokenize(entry.expression)
    root = schema.json_schema or {}
    props = schema.properties
    mentioned = {t.text for t in toks if t.kind == "ident"} | {t.text.strip("'\"") for t in toks if t.kind == "str"}
    item_path = entry.path[:-1]
    starts: dict[str, tuple[Any, tuple[str, ...]]] = {"output": (root, _ROOT)}
    if entry.nested:
        starts["item"] = (entry.item_schema, item_path)
        starts["parent"] = (entry.parent_schema or root, _parent_path(item_path))
    reads: list[tuple[str, ...]] = []
    n = len(toks)
    for i, t in enumerate(toks):
        if t.kind != "ident" or (i > 0 and toks[i - 1].text == "."):
            continue
        if t.text in starts:
            node, path = starts[t.text]
        elif t.text in props and not (entry.nested and t.text in ("item", "parent", "index")) and not (i + 1 < n and toks[i + 1].text == "("):
            node, path = props[t.text], (t.text,)
        else:
            continue
        j = i + 1
        while j < n:
            if toks[j].text == "[":  # index: skip to the closing bracket
                depth = 0
                while j < n:
                    depth += (toks[j].text == "[") - (toks[j].text == "]")
                    j += 1
                    if depth == 0:
                        break
                continue
            if toks[j].text == "." and j + 1 < n and toks[j + 1].kind == "ident" and not (j + 2 < n and toks[j + 2].text == "("):
                seg = toks[j + 1].text
                items = _node_items(node)
                if items is not None:
                    node, path = items, path + ("[]",)
                props_here = node.get("properties") if isinstance(node, Mapping) else None
                if not isinstance(props_here, Mapping) or seg not in props_here:
                    break
                node, path = props_here[seg], path + (seg,)
                j += 2
                continue
            break
        reads.append(path)
    return reads, mentioned


def computed_dependencies(schema: OutputSchema, entries: Optional[list[ComputedEntry]] = None) -> dict[tuple[str, ...], set[tuple[str, ...]]]:
    """``{entry path: paths of the computed entries it reads}`` (never itself)."""
    entries = entries if entries is not None else schema.computed_entries()
    out: dict[tuple[str, ...], set[tuple[str, ...]]] = {}
    for e in entries:
        reads, mentioned = _reads(e, schema)
        deps: set[tuple[str, ...]] = set()
        for f in entries:
            if f.path == e.path:
                continue
            for r in reads:
                if f.path == r or r[: len(f.path)] == f.path:  # reads F itself, or something inside F's value
                    deps.add(f.path)
                elif f.path[: len(r)] == r and f.name in mentioned:  # reads a container that holds F, and names it
                    deps.add(f.path)
        out[e.path] = deps
    return out


def _label(path: tuple[str, ...]) -> str:
    out = ""
    for seg in path:
        out += seg if seg == "[]" else (("." if out else "") + seg)
    return out


def order_computed(schema: OutputSchema) -> tuple[list[ComputedEntry], list[list[str]]]:
    """(entries in evaluation order, loops). A loop is the list of field labels in it, first label repeated at the end.
    Entries in a loop are returned last, in declared order."""
    entries = schema.computed_entries()
    deps = computed_dependencies(schema, entries)
    pos = {e.path: i for i, e in enumerate(entries)}
    by_path = {e.path: e for e in entries}
    done: list[tuple[str, ...]] = []
    placed: set[tuple[str, ...]] = set()
    remaining = [e.path for e in entries]
    while remaining:
        ready = [p for p in remaining if deps[p] <= placed]
        if not ready:
            break
        p = min(ready, key=pos.__getitem__)  # declared order among the independent ones
        done.append(p)
        placed.add(p)
        remaining.remove(p)
    loops: list[list[str]] = []
    if remaining:
        left = set(remaining)
        seen: set[tuple[str, ...]] = set()
        for start in remaining:
            if start in seen:
                continue
            trail: list[tuple[str, ...]] = []
            cur = start
            while cur not in trail:
                trail.append(cur)
                nxt = sorted((d for d in deps[cur] if d in left), key=pos.__getitem__)
                if not nxt:
                    break
                cur = nxt[0]
            else:
                loop = trail[trail.index(cur):]
                loops.append([_label(p) for p in loop] + [_label(loop[0])])
                seen.update(loop)
            seen.add(start)
        done.extend(remaining)
    return [by_path[p] for p in done], loops


def check_computed(
    schema: OutputSchema, engine: ExpressionEngine, *, known_rule_ids=None, known_tables=None
) -> list[ValidatorIssue]:
    out: list[ValidatorIssue] = []
    ordered, loops = order_computed(schema)
    by_label = {e.label: e for e in ordered}
    for loop in loops:
        first = by_label[loop[0]]
        out.append(ValidatorIssue(
            f"computed:{first.json_pointer_path}", "computed",
            ExpressionIssue("computed fields depend on each other in a loop: " + " -> ".join(loop), code="cycle"),
        ))
    for e in ordered:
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


def _containers(entry: ComputedEntry, result: dict[str, Any]):
    """(container, scope objects outermost first, index, display path) for every element that holds the field."""

    def rec(obj, scope_objs, segs, index, disp):
        if not segs:
            yield obj, scope_objs, index, disp
            return
        name, rest = segs[0], segs[1:]
        val = obj.get(name)
        if rest and rest[0] == "[]":
            if isinstance(val, list):
                for i, el in enumerate(val):
                    if isinstance(el, dict):
                        yield from rec(el, scope_objs + [el], rest[1:], i, f"{_join(disp, name)}[{i}]")
        elif isinstance(val, dict):
            yield from rec(val, scope_objs + [val], rest, index, _join(disp, name))

    yield from rec(result, [result], entry.path[:-1], 0, "")


def compute_fields(
    schema: OutputSchema,
    output: Mapping[str, Any],
    engine: ExpressionEngine,
    context: Optional[EvalContext] = None,
) -> ComputedResult:
    result = copy.deepcopy(dict(output))
    issues: list[dict[str, str]] = []
    changed: list[str] = []
    ordered, loops = order_computed(schema)
    in_loop = {label for loop in loops for label in loop}
    for loop in loops:
        for label in dict.fromkeys(loop):
            issues.append({"rule_id": f"computed:{label}", "path": label,
                           "message": "could not be computed: computed fields depend on each other in a loop: " + " -> ".join(loop)})

    for e in ordered:
        if e.label in in_loop:
            continue
        rule_id = f"computed:{e.label}"
        try:  # one compile per property, not per element; bad expressions are publish-time errors, report here
            compiled = engine.compile(e.expression, schema.expression_schema(scoped=e.nested))
        except Exception as exc:
            issues.append({"rule_id": rule_id, "path": e.label, "message": f"expression is invalid: {exc}"})
            continue
        for container, scope_objs, index, disp in _containers(e, result):
            path = _join(disp, e.name)
            data = schema.bind(result)
            if e.nested:
                data["item"] = container
                data["parent"] = scope_objs[-2] if len(scope_objs) > 1 else result
                data["index"] = index
            res = engine.evaluate(compiled, engine.activation(data, context))
            if res.is_error:
                issues.append({"rule_id": rule_id, "path": path, "message": f"could not be computed: {res.error.message}"})  # type: ignore[union-attr]
                continue
            value = res.value
            problem = _fits(e.spec, value)
            if problem:
                issues.append({"rule_id": rule_id, "path": path, "message": f"computed value {problem}"})
                continue
            if isinstance(value, float) and value.is_integer() and e.spec.get("type") == "integer":
                value = int(value)
            if container.get(e.name) != value:
                changed.append(path)
            container[e.name] = value
    return ComputedResult(result, tuple(issues), tuple(changed))
