"""Formula tools at run time (Phase 4, package P4-6a; shape and caps: ``definition/formula.py``).

A formula tool is turned into an ordinary ``Tool`` (``build_tool``): the model sees its name, description and typed inputs as a function,
and the handler evaluates the stored steps in the platform's CEL sandbox (``validators/cel_engine.py``). Nothing else is reachable: CEL has
no file, network, clock or code access, and the only data besides the inputs is the agent's own tables, read through the run's
tenant-scoped repository (``ToolContext.validation_context().lookup``), prefetched exactly as the checks do it.

The tester (``formula_tester.py``) runs the SAME ``Tool`` through ``ToolRegistry.execute``, so a test gives the answer a real run gives:
same argument validation, same evaluation, same table reads.

Caps (all give a clear error result to the model, never a crash): steps and rules (schema), 400 expression evaluations per call, 3 s
wall clock per call (and 0.5 s per evaluation inside the engine), 4,000 characters of result.
"""
from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from app.agent_builder.definition.formula import CustomTool, FormulaOutput, FormulaStep
from app.agent_builder.tools.base import Tool, ToolContext, ToolError, ToolRegistry
from app.agent_builder.validators.engine import (
    CompiledExpression,
    EvalContext,
    ExpressionCompileError,
    ExpressionEngine,
    ExpressionSchema,
    PlatformFunctionError,
)

MAX_EVALS = 400
MAX_RUN_SECONDS = 3.0
MAX_OUTPUT_CHARS = 4000
MAX_LOOKUP_PASSES = 4
TRACE_VALUE_CHARS = 200

_TOKEN = {"string": "string", "number": "double", "integer": "int", "boolean": "bool"}
_ACCEPTS = {"string": {"string", "dyn"}, "number": {"double", "int", "dyn"}, "integer": {"int", "dyn"}, "boolean": {"bool", "dyn"}}
_JSON_TYPE = {"string": "string", "number": "number", "integer": "integer", "boolean": "boolean"}
_INT_LITERAL = re.compile(r"(?<![\w.])\d+(?![\w.])")
_TEXT = re.compile(r"""[rRbB]?(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")""")
_LOOKUP_LITERAL = re.compile(r"""\b(?:lookup|has_row)\(\s*["']([^"']+)["']""")


# ------------------------------------------------------------------------------------------------------------------------- compile
@dataclass
class _Step:
    spec: FormulaStep
    exprs: dict[str, CompiledExpression] = field(default_factory=dict)  # calc: "expr"; lookup: "key"; rules: "<i>.when" / "<i>.then.<k>"


@dataclass
class CompiledFormula:
    tool: CustomTool
    steps: list[_Step]
    results: list[tuple[FormulaOutput, CompiledExpression]]


def double_literals(expr: str) -> str:
    """The expression with whole-number literals written as decimals (``10`` -> ``10.0``), text untouched. CEL does not compare or add
    a decimal number and a whole number, and an amount is a decimal number here, so ``amount > 1000`` is read as ``amount > 1000.0`` when
    that is what makes it type-check."""
    parts, last = [], 0
    for m in _TEXT.finditer(expr):
        parts.append(_INT_LITERAL.sub(lambda n: n.group(0) + ".0", expr[last:m.start()]))
        parts.append(m.group(0))
        last = m.end()
    parts.append(_INT_LITERAL.sub(lambda n: n.group(0) + ".0", expr[last:]))
    return "".join(parts)


def _token(expr: CompiledExpression) -> str:
    t = getattr(expr, "return_type", "dyn")
    return t if t in ("bool", "int", "double", "string", "list", "map") else "dyn"


