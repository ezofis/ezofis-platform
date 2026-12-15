"""Plain-language check builder (Phase 4, package P4-4; contract: contracts/agent-builder/checks-api.md).

A **check** is a validator of the agent definition (``id``, ``severity``, ``message``, ``rule_id``, ``when``, ``expect``) plus three optional
editor fields: ``name`` (display), ``builder`` (the plain-language form) and ``explanation`` (plain reading of an advanced check).
A check made in the builder stores BOTH the builder form and the CEL it compiles to, so it round-trips: the editor reopens the builder, the
engine runs the CEL. A check without ``builder`` is *advanced* (CEL only). The builder is the source of truth when present: saving
recompiles it and replaces any submitted ``when`` / ``expect``.

Builder form (``builder``), all JSON::

    {"v": 1, "template": "<id>",
     "scope": {"path": "quotes[].lines[]", "quantifier": "every" | "any"} | null,   # rows the check looks at
     "when": [<condition>, ...],                                                      # all must hold (AND); optional
     "params": {...}}                                                                 # per template, see TEMPLATES

Field references are strings ``<root>.<path>``: ``output.freight`` (a top-level field), ``item.qty`` (the current row of the scope, the
innermost one), ``parent.id`` (the row one level up), ``each.category`` (an element inside an aggregate's array, in ``where`` only).
A condition is ``{"field": ref, "op": op, "value": scalar | [scalars]}``. A measure is a number, a field, a count or a sum::

    {"kind": "number", "value": 4} | {"kind": "field", "field": ref}
    {"kind": "count", "array": ref, "where": [cond]} | {"kind": "sum", "array": ref, "field": "qty", "where": [cond]}

Conditions on ``output.`` fields become the check's own ``when``; conditions on ``item.`` / ``parent.`` apply per row.
Nothing here touches a database or the CEL library except ``check_checks`` (static check through the engine).
"""
from __future__ import annotations

import json
import re
from typing import Any, Mapping, Optional

from app.agent_builder.validators.schema_info import OutputSchema

BUILDER_VERSION = 1
MAX_CHECKS = 200
MAX_LIST = 200
MAX_TEXT = 500
MAX_SCOPE_DEPTH = 2
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$")
_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
CHECK_KEYS = frozenset({"id", "name", "severity", "message", "rule_id", "when", "expect", "applies_to", "builder", "explanation"})

