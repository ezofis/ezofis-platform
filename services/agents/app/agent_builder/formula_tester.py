"""Formula tool tester (Phase 4, package P4-6a): run ONE formula tool (saved or still being edited) on sample inputs.

It builds the same ``Tool`` a real run offers the model (``tools/custom.py::build_tool``) and calls it through ``ToolRegistry.execute``, so
argument validation, evaluation and table reads are the code a run uses: the tester gives the answer a run gives. Never raises for a bad
tool or bad inputs: those come back as ``valid: false`` + ``issues`` or ``ok: false`` + ``error``.
"""
from __future__ import annotations

import json
from typing import Any, Optional

from pydantic import ValidationError

from app.agent_builder.definition.formula import CustomTool
from app.agent_builder.tools.base import ToolContext, ToolRegistry
from app.agent_builder.tools.custom import build_tool, compile_formula


def table_pins(definition: Any) -> dict[str, Optional[int]]:
    """Table name -> pinned revision (None = the active one), as a run resolves them."""
    out: dict[str, Optional[int]] = {}
    for r in definition.resources:
        if r.kind in ("table", "catalog"):
            out[r.name] = r.revision if isinstance(r.revision, int) else None
    return out


def parse_issues(exc: ValidationError) -> list[dict[str, str]]:
    out = []
    for e in exc.errors():
        path = ""
        for part in e["loc"]:
            path += f"[{part}]" if isinstance(part, int) else (f".{part}" if path else str(part))
        out.append({"path": path, "message": str(e["msg"]).removeprefix("Value error, ")[:400]})
    return out


def validate_tool(raw: Any, definition: Any, engine: Any = None) -> tuple[Optional[CustomTool], list[dict[str, str]]]:
    """The tool as the save would see it: shape (pydantic), then every expression type-checked in the sandbox against the agent's tables."""
    try:
        tool = CustomTool.model_validate(raw)
    except ValidationError as exc:
        return None, parse_issues(exc)
    from app.agent_builder.validators.integration import get_default_engine

    _c, issues = compile_formula(tool, engine or get_default_engine(), set(table_pins(definition)))
    return (None, [{"path": p, "message": m} for p, m in issues]) if issues else (tool, [])


async def test_formula(repo: Any, agent_id: str, definition: Any, tool: CustomTool, inputs: dict[str, Any]) -> dict[str, Any]:
    ctx = ToolContext(repo=repo, agent_id=agent_id, definition=definition, inputs={}, tables=table_pins(definition))
    res = await ToolRegistry([build_tool(tool)]).execute(tool.name, json.dumps(inputs, default=str), ctx)
    steps: list[dict[str, Any]] = []
    for e in ctx.events:
        if (e.get("request") or {}).get("event") == "formula_tool":
            steps = (e.get("response") or {}).get("steps") or []
    return {"valid": True, "ran": True, "ok": res.ok, "result": res.content.get("result") if res.ok else None, "error": None if res.ok else res.error,
            "steps": steps, "explanation": [s.get("summary", "") for s in steps], "ms": res.ms}