def compile_formula(tool: CustomTool, engine: ExpressionEngine, known_tables: Optional[set[str]] = None) -> tuple[Optional[CompiledFormula], list[tuple[str, str]]]:
    """Type-check every expression of the tool against the variables visible at that point. -> (compiled or None, [(path, message)])."""
    issues: list[tuple[str, str]] = []
    variables: dict[str, str] = {i.name: _TOKEN[i.type] for i in tool.inputs}
    steps: list[_Step] = []

    def comp(path: str, expr: str) -> Optional[CompiledExpression]:
        for m in _LOOKUP_LITERAL.findall(expr):
            if known_tables is not None and m not in known_tables:
                issues.append((path, f"table {m!r} is not one of this agent's tables"))
                return None
        schema = ExpressionSchema(dict(variables))
        try:
            return engine.compile(expr, schema)
        except ExpressionCompileError as exc:
            alt = double_literals(expr)
            if alt != expr:
                try:
                    return engine.compile(alt, schema)  # numbers are decimal numbers: 1000 is read as 1000.0 when that type-checks
                except ExpressionCompileError:
                    pass
            hint = " (a decimal number and a whole number cannot be mixed: write 1000.0 for a decimal)" if any("double" in i.message and "int" in i.message for i in exc.issues) else ""
            for i in exc.issues:
                where = f" (column {i.column})" if getattr(i, "column", None) else ""
                issues.append((path, f"{i.message}{where}{hint}"))
            return None

    for si, s in enumerate(tool.steps):
        base = f"steps[{si}]"
        st = _Step(s)
        if s.kind == "calc":
            c = comp(f"{base}.expr", s.expr or "")
            if c is not None:
                st.exprs["expr"] = c
                variables[s.id] = _token(c)
            else:
                variables[s.id] = "dyn"
        elif s.kind == "lookup":
            if known_tables is not None and s.table not in known_tables:
                issues.append((f"{base}.table", f"table {s.table!r} is not one of this agent's tables"))
            c = comp(f"{base}.key", s.key or "")
            if c is not None:
                if _token(c) not in ("string", "int", "double", "dyn"):
                    issues.append((f"{base}.key", f"the key must be text or a number, not {_token(c)}"))
                st.exprs["key"] = c
            variables[s.id] = "map"
        else:
            for ri, r in enumerate(s.rules or []):
                if r.when.strip():
                    c = comp(f"{base}.rules[{ri}].when", r.when)
                    if c is not None:
                        if _token(c) not in ("bool", "dyn"):
                            issues.append((f"{base}.rules[{ri}].when", f"the condition must be true or false, not {_token(c)}"))
                        st.exprs[f"{ri}.when"] = c
                for k, e in r.then.items():
                    c = comp(f"{base}.rules[{ri}].then.{k}", e)
                    if c is not None:
                        st.exprs[f"{ri}.then.{k}"] = c
            variables[s.id] = "map"
        steps.append(st)

    results: list[tuple[FormulaOutput, CompiledExpression]] = []
    for oi, o in enumerate(tool.result):
        c = comp(f"result[{oi}].expr", o.expr)
        if c is None:
            continue
        if _token(c) not in _ACCEPTS[o.type]:
            issues.append((f"result[{oi}].expr", f"{o.name!r} is declared as {o.type} but the expression gives {_token(c)}"))
            continue
        results.append((o, c))
    return (None, issues) if issues else (CompiledFormula(tool, steps, results), issues)


_CACHE: dict[str, CompiledFormula] = {}


def _compiled(tool: CustomTool, engine: ExpressionEngine) -> CompiledFormula:
    key = f"{id(engine)}:{json.dumps(tool.model_dump(mode='json'), sort_keys=True)}"
    hit = _CACHE.get(key)
    if hit is None:
        hit, issues = compile_formula(tool, engine)
        if hit is None:
            raise ToolError("this tool's formula is not valid: " + "; ".join(f"{p}: {m}" for p, m in issues[:3]))
        if len(_CACHE) > 128:
            _CACHE.clear()
        _CACHE[key] = hit
    return hit


def check_formula_tools(definition: Any, engine: Optional[ExpressionEngine] = None) -> list[Any]:
    """Save/publish-time checks as ``DefinitionIssue`` (path like ``custom_tools[budget_check].steps[1].expr``)."""
    from app.agent_builder.definition.loader import DefinitionIssue

    tools = getattr(definition, "custom_tools", None) or []
    if not tools:
        return []
    from app.agent_builder.validators.integration import get_default_engine

    eng = engine or get_default_engine()
    known = {r.name for r in definition.resources if r.kind in ("table", "catalog")}
    out: list[Any] = []
    for t in tools:
        _c, issues = compile_formula(t, eng, known)
        out.extend(DefinitionIssue(f"custom_tools[{t.name}].{p}", m) for p, m in issues)
    return out


# ---------------------------------------------------------------------------------------------------------------------------- run
@dataclass
class FormulaRun:
    ok: bool
    result: Optional[dict[str, Any]] = None
    steps: list[dict[str, Any]] = field(default_factory=list)  # what each step produced, for the run record and the tester
    error: Optional[str] = None
    ms: int = 0


class _Fail(Exception):
    pass


class _Pending(Exception):
    pass


