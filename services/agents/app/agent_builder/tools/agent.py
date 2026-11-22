"""Agent-as-tool at run time (Phase 4, P4-6c; definition: ``definition/connectors.py::AgentTool``).

Another PUBLISHED agent of the same tenant is offered to the model as a function. A call runs the child as a REAL run through the same runner
(``AgentRunner.run_agent``), so the child's own instructions, required tools, checks, repairs and output schema all apply; the parent gets the
child's ACCEPTED output as the tool result, or a plain error when the child could not give an answer (its rejected output is never passed on).

Guarantees (tests: ``tests/agent_builder/test_p4_agent_tools.py``):

* depth: the root run is depth 0; a call is refused when it would go deeper than the smallest ``max_depth`` of the tools along the chain
  (default 2, platform ceiling 3);
* cycles: the chain of agent slugs is carried down; asking an agent that is already in the chain (including the asking agent itself) is refused;
* budget: the child's tokens (its own and its children's) are ADDED to the parent run's counters, so the parent's token budget, cached-token
  weight and ceiling cover the whole tree; the child also starts with at most what is left of the parent's budget, and no call starts once the
  parent's budget is used up;
* trace: the parent's step records ``child_run_id``, the child run's ``input_refs`` hold ``parent_run_id``, ``depth`` and ``tool``;
* tenant: the child is looked up through the parent's tenant-bound repository; there is no way to name another tenant;
* per run: at most ``max_calls`` calls to each agent tool.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

from app.agent_builder.definition.connectors import MAX_AGENT_DEPTH, AgentTool
from app.agent_builder.tools.base import Tool, ToolContext, ToolError
from app.agent_builder.tools.custom import _input_values, parameters_of
from app.agent_builder.tools.http import render_text
from app.agent_builder.tools.services import Lineage, ToolServices

MAX_RESULT_CHARS = 8000
MAX_ERRORS_SHOWN = 3
_FULL = re.compile(r"^\s*\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}\s*$")


def _set_path(target: dict[str, Any], dotted: str, value: Any) -> None:
    parts = dotted.split(".")
    for p in parts[:-1]:
        nxt = target.setdefault(p, {})
        if not isinstance(nxt, dict):
            raise ToolError(f"input_map: {dotted!r} clashes with another field")
        target = nxt
    target[parts[-1]] = value


def child_inputs(at: AgentTool, values: dict[str, Any], documents: dict[str, Any]) -> dict[str, Any]:
    """The child's input dict: the mapped values (default: the same names), plus the parent's prepared documents when ``pass_documents``."""
    out: dict[str, Any] = {}
    mapping = at.input_map if at.input_map is not None else {i.name: "{{" + i.name + "}}" for i in at.inputs}
    for key, template in mapping.items():
        m = _FULL.match(template)
        _set_path(out, key, values[m.group(1)] if m else render_text(template, values, encode=False))
    if at.pass_documents and documents:
        out["documents"] = documents
    return out


def _filter(output: Any, fields: Optional[list[str]]) -> Any:
    if fields is None or not isinstance(output, dict):
        return output
    return {k: output[k] for k in fields if k in output}


def _services(ctx: ToolContext) -> ToolServices:
    svc = getattr(ctx, "services", None)
    if svc is None or svc.runner is None:
        raise ToolError("agent tools are not available here")
    return svc


def check_chain(at: AgentTool, lineage: Lineage, own_slug: str) -> tuple[int, int, tuple[str, ...]]:
    """-> (child depth, effective depth cap, chain including the child). Raises ``ToolError`` for a cycle or a chain that is too deep."""
    chain = lineage.chain or (own_slug,)
    cap = min([c for c in (lineage.cap, at.max_depth, MAX_AGENT_DEPTH) if c is not None])
    depth = lineage.depth + 1
    if at.agent in chain:
        raise ToolError(f"asking the {at.display_label()} agent would go round in a circle ({' -> '.join(chain)} -> {at.agent}); not done")
    if depth > cap:
        raise ToolError(f"agents may only ask other agents {cap} level{'s' if cap != 1 else ''} deep; this call would be level {depth}")
    return depth, cap, (*chain, at.agent)


def build_agent_tool(at: AgentTool) -> Tool:
    async def handler(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
        svc = _services(ctx)
        values = _input_values(at, args)
        if svc.calls[at.name] >= at.max_calls:
            raise ToolError(f"this tool was already called {at.max_calls} times in this run; the limit is reached")
        depth, cap, chain = check_chain(at, svc.lineage, ctx.definition.agent)
        agent = await ctx.repo.find_agent_by_slug(at.agent)  # the run's own tenant-bound repository: another tenant cannot be named
        if agent is None or not agent.get("current_version_id"):
            raise ToolError(f"the {at.display_label()} agent is not published, so it cannot be asked")
        caps = dict(svc.budget_for_child() if svc.budget_for_child else {})  # raises ToolError when the parent's budget is used up
        svc.calls[at.name] += 1
        env = await svc.runner.run_agent(
            at.agent, child_inputs(at, values, ctx.documents), correlation_id=svc.correlation_id,
            extra_refs={"parent_run_id": svc.run_id, "depth": depth, "tool": at.name},
            lineage=Lineage(depth=depth, chain=chain, cap=cap, parent_run_id=svc.run_id), budget_cap=caps or None)
        u = env.get("usage") or {}
        tin, tout, cached = int(u.get("tokens_in") or 0), int(u.get("tokens_out") or 0), int(u.get("cached_tokens_in") or 0)
        svc.usage["in"] = svc.usage.get("in", 0) + tin  # the whole tree counts against the parent's budget
        svc.usage["out"] = svc.usage.get("out", 0) + tout
        svc.usage["cached"] = svc.usage.get("cached", 0) + cached
        ok = env.get("status") == "succeeded"
        ctx.events.append({"kind": "tool_call", "request": {"event": "agent_tool", "tool": at.name, "agent": at.agent}, "response": {
            "ok": ok, "child_run_id": env.get("run_id"), "child_agent_version": env.get("agent_version"), "child_status": env.get("status"),
            "depth": depth, "tokens_in": tin, "tokens_out": tout, "cached_tokens_in": cached, "latency_ms": u.get("latency_ms")}})
        if not ok:
            errs = [str(w.get("msg") or w.get("rule") or "")[:200] for w in (env.get("warnings") or [])[:MAX_ERRORS_SHOWN] if isinstance(w, dict)]
            why = "; ".join(e for e in errs if e) or (str(env.get("error") or "")[:200] if env.get("status") == "failed" else "its checks did not pass")
            raise ToolError(f"the {at.display_label()} agent could not give an answer ({env.get('status')}): {why}")
        result = _filter(env.get("output"), at.return_fields)
        if len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
            raise ToolError(f"the {at.display_label()} agent's answer is longer than {MAX_RESULT_CHARS} characters; choose the fields to return")
        return {"result": result, "outcome": env.get("outcome")}

    return Tool(at.name, at.description, parameters_of(at), handler, timeout_s=at.timeout_s, kind="agent", label=at.display_label(), uncapped=True)
