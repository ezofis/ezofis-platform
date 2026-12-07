"""Platform functions available in every validator expression.

Declared once as typed overloads (one per concrete type: the library's DYN does
not accept doubles) and implemented here as *closures built per evaluation*, so
``lookup`` and ``has_rule`` can only see the tenant's data of that evaluation.

Money is integer cents only. Half-up rounding is ours (``Decimal``), never float
arithmetic.

    money(x)                 dollars (int or double) -> integer cents
    round2(x)                round half up to 2 decimals (double)
    round2_div(a, b)         integer a / b rounded half up (away from zero), ints
    sum_by(list, field)      sum of a numeric field of each item (double)
    sum_by(list, qty, price) sum of qty * money(price) -> integer cents
    count(list)              number of items
    lookup(table, key)       value of an exact row; error when the row is absent
    has_row(table, key)      true when the table has an exact row for the key, false when not (never an error for
                             a missing row; an unknown table is still an error). Use it to guard `lookup`.
    clip(text, n)            text cut to at most n characters, ending in '...' when cut (display strings only)
    same_text(a, b)          the two texts are equal ignoring case, leading/trailing spaces and repeated inner spaces
                             ("INV-1001" and " inv-1001 "); false when either is empty
    has_rule(output, id)     does the output cite the rule id: in a `rule_ids` list or a
                             `warnings[].rule` field, at any depth (no other string counts)
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Callable, Mapping

from app.agent_builder.validators.engine import Deadline, EvalContext, PlatformFunctionError

INT64_MAX = 2**63 - 1


@dataclass(frozen=True)
class FunctionSpec:
    name: str
    overloads: tuple[tuple[tuple[str, ...], str], ...]  # ((param tokens), return token)


FUNCTION_SPECS: tuple[FunctionSpec, ...] = (
    FunctionSpec("money", ((("int",), "int"), (("double",), "int"))),
    FunctionSpec("round2", ((("int",), "double"), (("double",), "double"))),
    FunctionSpec("round2_div", ((("int", "int"), "int"),)),
    FunctionSpec("sum_by", ((("list", "string"), "double"), (("list", "string", "string"), "int"))),
    FunctionSpec("count", ((("list",), "int"),)),
    FunctionSpec(
        "lookup",
        ((("string", "string"), "dyn"), (("string", "int"), "dyn"), (("string", "double"), "dyn")),
    ),
    FunctionSpec(
        "has_row",
        ((("string", "string"), "bool"), (("string", "int"), "bool"), (("string", "double"), "bool")),
    ),
    FunctionSpec("has_rule", ((("map", "string"), "bool"),)),
    FunctionSpec("clip", ((("string", "int"), "string"),)),
    FunctionSpec("same_text", ((("string", "string"), "bool"),)),
)
FUNCTION_NAMES = frozenset(s.name for s in FUNCTION_SPECS)

_CENT = Decimal("0.01")


def _plain(x: Any) -> Any:
    return x.plain_value() if hasattr(x, "plain_value") else x


def _dec(x: Any, what: str) -> Decimal:
    x = _plain(x)
    if isinstance(x, bool) or not isinstance(x, (int, float, Decimal)):
        raise PlatformFunctionError(f"{what}: expected a number")
    if isinstance(x, float):
        if not math.isfinite(x):
            raise PlatformFunctionError(f"{what}: not a finite number")
        return Decimal(repr(x))  # shortest repr, so 0.285 is 0.285 and not 0.28499999...
    return Decimal(x)


def _to_int(d: Decimal, what: str) -> int:
    n = int(d.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    if abs(n) > INT64_MAX:
        raise PlatformFunctionError(f"{what}: number out of range")
    return n


def money(x: Any) -> int:
    return _to_int(_dec(x, "money") * 100, "money")


def round2(x: Any) -> float:
    return float(_dec(x, "round2").quantize(_CENT, rounding=ROUND_HALF_UP))


def round2_div(a: Any, b: Any) -> int:
    a, b = _plain(a), _plain(b)
    if not isinstance(a, int) or not isinstance(b, int) or isinstance(a, bool) or isinstance(b, bool):
        raise PlatformFunctionError("round2_div: expected two integers")
    if b == 0:
        raise PlatformFunctionError("round2_div: division by zero")
    sign = -1 if (a < 0) != (b < 0) else 1
    n, d = abs(a), abs(b)
    return sign * ((2 * n + d) // (2 * d))  # half up, away from zero


def _items(lst: Any, fn: str) -> list[Mapping[str, Any]]:
    lst = _plain(lst)
    if not isinstance(lst, list):
        raise PlatformFunctionError(f"{fn}: expected a list")
    return lst


def _field(item: Any, name: str, idx: int, fn: str) -> Any:
    item = _plain(item)
    if not isinstance(item, Mapping) or name not in item:
        raise PlatformFunctionError(f"{fn}: item {idx} has no field '{name}'")
    return item[name]


def sum_by(lst: Any, *fields: str) -> Any:
    items = _items(lst, "sum_by")
    if len(fields) == 1:
        total = Decimal(0)
        for i, it in enumerate(items):
            total += _dec(_field(it, fields[0], i, "sum_by"), f"sum_by({fields[0]})")
        return float(total)
    qty_f, price_f = fields
    total = Decimal(0)
    for i, it in enumerate(items):
        qty = _dec(_field(it, qty_f, i, "sum_by"), f"sum_by({qty_f})")
        cents = money(_field(it, price_f, i, "sum_by"))
        total += qty * cents
    return _to_int(total, "sum_by")


def count(lst: Any) -> int:
    return len(_items(lst, "count"))


def _norm_key(key: Any) -> Any:
    key = _plain(key)
    if isinstance(key, float) and key.is_integer():
        return int(key)
    return key


def _find_rule(node: Any, rule_id: str, depth: int = 0) -> bool:
    """Does the output CITE the rule id? Only two named places count, at any depth:
    a ``rule_ids`` list of strings, and ``warnings`` items with a ``rule`` field. A string that
    merely equals the id elsewhere (a description, a code, a name) is not a citation."""
    if depth > 50:
        return False
    node = _plain(node)
    if isinstance(node, Mapping):
        ids = _plain(node.get("rule_ids"))
        if isinstance(ids, (list, tuple)) and any(isinstance(_plain(i), str) and _plain(i).strip() == rule_id for i in ids):
            return True
        warns = _plain(node.get("warnings"))
        if isinstance(warns, (list, tuple)):
            for w in warns:
                w = _plain(w)
                if isinstance(w, Mapping):
                    r = _plain(w.get("rule"))
                    if isinstance(r, str) and r.strip() == rule_id:
                        return True
        return any(_find_rule(v, rule_id, depth + 1) for v in node.values())
    if isinstance(node, (list, tuple)):
        return any(_find_rule(v, rule_id, depth + 1) for v in node)
    return False


def _no_row(table: Any, key: Any) -> str:
    return f"lookup: no row {str(key)[:60]!r} in table '{table}'"


def _squash(text: Any) -> str:
    return " ".join(str(text).split()).casefold()


def same_text(a: Any, b: Any) -> bool:
    x, y = _squash(a), _squash(b)
    return bool(x) and x == y


def build_implementations(ctx: EvalContext, deadline: Deadline) -> dict[str, Callable[..., Any]]:
    """One callable per function name, closed over THIS evaluation's context."""
    tables = ctx.lookup_tables
    rule_ids = frozenset(ctx.rule_ids) if ctx.rule_ids is not None else None

    def guarded(fn: Callable[..., Any]) -> Callable[..., Any]:
        def run(*args: Any) -> Any:
            deadline.check()
            return fn(*args)

        return run

    def lookup(table: Any, key: Any) -> Any:
        if tables is None:
            raise PlatformFunctionError("lookup: no tables are available to this agent")
        table, key = _plain(table), _norm_key(key)
        if callable(tables):
            try:
                return tables(table, key)
            except KeyError:
                raise PlatformFunctionError(_no_row(table, key)) from None
        rows = tables.get(table)
        if rows is None:
            raise PlatformFunctionError(f"lookup: unknown table '{table}'")
        for k in (key, str(key)):
            try:
                return rows[k]
            except (KeyError, TypeError):
                continue
        raise PlatformFunctionError(_no_row(table, key))

    def has_row(table: Any, key: Any) -> bool:
        try:
            lookup(table, key)
        except PlatformFunctionError as exc:
            if str(exc).startswith("lookup: no row"):
                return False
            raise
        return True

    def has_rule(output: Any, rule_id: Any) -> bool:
        rule_id = _plain(rule_id)
        if rule_ids is not None and rule_id not in rule_ids:
            raise PlatformFunctionError(f"has_rule: unknown rule id '{rule_id}'")
        return _find_rule(output, rule_id)

    def clip(text: Any, limit: Any) -> str:
        text, limit = _plain(text), int(_plain(limit))
        if limit < 4:
            raise PlatformFunctionError("clip: the limit must be at least 4")
        return text if len(text) <= limit else text[: limit - 3].rstrip() + "..."

    impls = {
        "clip": clip,
        "same_text": same_text,
        "money": money,
        "round2": round2,
        "round2_div": round2_div,
        "sum_by": sum_by,
        "count": count,
        "lookup": lookup,
        "has_row": has_row,
        "has_rule": has_rule,
    }
    return {name: guarded(fn) for name, fn in impls.items()}