def _clip(v: Any) -> Any:
    if isinstance(v, (dict, list)):
        v = json.dumps(v, ensure_ascii=False, default=str)
    if isinstance(v, str) and len(v) > TRACE_VALUE_CHARS:
        return v[:TRACE_VALUE_CHARS] + "..."
    return v


def _summary(step: FormulaStep, value: Any, key: Any = None) -> str:
    """One plain sentence for the run record and the tester."""
    if step.kind == "lookup":
        return (f"Looked up {_clip(key)!s} in {step.table}: " + ("found" if value.get("found") else "no such row"))
    if step.kind == "rules":
        if step.mode == "first":
            return f"Applied the {step.id} rules: " + (f"rule {value['rule']} matched" if value.get("matched") else "no rule matched")
        return f"Applied the {step.id} rules: " + (f"{value['count']} matched ({', '.join(value['rules'])})" if value.get("matched") else "no rule matched")
    return f"Worked out {step.id} = {_clip(value)}"


def _coerce(name: str, typ: str, value: Any) -> Any:
    if typ == "number" and isinstance(value, (int, float)) and not isinstance(value, bool):
        if isinstance(value, float) and value != value or value in (float("inf"), float("-inf")):
            raise _Fail(f"Result '{name}' is not a finite number")
        return value
    if typ == "integer" and not isinstance(value, bool):
        if isinstance(value, int):
            return value
        if isinstance(value, float) and value.is_integer():
            return int(value)
    if typ == "string" and isinstance(value, str):
        return value
    if typ == "boolean" and isinstance(value, bool):
        return value
    raise _Fail(f"Result '{name}' should be a {typ} but the formula gave {type(value).__name__}")


def _input_values(tool: CustomTool, args: dict[str, Any]) -> dict[str, Any]:
    data: dict[str, Any] = {}
    for i in tool.inputs:
        if i.name in args and args[i.name] is not None:
            v = args[i.name]
        elif i.default is not None:
            v = i.default
        else:
            raise ToolError(f"input {i.name!r} is required")
        data[i.name] = float(v) if i.type == "number" and not isinstance(v, bool) else v
    return data


