"""``ExpressionEngine`` on Google's ``cel-expr-python`` (pinned in requirements.txt).

Behaviour taken from the S1 spike:

* ``compile`` type-checks at save time (unknown variables and functions, wrong
  argument types) and returns errors with line and column.
* The library returns an *error value* for runtime problems (missing key, wrong
  operand types) instead of raising; a budget overrun raises ``RuntimeError``.
  Both come back as ``EvalResult.error``. Callers must test ``is_true``.
* Function overloads are declared per concrete type; implementations are given
  per evaluation (closures), so tenants cannot see each other's tables.
* Messages are cleaned: no activation data, one line, length capped.

Library limits (fixed in 0.1.4): 100,000 codepoints, nesting 32, 10,000 iteration
steps per evaluation. Ours on top: expression length and a wall-clock guard.
"""
from __future__ import annotations

import re
import time
from decimal import Decimal
from typing import Any, Mapping, Optional

from app.agent_builder.validators.engine import (
    CompiledExpression,
    Deadline,
    EngineLimits,
    EvalContext,
    EvalFailure,
    EvalResult,
    EvaluationTimeout,
    ExpressionCompileError,
    ExpressionEngine,
    ExpressionSchema,
)
from app.agent_builder.validators.functions import FUNCTION_SPECS, build_implementations
from app.agent_builder.validators.results import ExpressionIssue

try:  # pragma: no cover - import guard
    from cel_expr_python import cel
except ImportError as exc:  # pragma: no cover
    raise ImportError(
        "cel-expr-python is required for the validator engine (pip install -r requirements.txt)"
    ) from exc

INT64_MIN, INT64_MAX = -(2**63), 2**63 - 1
MAX_DEPTH = 64
_MAX_MSG = 240
_POS_RE = re.compile(r"<input>:(\d+):(\d+):\s*([^\n]*)")


def _types() -> dict[str, Any]:
    T = cel.Type
    return {
        "dyn": T.DYN,
        "bool": T.BOOL,
        "int": T.INT,
        "double": T.DOUBLE,
        "string": T.STRING,
        "list": T.List(T.DYN),
        "map": T.Map(T.STRING, T.DYN),
    }


def normalize(obj: Any, depth: int = 0) -> Any:
    """JSON-ish Python -> values CEL accepts. Big ints become doubles (the library
    would put the number in its error text), non-string keys become strings."""
    if depth > MAX_DEPTH:
        raise ValueError(f"output is nested deeper than {MAX_DEPTH} levels")
    if obj is None or isinstance(obj, (bool, str, float)):
        return obj
    if isinstance(obj, int):
        return obj if INT64_MIN <= obj <= INT64_MAX else float(obj)
    if isinstance(obj, Decimal):
        return int(obj) if obj == obj.to_integral_value() and abs(obj) <= INT64_MAX else float(obj)
    if isinstance(obj, Mapping):
        return {str(k): normalize(v, depth + 1) for k, v in obj.items()}
    if isinstance(obj, (list, tuple, set, frozenset)):
        return [normalize(v, depth + 1) for v in obj]
    return str(obj)


def _clean_message(raw: str) -> tuple[str, str]:
    """(code, one-line message without data) from a library error text."""
    msg = raw.strip().splitlines()[0] if raw.strip() else "evaluation failed"
    msg = re.sub(r"\s*\[[A-Z_]+\]\s*$", "", msg)
    msg = re.sub(r"^(?:[A-Z_]+):\s*", "", msg)
    if "Iteration budget exceeded" in msg:
        return "budget", "expression is too expensive to evaluate (iteration budget exceeded)"
    if "recursion limit" in msg.lower():
        return "budget", "expression is nested too deeply"
    m = re.search(r'Key not found in map : "(.*)"', msg)
    if m:
        return "missing_field", f"field '{m.group(1)[:60]}' is missing"
    if "out of range" in msg:
        return "type", "a number is out of range"
    m = re.search(r"No matching overloads found : (.*)", msg)
    if m:
        return "type", f"wrong operand types: {m.group(1)[:100]}"
    if "non-message type" in msg or "SELECT" in msg:
        return "missing_field", "a field was read from a value that has no fields (null or a plain value)"
    if len(msg) >= 2 and msg[0] == msg[-1] == '"':
        msg = msg[1:-1]
    return "runtime", msg[:_MAX_MSG]


class _Compiled(CompiledExpression):
    def __init__(self, source: str, expr: Any, env_key: tuple, env: Any, return_type: str) -> None:
        self.source = source
        self.expr = expr
        self.env_key = env_key
        self.env = env
        self.return_type = return_type