OPERATORS: list[dict[str, Any]] = [
    {"id": "eq", "label": "is", "needs_value": True},
    {"id": "ne", "label": "is not", "needs_value": True},
    {"id": "gt", "label": "is more than", "needs_value": True},
    {"id": "gte", "label": "is at least", "needs_value": True},
    {"id": "lt", "label": "is less than", "needs_value": True},
    {"id": "lte", "label": "is at most", "needs_value": True},
    {"id": "in", "label": "is one of", "needs_value": True, "list": True},
    {"id": "not_in", "label": "is none of", "needs_value": True, "list": True},
    {"id": "empty", "label": "is empty", "needs_value": False},
    {"id": "not_empty", "label": "is not empty", "needs_value": False},
    {"id": "contains", "label": "contains", "needs_value": True},
    {"id": "starts_with", "label": "starts with", "needs_value": True},
]
_OPS = {o["id"]: o for o in OPERATORS}
_CMP = {"eq": "==", "ne": "!=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
_CMP_WORDS = {"eq": "equal", "ne": "differ from", "gt": "be more than", "gte": "be at least", "lt": "be less than", "lte": "be at most"}

MEASURE_KINDS = ("number", "field", "count", "sum")

# What the editor offers. ``params`` describes the fields the template needs (``type``: field | measure | list | number | text | table | op).
TEMPLATES: list[dict[str, Any]] = [
    {"id": "equals_lookup", "title": "Value equals a lookup value", "sentence": "{field} must equal {column} of the row of table {table} found by {key}",
     "params": [{"name": "field", "type": "field"}, {"name": "table", "type": "table"}, {"name": "key", "type": "field"}, {"name": "column", "type": "text"},
                {"name": "if_row_missing", "type": "choice", "choices": ["fail", "pass"], "default": "fail", "optional": True}]},
    {"id": "count_equals", "title": "Count of A equals count of B", "sentence": "the number of A must equal the number of B",
     "params": [{"name": "left", "type": "measure", "kinds": ["count"]}, {"name": "right", "type": "measure", "kinds": ["count"]}]},
    {"id": "value_in_list", "title": "Value is in a list", "sentence": "{field} must be one of the listed values",
     "params": [{"name": "field", "type": "field"}, {"name": "values", "type": "list"}, {"name": "negate", "type": "bool", "default": False, "optional": True}]},
    {"id": "sum_equals", "title": "Sum equals", "sentence": "the sum of A must equal B",
     "params": [{"name": "left", "type": "measure", "kinds": ["sum", "field", "number"]}, {"name": "right", "type": "measure", "kinds": ["sum", "field", "number"]}]},
    {"id": "required_when", "title": "Required when", "sentence": "{field} must be filled in when the conditions hold",
     "params": [{"name": "field", "type": "field"}], "needs_when": True},
    {"id": "none_of_category", "title": "None of a category", "sentence": "no row of {array} may have {field} in the listed values",
     "params": [{"name": "array", "type": "field"}, {"name": "field", "type": "text"}, {"name": "values", "type": "list"}]},
    {"id": "at_most", "title": "At most N", "sentence": "{measure} must be at most {max}",
     "params": [{"name": "measure", "type": "measure", "kinds": ["count", "sum", "field"]}, {"name": "max", "type": "number"},
                {"name": "op", "type": "choice", "choices": ["lte", "lt", "gte", "gt", "eq"], "default": "lte", "optional": True}]},
    {"id": "text_not_empty", "title": "Text is not empty", "sentence": "{field} must not be empty",
     "params": [{"name": "field", "type": "field"}]},
    {"id": "whole_documents_read", "title": "The whole document was read", "sentence": "every page of the documents must have been read",
     "params": []},
    {"id": "named_pages_read", "title": "Pages naming these items were read", "sentence": "every page that names one of the listed items must have been read",
     "params": [{"name": "terms", "type": "list"}]},
    {"id": "terms_addressed", "title": "Named items are addressed", "sentence": "everything the documents name must be matched or ruled out",
     "params": [{"name": "terms", "type": "list"}, {"name": "matched_list", "type": "field", "lists": True},
                {"name": "ruled_out_list", "type": "field", "lists": True}]},
]
_TEMPLATE_IDS = {t["id"] for t in TEMPLATES}


class BuilderError(Exception):
    """A builder form that cannot be compiled; ``issues`` are ``{path, message}`` with paths relative to the builder."""

    def __init__(self, issues: list[dict[str, str]]) -> None:
        self.issues = issues
        super().__init__("; ".join(i["message"] for i in issues))


def _err(path: str, message: str) -> BuilderError:
    return BuilderError([{"path": path, "message": message}])


# ------------------------------------------------------------------------------------------------------------------- literals
def lit(value: Any, path: str) -> str:
    """A CEL literal for a JSON scalar."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise _err(path, "a number is needed")
        return repr(value)
    if isinstance(value, str):
        if len(value) > MAX_TEXT:
            raise _err(path, f"at most {MAX_TEXT} characters")
        return json.dumps(value, ensure_ascii=False)  # JSON string escapes are valid CEL string escapes
    raise _err(path, "a text, number or true/false value is needed")


def lit_list(values: Any, path: str) -> str:
    if not isinstance(values, list) or not values:
        raise _err(path, "give at least one value")
    if len(values) > MAX_LIST:
        raise _err(path, f"at most {MAX_LIST} values")
    return "[" + ", ".join(lit(v, f"{path}[{i}]") for i, v in enumerate(values)) + "]"


# ----------------------------------------------------------------------------------------------------------------------- scope
class _Scope:
    """Scope variables and the schema nodes they stand for (nodes are None when the output shape is unknown)."""

    def __init__(self, builder: Mapping[str, Any], schema: OutputSchema) -> None:
        self.schema = schema
        self.arrays: list[str] = []
        self.quant = "every"
        sc = builder.get("scope")
        if sc is not None:
            if not isinstance(sc, Mapping):
                raise _err("scope", "scope must be an object")
            path = sc.get("path")
            if not isinstance(path, str) or not path.strip():
                raise _err("scope.path", "choose which rows the check looks at")
            self.arrays = [seg for seg in path.replace("[]", "").split(".") if seg]
            if not self.arrays or len(self.arrays) > MAX_SCOPE_DEPTH or not all(_IDENT.match(a) for a in self.arrays):
                raise _err("scope.path", f"a scope is a list field such as 'quotes[]' or 'quotes[].lines[]' (at most {MAX_SCOPE_DEPTH} levels)")
            q = sc.get("quantifier", "every")
            if q not in ("every", "any"):
                raise _err("scope.quantifier", "quantifier must be 'every' or 'any'")
            self.quant = q
        self.vars = [f"row{i + 1}" for i in range(len(self.arrays))]
        self.nodes: list[Optional[Mapping[str, Any]]] = []
        node: Optional[Mapping[str, Any]] = schema.json_schema if schema.known else None
        for seg in self.arrays:
            spec = ((node or {}).get("properties") or {}).get(seg) if node else None
            items = spec.get("items") if isinstance(spec, Mapping) and spec.get("type") == "array" else None
            node = items if isinstance(items, Mapping) else None
            self.nodes.append(node)

    @property
    def depth(self) -> int:
        return len(self.arrays)

    def root_node(self, root: str) -> Optional[Mapping[str, Any]]:
        if root == "output":
            return self.schema.json_schema if self.schema.known else None
        if root == "item":
            return self.nodes[-1] if self.nodes else None
        if root == "parent":
            return self.nodes[-2] if len(self.nodes) > 1 else (self.schema.json_schema if self.schema.known and self.nodes else None)
        return None


class _Ref:
    def __init__(self, root: str, parts: list[str], cel: str, node: Optional[Mapping[str, Any]]) -> None:
        self.root, self.parts, self.cel, self.node = root, parts, cel, node

    @property
    def is_array(self) -> bool:
        return bool(self.node and self.node.get("type") == "array")

    @property
    def label(self) -> str:
        return " ".join(p.replace("_", " ") for p in self.parts[-1:]) if self.parts else self.root


def _walk(node: Optional[Mapping[str, Any]], parts: list[str]) -> Optional[Mapping[str, Any]]:
    for p in parts:
        props = (node or {}).get("properties") if isinstance(node, Mapping) else None
        node = props.get(p) if isinstance(props, Mapping) else None
        if node is None:
            return None
    return node


def parse_ref(ref: Any, path: str, scope: _Scope, *, allow_each: bool = False, each_node: Optional[Mapping[str, Any]] = None) -> _Ref:
    if not isinstance(ref, str) or "." not in ref:
        raise _err(path, "choose a field")
    root, _, rest = ref.partition(".")
    parts = rest.split(".")
    if not all(_IDENT.match(p) for p in parts):
        raise _err(path, f"'{ref}' is not a field name (use letters, digits and '_')")
    if root == "output":
        cel_root, node = "output", scope.root_node("output")
    elif root == "item":
        if not scope.depth:
            raise _err(path, "this uses the current row, so choose which rows the check looks at first")
        cel_root, node = scope.vars[-1], scope.root_node("item")
    elif root == "parent":
        if scope.depth < 2:
            raise _err(path, "'parent' needs a two-level scope")
        cel_root, node = scope.vars[-2], scope.root_node("parent")
    elif root == "each" and allow_each:
        cel_root, node = "elem", each_node
    else:
        raise _err(path, f"a field starts with output., item. or parent. (not '{root}.')")
    return _Ref(root, parts, f"{cel_root}." + ".".join(parts), _walk(node, parts) if node is not None else None)


# ---------------------------------------------------------------------------------------------------------------------- pieces
def _text_present(r: _Ref) -> str:
    if r.is_array:
        return f"(has({r.cel}) && size({r.cel}) > 0)"
    return f"(has({r.cel}) && {r.cel} != null && string({r.cel}).matches(\"\\\\S\"))"


def _safe(r: _Ref) -> str:
    return f"(has({r.cel}) ? {r.cel} : null)"


def _cond(c: Any, path: str, scope: _Scope, *, allow_each: bool = False, each_node: Optional[Mapping[str, Any]] = None) -> tuple[str, str]:
    """-> (CEL, root of the field)."""
    if not isinstance(c, Mapping):
        raise _err(path, "a condition is an object with field, op and value")
    r = parse_ref(c.get("field"), f"{path}.field", scope, allow_each=allow_each, each_node=each_node)
    op = c.get("op")
    if op not in _OPS:
        raise _err(f"{path}.op", "choose how to compare")
    if op == "not_empty":
        return _text_present(r), r.root
    if op == "empty":
        return "!" + _text_present(r), r.root
    if op in ("in", "not_in"):
        expr = f"{r.cel} in {lit_list(c.get('value'), f'{path}.value')}"
        return (expr if op == "in" else f"!({expr})"), r.root
    if "value" not in c or c["value"] is None or isinstance(c["value"], (list, dict)):
        raise _err(f"{path}.value", "give a value to compare with")
    v = lit(c["value"], f"{path}.value")
    if op in _CMP:
        return f"{r.cel} {_CMP[op]} {v}", r.root
    if op == "contains":
        return f"{r.cel}.contains({v})", r.root
    return f"{r.cel}.startsWith({v})", r.root


def _conds(items: Any, path: str, scope: _Scope, **kw: Any) -> list[tuple[str, str]]:
    if items is None:
        return []
    if not isinstance(items, list) or len(items) > 20:
        raise _err(path, "conditions are a list (at most 20)")
    return [_cond(c, f"{path}[{i}]", scope, **kw) for i, c in enumerate(items)]


def _array_ref(value: Any, path: str, scope: _Scope) -> _Ref:
    r = parse_ref(value, path, scope)
    return r


def _measure(m: Any, path: str, scope: _Scope) -> tuple[str, str]:
    """-> (CEL, plain words)."""
    if not isinstance(m, Mapping):
        raise _err(path, "choose what to measure")
    kind = m.get("kind")
    if kind not in MEASURE_KINDS:
        raise _err(f"{path}.kind", "choose a number, a field, a count or a sum")
    if kind == "number":
        return lit(m.get("value"), f"{path}.value"), str(m.get("value"))
    if kind == "field":
        r = parse_ref(m.get("field"), f"{path}.field", scope)
        return r.cel, r.label
    arr = _array_ref(m.get("array"), f"{path}.array", scope)
    each_node = arr.node.get("items") if arr.node and isinstance(arr.node.get("items"), Mapping) else None
    where = _conds(m.get("where"), f"{path}.where", scope, allow_each=True, each_node=each_node)
    src = f"{arr.cel}.filter(elem, {' && '.join(c for c, _ in where)})" if where else arr.cel
    if kind == "count":
        return f"size({src})", f"the number of {arr.label}" + _where_words(m, scope)
    fld = m.get("field")
    if not isinstance(fld, str) or not _IDENT.match(fld):
        raise _err(f"{path}.field", "choose the field to add up")
    return f"sum_by({src}, {lit(fld, path)})", f"the sum of {fld.replace('_', ' ')} in {arr.label}" + _where_words(m, scope)


# ----------------------------------------------------------------------------------------------------------------------- compile
def compile_builder(builder: Any, schema: Optional[OutputSchema] = None) -> dict[str, Any]:
    """Builder form -> ``{"when": str | None, "expect": str, "summary": str, "applies_to": str | None}`` plus what the tester needs
    (``inner`` the per-row expression, ``parts`` the (label, CEL) values to show, ``arrays`` / ``vars`` / ``quantifier`` of the scope).
    Raises ``BuilderError`` (paths relative to the builder) for anything incomplete or malformed."""
    schema = schema or OutputSchema(None)
    if not isinstance(builder, Mapping):
        raise _err("", "the builder form must be an object")
    if builder.get("v", BUILDER_VERSION) != BUILDER_VERSION:
        raise _err("v", f"unknown builder version {builder.get('v')!r}")
    tid = builder.get("template")
    if tid not in _TEMPLATE_IDS:
        raise _err("template", "choose a template")
    p = builder.get("params")
    if not isinstance(p, Mapping):
        raise _err("params", "params must be an object")
    scope = _Scope(builder, schema)
    when = _conds(builder.get("when"), "when", scope)
    tmpl = next(t for t in TEMPLATES if t["id"] == tid)
    if tmpl.get("needs_when") and not when:
        raise _err("when", "say when the field is required (add at least one condition)")
    sentence: str
    parts: list[tuple[str, str]] = []  # (label, CEL) of the values the tester shows next to a failure

    if tid == "equals_lookup":
        f = parse_ref(p.get("field"), "params.field", scope)
        k = parse_ref(p.get("key"), "params.key", scope)
        table, col = p.get("table"), p.get("column")
        if not isinstance(table, str) or not table.strip():
            raise _err("params.table", "choose the table")
        if not isinstance(col, str) or not _IDENT.match(col):
            raise _err("params.column", "choose the column to compare with")
        body = f"{f.cel} == lookup({lit(table, 'params.table')}, {k.cel}).{col}"
        if p.get("if_row_missing") == "pass":
            body = f"!has_row({lit(table, 'params.table')}, {k.cel}) || {body}"
        expect = body
        parts += [(f.label, _safe(f)), (f"{col.replace('_', ' ')} in '{table}'", f"lookup({lit(table, 'params.table')}, {k.cel}).{col}")]
        sentence = f"{f.label} must equal {col.replace('_', ' ')} in table '{table}' for the row found by {k.label}"
    elif tid in ("count_equals", "sum_equals"):
        lc, lw = _measure(p.get("left"), "params.left", scope)
        rc, rw = _measure(p.get("right"), "params.right", scope)
        expect = f"{lc} == {rc}"
        parts += [(lw, lc), (rw, rc)]
        sentence = f"{lw} must equal {rw}"
    elif tid == "value_in_list":
        f = parse_ref(p.get("field"), "params.field", scope)
        vals = lit_list(p.get("values"), "params.values")
        neg = p.get("negate") is True
        parts.append((f.label, _safe(f)))
        expect = f"!({f.cel} in {vals})" if neg else f"{f.cel} in {vals}"
        shown = ", ".join(str(v) for v in p["values"][:6]) + (", ..." if len(p["values"]) > 6 else "")
        sentence = f"{f.label} must {'not ' if neg else ''}be one of: {shown}"
    elif tid == "required_when":
        f = parse_ref(p.get("field"), "params.field", scope)
        expect = _text_present(f)
        parts.append((f.label, _safe(f)))
        sentence = f"{f.label} must be filled in"
    elif tid == "none_of_category":
        arr = _array_ref(p.get("array"), "params.array", scope)
        fld = p.get("field")
        if not isinstance(fld, str) or not _IDENT.match(fld):
            raise _err("params.field", "choose the field that holds the category")
        vals = lit_list(p.get("values"), "params.values")
        expect = f"!{arr.cel}.exists(elem, elem.{fld} in {vals})"
        parts.append((f"matching rows of {arr.label}", f"{arr.cel}.filter(elem, elem.{fld} in {vals}).map(elem, elem.{fld})"))
        shown = ", ".join(str(v) for v in p["values"][:6])
        sentence = f"no row of {arr.label} may have {fld.replace('_', ' ')} {shown}"
    elif tid == "at_most":
        mc, mw = _measure(p.get("measure"), "params.measure", scope)
        op = p.get("op", "lte")
        if op not in ("lte", "lt", "gte", "gt", "eq"):
            raise _err("params.op", "choose at most, less than, at least, more than or exactly")
        expect = f"{mc} {_CMP[op]} {lit(p.get('max'), 'params.max')}"
        parts.append((mw, mc))
        sentence = f"{mw} must {_CMP_WORDS[op]} {p.get('max')}"
    elif tid == "whole_documents_read":
        expect = "whole_documents_read()"
        sentence = "every page of the documents must have been read"
    elif tid == "named_pages_read":
        terms = p.get("terms")
        expect = f"named_pages_read({lit_list(terms, 'params.terms')})"
        names = ", ".join(str(t).partition(":")[0].strip().replace("_", " ") for t in terms)
        sentence = f"every page that names {names} must have been read"
    elif tid == "terms_addressed":
        terms = p.get("terms")
        words = lit_list(terms, "params.terms")
        matched = _array_ref(p.get("matched_list"), "params.matched_list", scope)
        out = _array_ref(p.get("ruled_out_list"), "params.ruled_out_list", scope)
        expect = f"terms_addressed({words}, {matched.cel}, {out.cel})"
        names = ", ".join(str(t).partition(":")[0].strip().replace("_", " ") for t in terms)
        sentence = f"whatever the documents name of {names} must be in {matched.label} or in {out.label}"
    else:  # text_not_empty
        f = parse_ref(p.get("field"), "params.field", scope)
        expect = _text_present(f)
        parts.append((f.label, _safe(f)))
        sentence = f"{f.label} must not be empty"

    inner_parts_when = [c for c, root in when if root != "output"]
    row_when = inner_parts_when
    out_when = [c for c, root in when if root == "output"]
    if row_when:
        w = " && ".join(row_when)
        expect = f"(!({w}) || ({expect}))" if scope.quant == "every" else f"(({w}) && ({expect}))"
    inner = expect
    for depth in range(scope.depth, 0, -1):
        arr_cel = f"output.{scope.arrays[0]}" if depth == 1 else f"{scope.vars[depth - 2]}.{scope.arrays[depth - 1]}"
        method = "all" if scope.quant == "every" else "exists"
        expect = f"{arr_cel}.{method}({scope.vars[depth - 1]}, {expect})"
    if scope.depth:
        sentence = f"For {'every' if scope.quant == 'every' else 'at least one'} row of {scope.arrays[-1]}: {sentence}"
    if when:
        sentence += " (only when " + "; ".join(_when_words(c, scope) for c in builder["when"]) + ")"
    applies = scope.arrays[0] if scope.arrays else None
    return {"when": " && ".join(out_when) or None, "expect": expect, "summary": sentence[0].upper() + sentence[1:] + ".", "applies_to": applies,
            "inner": inner, "parts": parts, "arrays": list(scope.arrays), "vars": list(scope.vars), "quantifier": scope.quant}


def _where_words(m: Mapping[str, Any], scope: _Scope) -> str:
    conds = m.get("where") or []
    return " where " + " and ".join(_when_words(c, scope) for c in conds) if conds else ""


def _when_words(c: Mapping[str, Any], scope: _Scope) -> str:
    op = _OPS.get(c.get("op"), {}).get("label", str(c.get("op")))
    field = str(c.get("field", "")).split(".", 1)[-1].replace("_", " ").replace(".", " ")
    value = c.get("value")
    if isinstance(value, list):
        value = ", ".join(str(v) for v in value[:6])
    return f"{field} {op}" + ("" if value is None else f" {value}")


# ----------------------------------------------------------------------------------------------------------- list of checks
def slug_id(name: str, taken: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9]+", "-", name).strip("-").upper()[:40] or "CHECK"
    cand, n = base, 2
    while cand.lower() in taken:
        cand, n = f"{base}-{n}", n + 1
    return cand


def normalize_checks(value: Any, schema: Optional[OutputSchema] = None) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """The submitted list of checks as stored validators. Builder checks are recompiled (the builder wins).
    -> (checks, issues) with issue paths ``checks[i]...``; checks is empty when there are issues."""
    schema = schema or OutputSchema(None)
    if not isinstance(value, list):
        return [], [{"path": "checks", "message": "checks must be a list"}]
    if len(value) > MAX_CHECKS:
        return [], [{"path": "checks", "message": f"at most {MAX_CHECKS} checks"}]
    issues: list[dict[str, str]] = []
    out: list[dict[str, Any]] = []
    taken: set[str] = {str(c["id"]).lower() for c in value if isinstance(c, Mapping) and isinstance(c.get("id"), str) and c["id"].strip()}
    seen: set[str] = set()
    for i, raw in enumerate(value):
        p = f"checks[{i}]"
        if not isinstance(raw, Mapping):
            issues.append({"path": p, "message": "each check must be an object"})
            continue
        for k in raw:
            if k not in CHECK_KEYS and k != "plain":  # ``plain`` is the read-only reading the editor view adds; it is ignored when sent back
                issues.append({"path": f"{p}.{k}", "message": f"unknown field '{k}'"})
        c: dict[str, Any] = {}
        name = raw.get("name")
        if name is not None:
            if not isinstance(name, str) or len(name) > 120:
                issues.append({"path": f"{p}.name", "message": "the name is text of at most 120 characters"})
            elif name.strip():
                c["name"] = name.strip()
        cid = raw.get("id")
        if cid is None or (isinstance(cid, str) and not cid.strip()):
            if not c.get("name"):
                issues.append({"path": f"{p}.name", "message": "give the check a name"})
                continue
            cid = slug_id(c["name"], taken)
            taken.add(cid.lower())
        if not isinstance(cid, str) or not ID_RE.match(cid):
            issues.append({"path": f"{p}.id", "message": "an id is 1 to 64 letters, digits, '_', '.' or '-'"})
            continue
        if cid.lower() in seen:
            issues.append({"path": f"{p}.id", "message": f"duplicate check id '{cid}'"})
            continue
        seen.add(cid.lower())
        c["id"] = cid
        sev = raw.get("severity", "error")
        if sev not in ("error", "warn"):
            issues.append({"path": f"{p}.severity", "message": "severity is 'error' (blocks the answer) or 'warn' (shown only)"})
            sev = "error"
        c["severity"] = sev
        for k, limit in (("message", 1000), ("rule_id", 64), ("applies_to", 200), ("explanation", 2000)):
            v = raw.get(k)
            if v is None or v == "":
                continue
            if not isinstance(v, str) or len(v) > limit:
                issues.append({"path": f"{p}.{k}", "message": f"{k.replace('_', ' ')} is text of at most {limit} characters"})
            else:
                c[k] = v.strip()
        builder = raw.get("builder")
        if builder is not None:
            try:
                comp = compile_builder(builder, schema)
            except BuilderError as exc:
                issues += [{"path": f"{p}.builder" + (f".{i['path']}" if i["path"] else ""), "message": i["message"]} for i in exc.issues]
                continue
            c["builder"] = dict(builder)
            c["expect"] = comp["expect"]
            if comp["when"]:
                c["when"] = comp["when"]
            if not c.get("applies_to") and comp["applies_to"]:
                c["applies_to"] = comp["applies_to"]
            c.pop("explanation", None)
            if not c.get("message"):
                c["message"] = comp["summary"]
        else:
            expect = raw.get("expect")
            if not isinstance(expect, str) or not expect.strip():
                issues.append({"path": f"{p}.expect", "message": "write the check (or build it with a template)"})
                continue
            c["expect"] = expect.strip()
            w = raw.get("when")
            if isinstance(w, str) and w.strip():
                c["when"] = w.strip()
            elif w not in (None, ""):
                issues.append({"path": f"{p}.when", "message": "'when' is a condition written as text"})
        out.append(c)
    return ([] if issues else out), issues


def plain_summary(check: Mapping[str, Any], schema: Optional[OutputSchema] = None, shipped: Optional[Mapping[str, Any]] = None) -> dict[str, Any]:
    """The plain-language reading of one stored check: ``{kind: builder|advanced, text, source}`` (``text`` None when unknown)."""
    b = check.get("builder")
    if isinstance(b, Mapping):
        try:
            return {"kind": "builder", "text": compile_builder(b, schema)["summary"], "source": "builder"}
        except BuilderError:
            return {"kind": "builder", "text": None, "source": None}
    if check.get("explanation"):
        return {"kind": "advanced", "text": check["explanation"], "source": "saved"}
    hit = (shipped or {}).get(check.get("id", ""))
    if isinstance(hit, Mapping) and hit.get("text") and hit.get("hash") == expression_hash(check):
        return {"kind": "advanced", "text": hit["text"], "source": "shipped"}
    return {"kind": "advanced", "text": None, "source": None}


def expression_hash(check: Mapping[str, Any]) -> str:
    import hashlib

    return hashlib.sha1(f"{check.get('when') or ''}\n{check.get('expect') or ''}".encode()).hexdigest()[:12]


# --------------------------------------------------------------------------------------------------------------- field picker
def field_catalog(schema: OutputSchema) -> list[dict[str, Any]]:
    """Every field of the output schema for the picker: ``{path, label, type, array: bool, in_array: <path of the innermost enclosing
    list or null>, relative: <path inside that list>, enum?}``. Paths use ``[]`` for list items (``quotes[].lines[].qty``)."""
    out: list[dict[str, Any]] = []

    def walk(node: Mapping[str, Any], prefix: str, arr: Optional[str], rel: str, depth: int) -> None:
        if depth > 6 or not isinstance(node.get("properties"), Mapping):
            return
        for name, spec in node["properties"].items():
            if not isinstance(spec, Mapping) or not _IDENT.match(name):
                continue
            path = f"{prefix}{name}"
            rpath = f"{rel}{name}"
            typ = spec.get("type") if isinstance(spec.get("type"), str) else "any"
            is_arr = typ == "array"
            entry: dict[str, Any] = {"path": path + ("[]" if is_arr else ""), "label": name.replace("_", " "), "type": typ, "array": is_arr,
                                     "in_array": arr, "relative": rpath}
            if isinstance(spec.get("enum"), list):
                entry["enum"] = spec["enum"][:50]
            if isinstance(spec.get("description"), str):
                entry["description"] = spec["description"][:200]
            out.append(entry)
            items = spec.get("items") if is_arr else None
            if is_arr and isinstance(items, Mapping) and isinstance(items.get("properties"), Mapping):
                walk(items, path + "[].", path + "[]", "", depth + 1)
            elif typ == "object":
                walk(spec, path + ".", arr, rpath + ".", depth + 1)

    if schema.json_schema:
        walk(schema.json_schema, "", None, "", 0)
    return out


# ------------------------------------------------------------------------------------------------------- save-time validation
def prepare_save(head_definition: Mapping[str, Any], value: Any) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    """What a Save of the checks section does before anything is stored: normalize (builder checks recompiled), then the same static
    checks an import runs on validators (CEL parse and types, unknown field names with a hint). Unknown rule ids and tables are NOT
    checked here: like for every edit they are publish checks (``publish_check`` in ``validators/adapter.py``).
    -> (checks, issues)."""
    from app.agent_builder.validators.integration import get_default_engine
    from app.agent_builder.validators.model import validator_from_any
    from app.agent_builder.validators.runner import ValidatorSet

    schema = OutputSchema((head_definition.get("output") or {}).get("json_schema"))
    checks, issues = normalize_checks(value, schema)
    if issues:
        return [], issues
    index = {c["id"]: i for i, c in enumerate(checks)}
    try:
        defs = [validator_from_any(c) for c in checks]
    except ValueError as exc:
        return [], [{"path": "checks", "message": str(exc)}]
    for vi in ValidatorSet.check(defs, schema, get_default_engine()):
        i = index.get(vi.validator_id, 0)
        built = isinstance(checks[i].get("builder"), Mapping)
        issues.append({"path": f"checks[{i}]." + ("builder" if built else vi.field), "message": f"{vi.issue}" + (" (in the check built from the template)" if built else "")})
    return ([] if issues else checks), issues


def diff_checks(a: list[dict[str, Any]], b: list[dict[str, Any]]) -> dict[str, Any]:
    am, bm = {c["id"]: c for c in a}, {c["id"]: c for c in b}
    changed = []
    for cid in bm:
        if cid in am and am[cid] != bm[cid]:
            changed.append({"id": cid, "fields": [k for k in sorted(set(am[cid]) | set(bm[cid])) if am[cid].get(k) != bm[cid].get(k)]})
    added, removed = [c for c in bm if c not in am], [c for c in am if c not in bm]
    return {"changed": bool(added or removed or changed), "added": added, "removed": removed, "changed_items": changed}
