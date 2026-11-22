"""Formula tools: user-defined tools stored inside an agent version (Phase 4, package P4-6a).

A formula tool is DATA, never code: a name, a description, typed inputs, an ordered list of steps and a result shape. A step is one of

* ``calc``    a CEL expression over the inputs and earlier steps,
* ``lookup``  an exact row lookup in one of the agent's tables (``{found, row}``),
* ``rules``   a small rule table held in the tool: each rule has a CEL ``when`` and a ``then`` map of CEL values; ``first`` stops at the
              first rule that matches, ``all`` collects every match.

The runtime (``tools/custom.py``) evaluates them in the same CEL sandbox the checks use: no file, network, clock or code access exists in
that language, and the only data a formula can read beyond its own inputs is the agent's tables. This module is pure (no CEL library,
no database): shape, names, caps and the sandbox pre-scan that gives a clear refusal message. Type checking of the expressions happens at
save time through the engine (``tools/custom.py::check_formula_tools``).
"""
from __future__ import annotations

import re
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

TOOL_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{1,39}$")
IDENT_RE = re.compile(r"^[a-z][a-z0-9_]{0,30}$")

VALUE_TYPES = ("string", "number", "integer", "boolean")
MAX_INPUTS = 12
MAX_STEPS = 12
MAX_RULES = 50
MAX_THEN = 10
MAX_RESULT_FIELDS = 12
MAX_EXPR_CHARS = 1000
MAX_TOOLS = 20
MAX_DESCRIPTION = 600

# CEL reserved words: a name that is one of these cannot be used as a variable.
CEL_RESERVED = frozenset(
    {"true", "false", "null", "in", "as", "break", "const", "continue", "else", "for", "function", "if", "import", "let", "loop", "package",
     "namespace", "return", "var", "void", "while"}
)
# Names the engine itself declares (platform functions) or the builder reserves.
RESERVED_NAMES = CEL_RESERVED | {"lookup", "has_row", "has_rule", "money", "round2", "round2_div", "sum_by", "count", "clip", "output", "inputs"}

# Words that mean "reach outside the sandbox". CEL cannot do any of these, so an expression using one would fail to compile anyway; this
# pre-scan turns that into a clear message ("formulas cannot ...") instead of an "undeclared reference" error.
FORBIDDEN_WORDS = frozenset(
    {"open", "read", "readfile", "write", "writefile", "file", "fopen", "path", "http", "https", "fetch", "request", "requests", "urlopen",
     "socket", "curl", "wget", "exec", "eval", "execute", "system", "shell", "subprocess", "popen", "os", "sys", "import", "importlib", "require",
     "getattr", "setattr", "globals", "locals", "compile", "builtins", "lambda", "env", "environ", "getenv", "now", "today", "random"}
)
# Keys that would smuggle a script or a call into a step; refused with the sandbox message rather than "extra field".
FORBIDDEN_KEYS = frozenset({"script", "code", "python", "javascript", "js", "shell", "command", "cmd", "url", "http", "file", "path", "module",
                            "import", "exec", "eval", "function", "lambda"})

SANDBOX_MESSAGE = ("formula tools run in a sandbox: a calculation (an expression), a table lookup or a rule table. They cannot read files, "
                   "call the network or run code")

_STRING_RE = re.compile(r"""[rRbB]?(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")""")
_WORD_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def strip_strings(expr: str) -> str:
    """The expression with every string literal blanked out (words inside quotes are data, not code)."""
    return _STRING_RE.sub('""', expr)


def sandbox_problems(expr: str) -> list[str]:
    """Plain-language refusals for an expression that reaches outside the sandbox: a call or namespace such as ``open(...)``,
    ``http.get(...)``, ``os.system(...)`` or a dunder name. A table column that happens to be called ``path`` (``row.path``) is data and
    is not flagged. Empty when it is fine."""
    code = strip_strings(expr)
    bad: set[str] = set()
    for m in _WORD_RE.finditer(code):
        w = m.group(0)
        before = code[: m.start()].rstrip()
        after = code[m.end():].lstrip()
        if before.endswith("."):  # a field or method after a dot
            continue
        if (w.startswith("__") and w.endswith("__")) or (w.lower() in FORBIDDEN_WORDS and after[:1] in ("(", ".")):
            bad.add(w)
    out = [f"{w!r} is not allowed: {SANDBOX_MESSAGE}" for w in sorted(bad)]
    if "`" in code:
        out.append(f"back-ticks are not allowed: {SANDBOX_MESSAGE}")
    return out