async def run_formula(tool: CustomTool, args: dict[str, Any], *, lookup: Optional[Callable[[str, Any], Any]], tables: set[str],
                      engine: Optional[ExpressionEngine] = None) -> FormulaRun:
    """Evaluate a formula tool. ``lookup`` is the run's tenant-scoped async ``(table, key) -> {"row": ...} | None``; ``tables`` the table
    names the agent declared. Never raises for a formula problem: it comes back as ``FormulaRun(ok=False, error=...)``."""
    from app.agent_builder.validators.integration import get_default_engine

    t0 = time.monotonic()
    eng = engine or get_default_engine()
    try:
        plan = _compiled(tool, eng)
        base = _input_values(tool, args)
    except ToolError as exc:
        return FormulaRun(False, error=str(exc), ms=int((time.monotonic() - t0) * 1000))

    cache: dict[tuple[str, str], Any] = {}
    pending: dict[tuple[str, str], tuple[str, Any]] = {}

    def ck(table: str, key: Any) -> tuple[str, str]:
        if isinstance(key, float) and key.is_integer():
            key = int(key)
        return table, str(key).strip().lower()

    def read(table: str, key: Any) -> Any:
        if table not in tables:
            raise PlatformFunctionError(f"lookup: unknown table '{table}'")
        k = ck(table, key)
        if k in cache:
            if cache[k] is None:
                raise KeyError(key)
            return cache[k]
        pending[k] = (table, key)
        raise KeyError(key)

    def one_pass(ec: EvalContext) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        data = dict(base)
        trace: list[dict[str, Any]] = []
        evals = 0

        def ev(label: str, expr: CompiledExpression) -> Any:
            nonlocal evals
            evals += 1
            if evals > MAX_EVALS:
                raise _Fail(f"The formula needs more than {MAX_EVALS} evaluations; simplify it")
            if time.monotonic() - t0 > MAX_RUN_SECONDS:
                raise _Fail(f"The formula took longer than {MAX_RUN_SECONDS:g} seconds")
            res = eng.evaluate(expr, eng.activation(data, ec), ec)
            if res.is_error:
                if pending:  # a table row was missing in this pass: it is fetched and the pass repeated
                    raise _Pending()
                raise _Fail(f"{label}: {res.error.message}")
            return res.value

        for st in plan.steps:
            s = st.spec
            label = f"Step '{s.id}'"
            if s.kind == "calc":
                data[s.id] = ev(label, st.exprs["expr"])
            elif s.kind == "lookup":
                key = ev(label, st.exprs["key"])
                try:
                    row = read(s.table or "", key)
                    data[s.id] = {"found": True, "row": row}
                except KeyError:
                    if pending:
                        raise _Pending() from None
                    data[s.id] = {"found": False, "row": {}}
                except PlatformFunctionError as exc:
                    raise _Fail(f"{label}: {exc}") from None
            else:
                matched: list[tuple[str, dict[str, Any]]] = []
                for ri, r in enumerate(s.rules or []):
                    w = st.exprs.get(f"{ri}.when")
                    ok = True if w is None else ev(f"{label}, rule '{r.id}' condition", w)
                    if ok is not True:
                        continue
                    matched.append((r.id, {k: ev(f"{label}, rule '{r.id}' value '{k}'", st.exprs[f"{ri}.then.{k}"]) for k in r.then}))
                    if s.mode == "first":
                        break
                if s.mode == "first":
                    data[s.id] = ({"matched": True, "rule": matched[0][0], "values": matched[0][1]} if matched
                                  else {"matched": False, "rule": "", "values": {}})
                else:
                    data[s.id] = {"matched": bool(matched), "count": len(matched), "rules": [m[0] for m in matched], "values": [m[1] for m in matched]}
            trace.append({"id": s.id, "kind": s.kind, "value": _clip(data[s.id]), "summary": _summary(s, data[s.id], key if s.kind == "lookup" else None)})
        out: dict[str, Any] = {}
        for o, c in plan.results:
            out[o.name] = _coerce(o.name, o.type, ev(f"Result '{o.name}'", c))
        if len(json.dumps(out, ensure_ascii=False, default=str)) > MAX_OUTPUT_CHARS:
            raise _Fail(f"The result is longer than {MAX_OUTPUT_CHARS} characters")
        return out, trace

    err: Optional[str] = None
    result: Optional[dict[str, Any]] = None
    trace: list[dict[str, Any]] = []
    for _ in range(MAX_LOOKUP_PASSES):
        pending.clear()
        ec = EvalContext(tenant_id=None, lookup_tables=read if lookup else None, rule_ids=None)
        try:
            result, trace = one_pass(ec)
            err = None
        except _Pending:
            result, err = None, None
        except _Fail as exc:
            result, err = None, str(exc)
        if not pending or lookup is None:
            break
        for k, (table, key) in list(pending.items()):
            found = await lookup(table, key)  # tenant-scoped by the run's repository
            cache[k] = found["row"] if found else None
        result, err = None, None  # repeat with the fetched rows
    else:
        err = err or "A table lookup could not be completed"
    ms = int((time.monotonic() - t0) * 1000)
    if result is None and err is None:
        err = "The formula could not be evaluated"
    return FormulaRun(result is not None, result, trace, err, ms)


# -------------------------------------------------------------------------------------------------------------------------- tool
def parameters_of(tool: CustomTool) -> dict[str, Any]:
    props: dict[str, Any] = {}
    for i in tool.inputs:
        p: dict[str, Any] = {"type": _JSON_TYPE[i.type]}
        if i.description:
            p["description"] = i.description
        if i.enum:
            p["enum"] = list(i.enum)
        props[i.name] = p
    return {"type": "object", "properties": props, "required": [i.name for i in tool.inputs if i.required], "additionalProperties": False}


def build_tool(ft: CustomTool, engine: Optional[ExpressionEngine] = None) -> Tool:
    async def handler(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
        run = await run_formula(ft, args, lookup=ctx.validation_context().lookup, tables=set(ctx.tables), engine=engine)
        ctx.events.append({"kind": "tool_call", "request": {"event": "formula_tool", "tool": ft.name},
                           "response": {"ok": run.ok, "steps": run.steps, "error": run.error, "ms": run.ms}})
        if not run.ok:
            raise ToolError(f"{ft.name} could not give an answer: {run.error}")
        return {"result": run.result}

    return Tool(ft.name, ft.description, parameters_of(ft), handler, timeout_s=5.0, kind="formula", label=ft.name.replace("_", " "))


def formula_tools_of(definition: Any) -> list[Tool]:
    return [build_tool(t) for t in (getattr(definition, "custom_tools", None) or []) if t.enabled]
