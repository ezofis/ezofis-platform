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


# ------------------------------------------------------------ platform-computed fields in submissions
def from_tool_fields(schema: Any) -> dict[str, str]:
    """Top-level output properties marked ``"from_tool": "<tool>"``: the platform fills each with what that tool returned in the
    run (a list of ``{arguments, result}``, oldest first; empty when it was not called), before the computed fields and the
    validators run, so they can read it (a duplicate search's hits, say). The model never sends them."""
    props = schema.get("properties") if isinstance(schema, Mapping) else None
    if not isinstance(props, Mapping):
        return {}
    return {n: s["from_tool"] for n, s in props.items() if isinstance(s, Mapping) and isinstance(s.get("from_tool"), str) and s["from_tool"]}


def from_tool_source(schema: Any, name: str) -> str | None:
    """``"from_source": "<records entry>"`` next to ``from_tool``: only the calls whose argument ``source`` is that entry are filled in."""
    return schema["properties"][name].get("from_source")


def _platform_only(name: str, spec: Any) -> bool:
    """A computed field the model has no part in. One whose expression reads ITSELF (``clip(note, 120)``: the model's text
    is the input) is model-supplied and then adjusted, so it stays in the schema and is not dropped."""
    if isinstance(spec, Mapping) and isinstance(spec.get("from_tool"), str):
        return True  # filled by the platform from a tool's results (``from_tool_fields``)
    if not (isinstance(spec, Mapping) and isinstance(spec.get("computed"), str)):
        return False
    n = re.escape(name)
    return re.search(rf"(?<![\w.]){n}\b|\b(?:item|output)\.{n}\b", spec["computed"]) is None


def strip_computed_schema(schema: Any, _depth: int = 0) -> Any:
    """A copy of an output JSON Schema without the ``computed`` properties (at any depth, also dropped from ``required``):
    what the MODEL is asked to produce (computed fields that read themselves stay: the model supplies the input) and what its submission is checked against. The platform fills the rest."""
    if _depth > 30 or not isinstance(schema, Mapping):
        return schema
    out = {k: v for k, v in schema.items() if k not in ("properties", "items", "required", "x-drop-if-same")}
    props = schema.get("properties")
    if isinstance(props, Mapping):
        kept = {n: strip_computed_schema(s, _depth + 1) for n, s in props.items() if not _platform_only(n, s)}
        out["properties"] = kept
        if "required" in schema:
            out["required"] = [r for r in schema["required"] if r in kept]
            if not out["required"]:
                del out["required"]
    elif "required" in schema:
        out["required"] = schema["required"]
    if "items" in schema:
        out["items"] = strip_computed_schema(schema["items"], _depth + 1)
    return out


def drop_computed_values(schema: Any, value: Any, path: str = "", _depth: int = 0) -> tuple[Any, list[str]]:
    """``(copy of value without the computed fields the schema declares, paths dropped)``. Unknown fields stay (they fail
    the schema check as before); paths look like ``quotes[0].subtotal``."""
    dropped: list[str] = []
    if _depth > 30 or not isinstance(schema, Mapping):
        return value, dropped
    if isinstance(value, dict) and isinstance(schema.get("properties"), Mapping):
        out: dict[str, Any] = {}
        for k, v in value.items():
            spec = schema["properties"].get(k)
            p = f"{path}.{k}" if path else k
            if _platform_only(k, spec):
                dropped.append(p)
                continue
            nv, d = drop_computed_values(spec, v, p, _depth + 1) if spec is not None else (v, [])
            out[k] = nv
            dropped += d
        return out, dropped
    if isinstance(value, list) and isinstance(schema.get("items"), Mapping):
        items = []
        for i, v in enumerate(value):
            nv, d = drop_computed_values(schema["items"], v, f"{path}[{i}]", _depth + 1)
            items.append(nv)
            dropped += d
        return items, dropped
    return value, dropped