def _check_expr(label: str, expr: Any, problems: list[str]) -> None:
    if not isinstance(expr, str) or not expr.strip():
        problems.append(f"{label}: the expression is empty")
        return
    if len(expr) > MAX_EXPR_CHARS:
        problems.append(f"{label}: at most {MAX_EXPR_CHARS} characters")
    problems.extend(f"{label}: {p}" for p in sandbox_problems(expr))


class FormulaInput(_Strict):
    name: str
    type: Literal["string", "number", "integer", "boolean"] = "string"
    description: str = Field("", max_length=300)
    required: bool = True
    default: Optional[Union[str, int, float, bool]] = None
    enum: Optional[list[Union[str, int, float]]] = Field(None, max_length=50)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not IDENT_RE.match(v) or v in RESERVED_NAMES:
            raise ValueError("an input name is lowercase letters, digits and '_' (starting with a letter), not a reserved word")
        return v

    @model_validator(mode="after")
    def _default(self) -> "FormulaInput":
        if not self.required and self.default is None:
            raise ValueError("an optional input needs a default value")
        if self.default is not None:
            ok = {"string": str, "boolean": bool, "integer": int, "number": (int, float)}[self.type]
            if isinstance(self.default, bool) != (self.type == "boolean") or not isinstance(self.default, ok):
                raise ValueError(f"the default must be a {self.type}")
        return self


class FormulaRule(_Strict):
    id: str = Field(min_length=1, max_length=40)
    when: str = ""  # CEL; empty = always applies
    then: dict[str, str] = Field(default_factory=dict)  # name -> CEL value
    description: str = Field("", max_length=300)

    @field_validator("then")
    @classmethod
    def _then(cls, v: dict[str, str]) -> dict[str, str]:
        if len(v) > MAX_THEN:
            raise ValueError(f"at most {MAX_THEN} values per rule")
        for k in v:
            if not IDENT_RE.match(k) or k in RESERVED_NAMES:
                raise ValueError(f"value name {k!r}: lowercase letters, digits and '_' (starting with a letter)")
        return v


class FormulaStep(_Strict):
    id: str  # the name later steps and the result use for this step's value
    kind: Literal["calc", "lookup", "rules"]
    description: str = Field("", max_length=300)
    expr: Optional[str] = None  # calc
    table: Optional[str] = None  # lookup
    key: Optional[str] = None  # lookup: CEL expression of the key
    mode: Optional[Literal["first", "all"]] = None  # rules
    rules: Optional[list[FormulaRule]] = None  # rules

    @model_validator(mode="before")
    @classmethod
    def _sandbox_keys(cls, data: Any) -> Any:
        if isinstance(data, dict):
            bad = sorted(k for k in data if isinstance(k, str) and k.lower() in FORBIDDEN_KEYS)
            if bad:
                raise ValueError(f"{', '.join(bad)} is not allowed: {SANDBOX_MESSAGE}")
            kind = data.get("kind")
            if isinstance(kind, str) and kind not in ("calc", "lookup", "rules"):
                raise ValueError(f"unknown step kind {kind!r}: {SANDBOX_MESSAGE}")
        return data

    @field_validator("id")
    @classmethod
    def _id(cls, v: str) -> str:
        if not IDENT_RE.match(v) or v in RESERVED_NAMES:
            raise ValueError("a step id is lowercase letters, digits and '_' (starting with a letter), not a reserved word")
        return v

    @model_validator(mode="after")
    def _shape(self) -> "FormulaStep":
        problems: list[str] = []
        if self.kind == "calc":
            _check_expr("expr", self.expr, problems)
            if self.table or self.key or self.rules or self.mode:
                problems.append("a calculation step has only an expression")
        elif self.kind == "lookup":
            if not self.table or not self.table.strip():
                problems.append("a lookup step needs a table")
            _check_expr("key", self.key, problems)
            if self.expr or self.rules or self.mode:
                problems.append("a lookup step has only a table and a key")
        else:
            if self.expr or self.table or self.key:
                problems.append("a rule step has only its mode and rules")
            if not self.rules:
                problems.append("a rule step needs at least one rule")
            elif len(self.rules) > MAX_RULES:
                problems.append(f"at most {MAX_RULES} rules per step")
            else:
                seen: set[str] = set()
                for i, r in enumerate(self.rules):
                    if r.id in seen:
                        problems.append(f"rules[{i}].id: duplicate rule id {r.id!r}")
                    seen.add(r.id)
                    if r.when.strip():
                        _check_expr(f"rules[{i}].when", r.when, problems)
                    if not r.then:
                        problems.append(f"rules[{i}].then: a rule gives at least one value")
                    for k, e in r.then.items():
                        _check_expr(f"rules[{i}].then.{k}", e, problems)
            self.mode = self.mode or "first"
        if problems:
            raise ValueError("; ".join(problems))
        return self


