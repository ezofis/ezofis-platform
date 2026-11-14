"""Maps the agent's output JSON Schema to expression variables and field paths.

Variables: ``output`` (the whole output as a map) plus every top-level property
as its own variable, so ``freight in [0, 375]`` and ``output.freight in [...]``
both work. All are typed ``dyn``: JSON numbers arrive as int or double
(375 vs 375.0), and field-level checks are done by ``static_checks`` against the
schema instead. A property absent from an output is bound to ``null``.
"""
from __future__ import annotations

import re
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

    def expression_schema(self) -> ExpressionSchema:
        variables = {"output": "map"}
        variables.update({n: "dyn" for n in self.top_level_names()})
        return ExpressionSchema(variables)

    def bind(self, output: Mapping[str, Any]) -> dict[str, Any]:
        """Activation data for one output."""
        data: dict[str, Any] = {"output": output}
        for n in self.top_level_names():
            data[n] = output.get(n)
        return data

    def computed_fields(self) -> dict[str, str]:
        """``{field: expression}`` for top-level properties marked ``computed``."""
        out = {}
        for name, spec in self.properties.items():
            if isinstance(spec, Mapping) and isinstance(spec.get("computed"), str):
                out[name] = spec["computed"]
        return out