class _Activation:
    """Data plus this evaluation's function closures; binds lazily to each env."""

    def __init__(self, data: dict[str, Any], functions: list[Any], deadline: Deadline) -> None:
        self.data = data
        self.functions = functions
        self.deadline = deadline
        self._bound: dict[int, Any] = {}

    def for_env(self, env: Any) -> Any:
        act = self._bound.get(id(env))
        if act is None:
            act = env.Activation(self.data, functions=self.functions)
            self._bound[id(env)] = act
        return act


class CelExpressionEngine(ExpressionEngine):
    def __init__(self, limits: Optional[EngineLimits] = None) -> None:
        self.limits = limits or EngineLimits()
        self._tokens = _types()
        self._envs: dict[tuple, Any] = {}

    # ------------------------------------------------------------------ env
    def _env(self, schema: ExpressionSchema) -> Any:
        key = schema.key()
        env = self._envs.get(key)
        if env is None:
            tk = self._tokens
            decls = [
                cel.FunctionDecl(
                    spec.name,
                    [
                        cel.Overload(
                            f"{spec.name}({','.join(params)})",
                            return_type=tk[ret],
                            parameters=[tk[p] for p in params],
                        )
                        for params, ret in spec.overloads
                    ],
                )
                for spec in FUNCTION_SPECS
            ]
            env = cel.NewEnv(variables={n: tk[t] for n, t in schema.variables.items()}, functions=decls)
            self._envs[key] = env
        return env

    # -------------------------------------------------------------- compile
    def compile(self, expression: str, schema: ExpressionSchema) -> CompiledExpression:
        if not isinstance(expression, str) or not expression.strip():
            raise ExpressionCompileError([ExpressionIssue("the expression is empty")])
        if len(expression) > self.limits.max_expression_chars:
            raise ExpressionCompileError(
                [
                    ExpressionIssue(
                        f"the expression is too long ({len(expression)} characters; the limit is "
                        f"{self.limits.max_expression_chars})",
                        code="limit",
                    )
                ]
            )
        env = self._env(schema)
        try:
            expr = env.compile(expression)
        except RuntimeError as exc:
            raise ExpressionCompileError(self._issues(str(exc))) from None
        rt = expr.return_type()
        name = str(rt.name()).lower() if hasattr(rt, "name") else "dyn"
        token = name.split("<")[0] if name else "dyn"
        if token in ("list", "map", "bool", "int", "double", "string", "dyn"):
            pass
        elif token in ("null_type", "null"):
            token = "null"
        return _Compiled(expression, expr, schema.key(), env, token)

    @staticmethod
    def _issues(raw: str) -> list[ExpressionIssue]:
        found = _POS_RE.findall(raw)
        out: list[ExpressionIssue] = []
        for line, col, msg in found:
            msg = msg.strip()
            code = "syntax" if msg.lower().startswith("syntax error") else "type"
            if "undeclared reference" in msg:
                code = "unknown_name"
            msg = msg.replace(" (in container '')", "")
            out.append(ExpressionIssue(msg[:_MAX_MSG], int(line), int(col), code))
        if out:
            return out
        code, msg = _clean_message(raw)
        return [ExpressionIssue(msg, code="limit" if code == "budget" or "limit" in raw else "syntax")]

    # ----------------------------------------------------------- evaluation
    def activation(self, data: Mapping[str, Any], context: Optional[EvalContext] = None) -> _Activation:
        ctx = context or EvalContext()
        deadline = Deadline(self.limits.max_eval_seconds)
        impls = build_implementations(ctx, deadline)
        T = self._tokens
        functions = [
            cel.Function(spec.name, [T[p] for p in params], False, impls[spec.name], T[ret])
            for spec in FUNCTION_SPECS
            for params, ret in spec.overloads
        ]
        return _Activation({k: normalize(v) for k, v in data.items()}, functions, deadline)

    def evaluate(
        self,
        compiled: CompiledExpression,
        activation: Any,
        context: Optional[EvalContext] = None,
    ) -> EvalResult:
        assert isinstance(compiled, _Compiled)
        if not isinstance(activation, _Activation):
            activation = self.activation(activation, context)
        start = time.monotonic()
        try:
            value = compiled.expr.eval(activation.for_env(compiled.env))
        except EvaluationTimeout as exc:
            return EvalResult("error", error=EvalFailure("timeout", str(exc)))
        except RuntimeError as exc:
            code, msg = _clean_message(str(exc))
            return EvalResult("error", error=EvalFailure(code, msg))
        if activation.deadline.expired() or time.monotonic() - start > self.limits.max_eval_seconds:
            return EvalResult(
                "error",
                error=EvalFailure("timeout", f"evaluation exceeded {self.limits.max_eval_seconds:g}s"),
            )
        t = value.type()
        if t == cel.Type.ERROR:
            code, msg = _clean_message(str(value.value()))
            return EvalResult("error", error=EvalFailure(code, msg))
        name = str(t.name()).lower()
        base = name.split("<")[0]
        if base == "null_type":
            base = "null"
        return EvalResult(base, value.plain_value())