class FormulaOutput(_Strict):
    name: str
    type: Literal["string", "number", "integer", "boolean"] = "string"
    expr: str
    description: str = Field("", max_length=300)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not IDENT_RE.match(v) or v in RESERVED_NAMES:
            raise ValueError("a result name is lowercase letters, digits and '_' (starting with a letter), not a reserved word")
        return v

    @model_validator(mode="after")
    def _expr(self) -> "FormulaOutput":
        problems: list[str] = []
        _check_expr("expr", self.expr, problems)
        if problems:
            raise ValueError("; ".join(problems))
        return self


class CustomTool(_Strict):
    """One formula tool. ``name`` is what the model calls; the description is what the model reads to decide when to."""

    name: str
    description: str = Field(min_length=1, max_length=MAX_DESCRIPTION)
    enabled: bool = True
    inputs: list[FormulaInput] = Field(default_factory=list, max_length=MAX_INPUTS)
    steps: list[FormulaStep] = Field(default_factory=list, max_length=MAX_STEPS)
    result: list[FormulaOutput] = Field(min_length=1, max_length=MAX_RESULT_FIELDS)

    @model_validator(mode="before")
    @classmethod
    def _sandbox_keys(cls, data: Any) -> Any:
        if isinstance(data, dict):
            bad = sorted(k for k in data if isinstance(k, str) and k.lower() in FORBIDDEN_KEYS)
            if bad:
                raise ValueError(f"{', '.join(bad)} is not allowed: {SANDBOX_MESSAGE}")
        return data

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        from app.agent_builder.definition.schema import BUILTIN_TOOLS

        if not TOOL_NAME_RE.match(v):
            raise ValueError("a tool name is 2 to 40 characters: lowercase letters, digits and '_', starting with a letter")
        if v in BUILTIN_TOOLS:
            raise ValueError(f"{v!r} is the name of a built-in tool; choose another")
        return v

    @model_validator(mode="after")
    def _names(self) -> "CustomTool":
        problems: list[str] = []
        taken: dict[str, str] = {}
        for label, items in (("input", [i.name for i in self.inputs]), ("step", [s.id for s in self.steps])):
            for n in items:
                if n in taken:
                    problems.append(f"the name {n!r} is used by both {taken[n]} and {label}" if taken[n] != label else f"duplicate {label} name {n!r}")
                taken[n] = label
        seen: set[str] = set()
        for r in self.result:
            if r.name in seen:
                problems.append(f"duplicate result name {r.name!r}")
            seen.add(r.name)
        if problems:
            raise ValueError("; ".join(problems))
        return self

    def table_names(self) -> set[str]:
        return {s.table for s in self.steps if s.kind == "lookup" and s.table}


def parse_tool(raw: Any) -> CustomTool:
    return raw if isinstance(raw, CustomTool) else CustomTool.model_validate(raw)
