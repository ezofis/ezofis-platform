"""Exact decimal arithmetic for the ``calculate`` tool.

Safe evaluator: parses the expression with ``ast`` and allows only numbers, named
inputs, + - * / // % **, unary +/-, parentheses and a few functions. Every number
is a ``Decimal`` (literals are taken from the source text, never via float), so
``0.1 + 0.2`` is exactly ``0.3``. Rounding is explicit and never implicit.
"""
from __future__ import annotations

import ast
import re
from decimal import ROUND_CEILING, ROUND_DOWN, ROUND_FLOOR, ROUND_HALF_EVEN, ROUND_HALF_UP, ROUND_UP, Decimal, DivisionByZero, InvalidOperation, localcontext
from typing import Any

from app.agent_builder.tools.base import ToolError

ROUNDING_MODES = {
    "half_up": ROUND_HALF_UP,  # commercial rounding: 2.5 -> 3
    "half_even": ROUND_HALF_EVEN,  # banker's
    "down": ROUND_DOWN,  # toward zero
    "up": ROUND_UP,  # away from zero
    "floor": ROUND_FLOOR,
    "ceiling": ROUND_CEILING,
}
MAX_EXPR = 500
MAX_EXP = 100
PRECISION = 60
_NUM = re.compile(r"(?<![\w.])\d+(?:\.\d+)?(?:[eE][+-]?\d+)?")


def to_decimal(value: Any, what: str = "value") -> Decimal:
    if isinstance(value, bool) or value is None:
        raise ToolError(f"{what} must be a number or numeric string")
    try:
        d = Decimal(str(value).strip().replace(",", "")) if isinstance(value, str) else Decimal(str(value))
    except InvalidOperation:
        raise ToolError(f"{what} {value!r} is not a number") from None
    if not d.is_finite():
        raise ToolError(f"{what} must be finite")
    return d


def quantize(d: Decimal, places: int, mode: str) -> Decimal:
    if mode not in ROUNDING_MODES:
        raise ToolError(f"unknown rounding mode {mode!r}; use one of {sorted(ROUNDING_MODES)}")
    with localcontext() as ctx:
        ctx.prec = PRECISION
        return d.quantize(Decimal(1).scaleb(-places), rounding=ROUNDING_MODES[mode])


def _fmt(d: Decimal) -> str:
    s = format(d, "f")
    return "0" if s in ("-0", "") else s


def evaluate(expression: str, inputs: dict[str, Any]) -> Decimal:
    if len(expression) > MAX_EXPR:
        raise ToolError(f"expression longer than {MAX_EXPR} characters")
    env: dict[str, Any] = {}
    for k, v in inputs.items():
        if not re.fullmatch(r"[A-Za-z_]\w*", k):
            raise ToolError(f"input name {k!r} is not a valid identifier")
        env[k] = [to_decimal(x, f"input {k}") for x in v] if isinstance(v, list) else to_decimal(v, f"input {k}")
    literals: dict[str, Decimal] = {}

    def sub(m: re.Match) -> str:
        name = f"__n{len(literals)}"
        literals[name] = Decimal(m.group(0))
        return name

    try:
        tree = ast.parse(_NUM.sub(sub, expression.strip()), mode="eval")
    except SyntaxError as exc:
        raise ToolError(f"cannot parse expression: {exc.msg}") from None
    env.update(literals)

    def ev(n: ast.AST) -> Any:
        if isinstance(n, ast.Expression):
            return ev(n.body)
        if isinstance(n, ast.Name):
            if n.id not in env:
                raise ToolError(f"unknown name {n.id!r}; provide it in inputs")
            return env[n.id]
        if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.USub, ast.UAdd)):
            v = ev(n.operand)
            return -v if isinstance(n.op, ast.USub) else v
        if isinstance(n, ast.BinOp):
            a, b = ev(n.left), ev(n.right)
            if isinstance(a, list) or isinstance(b, list):
                raise ToolError("lists can only be used inside sum(), min() or max()")
            try:
                if isinstance(n.op, ast.Add):
                    return a + b
                if isinstance(n.op, ast.Sub):
                    return a - b
                if isinstance(n.op, ast.Mult):
                    return a * b
                if isinstance(n.op, ast.Div):
                    return a / b
                if isinstance(n.op, ast.FloorDiv):
                    return a // b
                if isinstance(n.op, ast.Mod):
                    return a % b
                if isinstance(n.op, ast.Pow):
                    if b != b.to_integral_value() or abs(b) > MAX_EXP:
                        raise ToolError(f"exponent must be a whole number with absolute value <= {MAX_EXP}")
                    return a ** int(b)
            except (DivisionByZero, InvalidOperation):
                raise ToolError("division by zero or invalid operation") from None
            raise ToolError("operator not allowed")
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and not n.keywords:
            fn, args = n.func.id, [ev(a) for a in n.args]
            if fn in ("sum", "min", "max"):
                flat: list[Decimal] = []
                for a in args:
                    flat.extend(a if isinstance(a, list) else [a])
                if not flat:
                    raise ToolError(f"{fn}() needs at least one value")
                return {"sum": sum, "min": min, "max": max}[fn](flat) if fn != "sum" else sum(flat, Decimal(0))
            if fn == "abs" and len(args) == 1 and not isinstance(args[0], list):
                return abs(args[0])
            raise ToolError(f"function {fn!r} is not allowed (use sum, min, max, abs; rounding is a separate argument)")
        raise ToolError("expression contains something that is not allowed (only numbers, inputs, + - * / // % ** and sum/min/max/abs)")

    with localcontext() as ctx:
        ctx.prec = PRECISION
        res = ev(tree)
    if isinstance(res, list):
        raise ToolError("the expression must produce a single number")
    return res


async def calculate(args: dict[str, Any], ctx: Any) -> dict[str, Any]:
    result = evaluate(args["expression"], args.get("inputs") or {})
    out: dict[str, Any] = {"result": _fmt(result), "exact": _fmt(result)}
    rnd = args.get("rounding")
    if rnd:
        places, mode = int(rnd.get("places", 2)), rnd.get("mode", "half_up")
        out["result"] = _fmt(quantize(result, places, mode))
        out["rounding"] = {"places": places, "mode": mode}
    else:
        out["rounding"] = None
    return out


PARAMETERS = {
    "type": "object",
    "properties": {
        "expression": {"type": "string", "description": "Arithmetic expression, e.g. 'qty * price * (1 - discount)'. Operators + - * / // % **, sum(list) min max abs."},
        "inputs": {"type": "object", "description": "Named numbers (or lists of numbers) used in the expression. Use strings for exact decimals, e.g. \"19.99\"."},
        "rounding": {
            "type": "object",
            "properties": {
                "places": {"type": "integer", "minimum": 0, "maximum": 12},
                "mode": {"type": "string", "enum": sorted(ROUNDING_MODES)},
            },
            "required": ["places"],
        },
    },
    "required": ["expression"],
    "additionalProperties": False,
}
