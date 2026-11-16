"""Publish-time (and save-time) static checks of expressions.

1. Syntax and types: the engine compiles the expression (positions included).
2. Unknown fields: member chains such as ``output.lines.all(l, l.cod == ...)``
   are walked against the output JSON Schema; ``cod`` is reported with a
   "did you mean" hint. Comprehension variables are bound to the item schema of
   the list they iterate. Chains that leave the known schema are not checked.
3. Unknown rule ids: string literals in ``has_rule(output, "X")`` must be in the
   supplied set of rule ids (when given).
4. Unknown tables: first argument of ``lookup("T", ...)`` and ``has_row("T", ...)`` when a set is given.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import dataclass
from typing import Any, Collection, Iterator, Mapping, Optional

from app.agent_builder.validators.engine import ExpressionCompileError, ExpressionEngine
from app.agent_builder.validators.results import ExpressionIssue
from app.agent_builder.validators.schema_info import OutputSchema

MACROS = {"all", "exists", "exists_one", "filter", "map"}
_LIST_KEEPING = {"filter"}


@dataclass(frozen=True)
class _Tok:
    kind: str  # ident | str | punct
    text: str
    pos: int


_TOKEN_RE = re.compile(
    r"""(?P<ws>\s+)
      |(?P<str>[rRbB]?(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"))
      |(?P<num>\d[\w.]*)
      |(?P<ident>[A-Za-z_][A-Za-z0-9_]*)
      |(?P<punct>.)""",
    re.VERBOSE | re.DOTALL,
)


def tokenize(expr: str) -> list[_Tok]:
    out = []
    for m in _TOKEN_RE.finditer(expr):
        kind = m.lastgroup
        if kind in ("ws", "num"):
            continue
        out.append(_Tok(kind, m.group(), m.start()))  # type: ignore[arg-type]
    return out


def _unquote(lit: str) -> str:
    return lit.lstrip("rRbB")[1:-1]


def line_col(expr: str, pos: int) -> tuple[int, int]:
    before = expr[:pos]
    return before.count("\n") + 1, pos - (before.rfind("\n") + 1) + 1


def _matching_paren(toks: list[_Tok], open_idx: int) -> Optional[int]:
    depth = 0
    for k in range(open_idx, len(toks)):
        if toks[k].kind == "punct" and toks[k].text == "(":
            depth += 1
        elif toks[k].kind == "punct" and toks[k].text == ")":
            depth -= 1
            if depth == 0:
                return k
    return None


def _items_node(node: Any) -> Optional[Mapping[str, Any]]:
    if isinstance(node, Mapping) and node.get("type") == "array" and isinstance(node.get("items"), Mapping):
        return node["items"]
    return None


def _field_issue(expr: str, tok: _Tok, name: str, owner: str, props: Mapping[str, Any]) -> ExpressionIssue:
    hint = difflib.get_close_matches(name, list(props), n=1)
    line, col = line_col(expr, tok.pos)
    msg = f"unknown field '{name}' on {owner}"
    msg += f" (did you mean '{hint[0]}'?)" if hint else f" (known fields: {', '.join(sorted(props)[:12])})"
    return ExpressionIssue(msg, line, col, "unknown_field")


def check_fields(
    expr: str, schema: OutputSchema, scope: Optional[Mapping[str, Any]] = None
) -> list[ExpressionIssue]:
    """``scope``: extra variables bound to schema nodes (``item``, ``parent`` of a nested computed field)."""
    if not schema.known:
        return []
    toks = tokenize(expr)
    root: Mapping[str, Any] = schema.json_schema or {}
    props = schema.properties
    bound: dict[str, Any] = dict(scope or {})
    issues: list[ExpressionIssue] = []
    n = len(toks)
    i = 0
    while i < n:
        t = toks[i]
        prev_dot = i > 0 and toks[i - 1].text == "."
        if t.kind != "ident" or prev_dot:
            i += 1
            continue
        # chain start
        if t.text == "output":
            node: Any = root
            owner = "output"
        elif t.text in bound:
            node, owner = bound[t.text], t.text
        elif t.text in props and not (i + 1 < n and toks[i + 1].text == "("):
            node, owner = props[t.text], t.text
        else:
            i += 1
            continue
        j = i + 1
        while j + 1 < n and toks[j].text == "." and toks[j + 1].kind == "ident":
            seg = toks[j + 1]
            if j + 2 < n and toks[j + 2].text == "(":  # method call or macro
                if seg.text in MACROS and j + 3 < n and toks[j + 3].kind == "ident":
                    items = _items_node(node)
                    if items is not None:
                        bound[toks[j + 3].text] = items
                keep = seg.text in _LIST_KEEPING and _items_node(node) is not None
                close = _matching_paren(toks, j + 2)
                if not keep or close is None:
                    break
                j = close + 1  # carry on after the call: filter(...) is still the same list
                continue
            if isinstance(node, Mapping) and isinstance(node.get("properties"), dict):
                nprops = node["properties"]
                if seg.text not in nprops and node.get("additionalProperties") is not True:
                    issues.append(_field_issue(expr, seg, seg.text, owner, nprops))
                    break
                node = nprops.get(seg.text)
                owner = seg.text
            else:
                break
            j += 2
        i += 1  # arguments inside calls are scanned by the outer loop
    return issues


def _literal_args(expr: str, func: str) -> Iterator[tuple[int, str, _Tok]]:
    """(arg index, literal, token) for string literal args of ``func(...)`` calls."""
    toks = tokenize(expr)
    for i, t in enumerate(toks):
        if t.kind == "ident" and t.text == func and i + 1 < len(toks) and toks[i + 1].text == "(" and (
            i == 0 or toks[i - 1].text != "."
        ):
            depth, arg = 0, 0
            for u in toks[i + 1 :]:
                if u.text in "([{" and u.kind == "punct":
                    depth += 1
                elif u.text in ")]}" and u.kind == "punct":
                    depth -= 1
                    if depth == 0:
                        break
                elif u.text == "," and depth == 1:
                    arg += 1
                elif u.kind == "str" and depth == 1:
                    yield arg, _unquote(u.text), u


def check_references(
    expr: str,
    known_rule_ids: Optional[Collection[str]] = None,
    known_tables: Optional[Collection[str]] = None,
) -> list[ExpressionIssue]:
    issues: list[ExpressionIssue] = []
    if known_rule_ids is not None:
        for arg, lit, tok in _literal_args(expr, "has_rule"):
            if arg == 1 and lit not in known_rule_ids:
                line, col = line_col(expr, tok.pos)
                issues.append(ExpressionIssue(f"unknown rule id '{lit}'", line, col, "unknown_rule"))
    if known_tables is not None:
        for func in ("lookup", "has_row"):
            for arg, lit, tok in _literal_args(expr, func):
                if arg == 0 and lit not in known_tables:
                    line, col = line_col(expr, tok.pos)
                    issues.append(ExpressionIssue(f"unknown table '{lit}'", line, col, "unknown_table"))
    return issues


def _with_hint(issue: ExpressionIssue, schema: OutputSchema) -> ExpressionIssue:
    if issue.code != "unknown_name":
        return issue
    m = re.search(r"undeclared reference to '([A-Za-z_]\w*)", issue.message)
    if not m:
        return issue
    hint = difflib.get_close_matches(m.group(1), ["output", *schema.top_level_names()], n=1)
    text = f"unknown name '{m.group(1)}'" + (f" (did you mean '{hint[0]}'?)" if hint else "")
    return ExpressionIssue(text, issue.line, issue.column, issue.code)


def check_expression(
    expression: str,
    engine: ExpressionEngine,
    schema: OutputSchema,
    *,
    known_rule_ids: Optional[Collection[str]] = None,
    known_tables: Optional[Collection[str]] = None,
    expect_bool: bool = True,
    scope: Optional[Mapping[str, Any]] = None,
) -> list[ExpressionIssue]:
    """All static problems of one expression (empty list = fine). ``scope``: schema nodes for ``item`` / ``parent``
    when the expression belongs to a nested or array-item computed field (then ``item``, ``parent`` and ``index``
    are declared)."""
    try:
        compiled = engine.compile(expression, schema.expression_schema(scoped=scope is not None))
    except ExpressionCompileError as exc:
        return [_with_hint(i, schema) for i in exc.issues]
    issues = check_fields(expression, schema, scope) + check_references(expression, known_rule_ids, known_tables)
    if expect_bool and compiled.return_type not in ("bool", "dyn"):
        issues.append(
            ExpressionIssue(
                f"this expression returns {compiled.return_type}, but a true/false answer is needed",
                code="return_type",
            )
        )
    return issues
