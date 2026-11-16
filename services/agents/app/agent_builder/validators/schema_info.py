"""Maps the agent's output JSON Schema to expression variables and field paths.

Variables: ``output`` (the whole output as a map) plus every top-level property
as its own variable, so ``freight in [0, 375]`` and ``output.freight in [...]``
both work. All are typed ``dyn``: JSON numbers arrive as int or double
(375 vs 375.0), and field-level checks are done by ``static_checks`` against the
schema instead. A property absent from an output is bound to ``null``.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Mapping, Optional

from app.agent_builder.validators.engine import ExpressionSchema

_IDENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
CEL_RESERVED = frozenset(
    {"true", "false", "null", "in", "as", "break", "const", "continue", "else", "for", "function", "if", "import",
     "let", "loop", "package", "namespace", "return", "var", "void", "while", "output"}
)


class OutputSchema:
    """Thin wrapper over a JSON Schema ``dict`` (or ``None`` = unknown shape)."""

    def __init__(self, json_schema: Optional[Mapping[str, Any]] = None) -> None:
        self.json_schema = dict(json_schema) if json_schema else None

    @property
    def properties(self) -> dict[str, Any]:
        if self.json_schema and isinstance(self.json_schema.get("properties"), dict):
            return self.json_schema["properties"]
        return {}

    @property
    def known(self) -> bool:
        return bool(self.properties)

    def top_level_names(self) -> list[str]:
        return [n for n in self.properties if _IDENT.match(n) and n not in CEL_RESERVED]

    def expression_schema(self, scoped: bool = False) -> ExpressionSchema:
        """``scoped``: the expression sits on a nested or array-item property, so ``item`` (the object that holds
        the field: an array element or a nested object), ``parent`` (the object one level up; the whole output for
        a first-level item) and ``index`` (position in the nearest enclosing array) are available and shadow any
        top-level property of the same name."""
        variables = {"output": "map"}
        variables.update({n: "dyn" for n in self.top_level_names()})
        if scoped:
            variables.update({"item": "map", "parent": "map", "index": "int"})
        return ExpressionSchema(variables)

    def bind(self, output: Mapping[str, Any]) -> dict[str, Any]:
        """Activation data for one output."""
        data: dict[str, Any] = {"output": output}
        for n in self.top_level_names():
            data[n] = output.get(n)
        return data

    def computed_entries(self) -> list["ComputedEntry"]:
        """Every ``computed`` property at any depth, in EVALUATION ORDER: schema order, depth first. A property that
        is an object or an array of objects is descended into (its fields computed) BEFORE the property's own
        ``computed``, and an object's properties are processed in the order they are written, so a field may use
        the ones written above it (and every nested field of earlier properties)."""
        out: list[ComputedEntry] = []
        if self.json_schema:
            _walk(self.json_schema, (), (), out)
        return out

    def computed_fields(self) -> dict[str, str]:
        """``{schema path: expression}`` for every property marked ``computed``, at any depth. Top-level names stay
        plain (``subtotal``); nested ones use ``[]`` for array items (``quotes[].lines[].line_total``)."""
        return {e.label: e.expression for e in self.computed_entries()}


@dataclass(frozen=True)
class ComputedEntry:
    path: tuple[str, ...]  # schema path: ("quotes", "[]", "subtotal")
    expression: str
    spec: Mapping[str, Any]  # the property's own schema
    scopes: tuple[Mapping[str, Any], ...]  # schema nodes of the enclosing objects, outermost first; () = top level

    @property
    def name(self) -> str:
        return self.path[-1]

    @property
    def nested(self) -> bool:
        return bool(self.scopes)

    @property
    def label(self) -> str:
        """``quotes[].subtotal`` (top level: just the name)."""
        out = ""
        for seg in self.path:
            out += seg if seg == "[]" else (("." if out else "") + seg)
        return out

    @property
    def json_pointer_path(self) -> str:
        """Dotted path inside the JSON Schema, e.g. ``quotes.items.properties.subtotal`` (the part after
        ``properties.`` in ``output.json_schema.properties.<this>.computed``)."""
        parts: list[str] = []
        for i, seg in enumerate(self.path):
            if seg == "[]":
                parts.append("items")
            else:
                parts.append(seg if i == 0 else f"properties.{seg}")
        return ".".join(parts)

    @property
    def item_schema(self) -> Optional[Mapping[str, Any]]:
        return self.scopes[-1] if self.scopes else None

    @property
    def parent_schema(self) -> Optional[Mapping[str, Any]]:
        return self.scopes[-2] if len(self.scopes) > 1 else None


def _object_node(spec: Any) -> tuple[Optional[Mapping[str, Any]], bool]:
    """(schema of the object, is_array) for an object property or an array of objects, else (None, False)."""
    if not isinstance(spec, Mapping):
        return None, False
    if isinstance(spec.get("properties"), dict) and spec.get("type") in (None, "object"):
        return spec, False
    items = spec.get("items")
    if spec.get("type") == "array" and isinstance(items, Mapping) and isinstance(items.get("properties"), dict):
        return items, True
    return None, False


def _walk(node: Mapping[str, Any], path: tuple[str, ...], scopes: tuple[Mapping[str, Any], ...], out: list[ComputedEntry], depth: int = 0) -> None:
    if depth > 20:
        return
    for name, spec in node.get("properties", {}).items():
        child, is_array = _object_node(spec)
        if child is not None:
            _walk(child, path + ((name, "[]") if is_array else (name,)), scopes + (child,), out, depth + 1)
        if isinstance(spec, Mapping) and isinstance(spec.get("computed"), str):
            out.append(ComputedEntry(path + (name,), spec["computed"], spec, scopes))
