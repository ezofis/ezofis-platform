"""Tool plumbing: context, errors, registry (design section 6)."""
from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Optional

from jsonschema import Draft202012Validator

from app.agent_builder.run_facts import RunFacts
from app.agent_builder.contracts import ValidationContext, Validator
from app.agent_builder.definition import AgentDefinition


class ToolError(Exception):
    """Reportable to the model (bad arguments, not found...). The message goes back as the tool result."""


@dataclass
class ToolContext:
    """Everything a tool may touch for ONE run. Tenant data is reachable only through
    ``repo`` (bound to the run's tenant)."""

    repo: Any  # AgentBuilderRepository
    agent_id: str
    definition: AgentDefinition
    inputs: dict[str, Any] = field(default_factory=dict)
    documents: dict[str, Any] = field(default_factory=dict)  # prepared documents by id
    rulebooks: dict[str, dict[str, Any]] = field(default_factory=dict)  # name -> rulebook row (resolved revision)
    tables: dict[str, Optional[int]] = field(default_factory=dict)  # lookup table name -> pinned revision (None = active)
    output_schema: dict[str, Any] = field(default_factory=lambda: {"type": "object"})
    validator: Optional[Validator] = None
    rule_ids: Optional[frozenset] = None  # rule_keys of the resolved rule books
    # filled by tools
    called_tools: set[str] = field(default_factory=set)  # tools that returned a result (not an error) in this run
    # Documents listed in the prompt but not included, and the pages read_document has returned of each (see run_facts)
    by_reference: set[str] = field(default_factory=set)
    pages_read: dict[str, set[int]] = field(default_factory=dict)
    # What each tool returned in this run (results, not errors; newest last, at most TOOL_RESULTS_KEPT per tool): read by
    # submit_output to fill output fields marked ``from_tool`` (see schema_info.from_tool_fields).
    tool_results: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    # The ``records`` sources ``find_record`` went to read in this run (also when the read failed)
    searched_sources: set[str] = field(default_factory=set)
    po_lookup_owed: bool = False  # submit_output was refused because the PO master was never searched
    accepted_output: Optional[dict[str, Any]] = None
    warnings: list[dict[str, Any]] = field(default_factory=list)
    events: list[dict[str, Any]] = field(default_factory=list)  # extra trace steps (e.g. validator results)
    # Run services for the tool kinds that leave the process (web service, another agent): transport, DNS, secrets, run lineage, budget.
    # None for the tester of a formula tool and for offline unit tests of the older tools. See ``tools/services.py``.
    services: Optional[Any] = None
    # The ticket this run works on, when a workflow started it (from the run row). Read by ``search_tickets`` to search the same workflow and
    # to leave the current ticket out. None for test runs and for agents started outside a workflow.
    workflow_id: Optional[str] = None
    instance_id: Optional[str] = None
    # One model call that decides which "mismatches" say the same thing (see ``agent_builder/same_values.py``); set by the run.
    same_judge: Optional[Any] = None

    def validation_context(self) -> ValidationContext:
        async def _lookup(table: str, key: Any) -> Optional[dict[str, Any]]:
            if table not in self.tables:
                return None
            return await self.repo.lookup(self.agent_id, table, key, revision=self.tables[table])

        return ValidationContext(
            agent=self.definition.agent, inputs=self.inputs, lookup=_lookup,
            tenant_id=getattr(self.repo, "tenant_id", None), rule_ids=self.rule_ids, tables=frozenset(self.tables),
            run=RunFacts(self.documents, self.by_reference, self.pages_read),
        )


TOOL_RESULTS_KEPT = 20


def record_tool_result(ctx: "ToolContext", name: str, arguments: Any, content: Any) -> None:
    """Keep one successful tool call (its arguments and answer) for the output fields marked ``from_tool``. The model's
    arguments arrive as JSON text; anything that is not a JSON object is kept as ``{}``."""
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments) if arguments.strip() else {}
        except ValueError:
            arguments = {}
    kept = ctx.tool_results.setdefault(name, [])
    kept.append({"arguments": arguments if isinstance(arguments, dict) else {}, "result": content if isinstance(content, dict) else {}})
    del kept[:-TOOL_RESULTS_KEPT]


Handler = Callable[[dict[str, Any], ToolContext], Awaitable[dict[str, Any]]]


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict[str, Any]  # JSON Schema of the arguments
    handler: Handler
    timeout_s: float = 30.0
    # Which kind of tool this is ("builtin", "formula", "http", "agent"; MCP later) and its plain-language name, recorded with each call so the
    # run record can say "Called the exchange-rate service" (step_sentences.register_kind_sentence).
    kind: str = "builtin"
    label: Optional[str] = None
    uncapped: bool = False  # True: the run's tool timeout cap does not apply (an agent tool waits for another whole run; it has its own limit)

    def spec(self) -> dict[str, Any]:
        return {"type": "function", "function": {"name": self.name, "description": self.description, "parameters": self.parameters}}


@dataclass
class ToolResult:
    ok: bool
    content: dict[str, Any]
    ms: int = 0
    error: Optional[str] = None


_JSON_KINDS: dict[str, type] = {"object": dict, "array": list}


def _near(text: str, pos: int, width: int = 30) -> str:
    """About ``2 * width`` characters around ``pos``, on one line, with ``…`` where text was cut."""
    start, end = max(0, pos - width), min(len(text), pos + width)
    piece = " ".join(text[start:end].split())  # one line: line breaks and tabs become spaces
    return ("…" if start > 0 else "") + piece + ("…" if end < len(text) else "")


def json_text_problem(arg: str, info: dict[str, Any]) -> str:
    """The message the model gets when an object argument was sent as text that is not valid JSON."""
    return (f"{arg}: was sent as text that is not valid JSON ({info['error']} at character {info['position']}, "
            f"near {json.dumps(info['near'], ensure_ascii=False)}). Send {arg} as a JSON object, not as a string.")


def unwrap_json_text_args(parameters: dict[str, Any], args: dict[str, Any],
                          not_json: Optional[dict[str, dict[str, Any]]] = None,
                          trimmed: Optional[dict[str, str]] = None) -> dict[str, str]:
    """Some models (small self-hosted ones above all) send an object or list argument as JSON *text*, for example
    ``{"output": "{\\"decision\\": ...}"}``. When a top-level argument's schema asks for an object (or a list) and the model sent
    text that reads as exactly that, the parsed value replaces the text in ``args``. Anything else is left as it is for the
    schema check: text that is not JSON, JSON of the other kind, and arguments whose schema allows text. Returns
    {argument: "object" | "array"} for what was unwrapped.

    Raw line breaks and tabs inside text values are accepted (``strict=False``): small models often write them in long
    fields. When ``not_json`` is given, text that starts like JSON (``{`` or ``[``) but does not parse is described there as
    {argument: {"error", "position", "near"}}, so the caller can tell the model where its JSON breaks.

    Valid JSON followed only by extra closing brackets (``{...}}``, a common slip at the end of a long answer) is read
    without them; when ``trimmed`` is given, what was dropped is put there as {argument: "}"}."""
    props = parameters.get("properties") if isinstance(parameters, dict) else None
    if not isinstance(props, dict):
        return {}
    done: dict[str, str] = {}
    for key, value in list(args.items()):
        spec = props.get(key)
        if not isinstance(value, str) or not isinstance(spec, dict):
            continue
        kinds = spec.get("type")
        kinds = [kinds] if isinstance(kinds, str) else kinds
        if not isinstance(kinds, list) or "string" in kinds:
            continue
        wanted = [k for k in kinds if k in _JSON_KINDS]
        if not wanted:
            continue
        extra = ""
        try:
            parsed = json.loads(value, strict=False)
        except json.JSONDecodeError as exc:
            parsed, extra = _drop_extra_closers(value, exc)
            if parsed is None:
                if not_json is not None and value.lstrip()[:1] in ("{", "["):
                    not_json[key] = {"error": exc.msg, "position": exc.pos, "near": _near(value, exc.pos)}
                continue
        kind = next((k for k in wanted if isinstance(parsed, _JSON_KINDS[k])), None)
        if kind is not None:
            args[key] = parsed
            done[key] = kind
            if extra and trimmed is not None:
                trimmed[key] = extra
    return done


def _drop_extra_closers(value: str, exc: json.JSONDecodeError) -> tuple[Any, str]:
    """For "Extra data" after valid JSON: (the JSON, the extra text) when the extra text is only closing brackets (``}`` or
    ``]``, spaces and line breaks allowed), else (None, ""). Anything else after the JSON (text, a second object) is not dropped."""
    if exc.msg != "Extra data":
        return None, ""
    try:
        parsed, end = json.JSONDecoder(strict=False).raw_decode(value, len(value) - len(value.lstrip()))
    except json.JSONDecodeError:
        return None, ""
    extra = value[end:].strip()
    if not extra or extra.strip(" \t\r\n}]"):
        return None, ""
    return parsed, extra


class ToolRegistry:
    def __init__(self, tools: list[Tool]):
        self._tools = {t.name: t for t in tools}

    def names(self) -> list[str]:
        return list(self._tools)

    def get(self, name: str) -> Optional[Tool]:
        return self._tools.get(name)

    def describe(self, name: str) -> dict[str, Any]:
        """What the run record stores next to a call of this tool: the kind and plain label of the non-built-in kinds (empty for built-ins)."""
        t = self._tools.get(name)
        return {"tool_kind": t.kind, **({"tool_label": t.label} if t.label else {})} if t is not None and t.kind != "builtin" else {}

    def specs(self, only: Optional[list[str]] = None) -> list[dict[str, Any]]:
        return [t.spec() for n, t in self._tools.items() if only is None or n in only]

    def subset(self, names: list[str]) -> "ToolRegistry":
        return ToolRegistry([self._tools[n] for n in names if n in self._tools])

    async def execute(self, name: str, arguments: str, ctx: ToolContext, *, timeout_cap_s: Optional[float] = None) -> ToolResult:
        """Run one tool call. NEVER raises: every failure becomes a ``ToolResult(ok=False)``
        whose content goes back to the model."""
        tool = self._tools.get(name)
        t0 = time.monotonic()

        def fail(msg: str) -> ToolResult:
            return ToolResult(False, {"error": msg}, int((time.monotonic() - t0) * 1000), msg)

        if tool is None:
            return fail(f"unknown tool {name!r}; available: {sorted(self._tools)}")
        try:
            args = json.loads(arguments) if arguments and arguments.strip() else {}
        except json.JSONDecodeError as exc:
            return fail(f"arguments are not valid JSON: {exc.msg}")
        if not isinstance(args, dict):
            return fail("arguments must be a JSON object")
        not_json: dict[str, dict[str, Any]] = {}
        trimmed: dict[str, str] = {}
        unwrapped = unwrap_json_text_args(tool.parameters, args, not_json, trimmed)
        if not_json:
            ctx.events.append({"kind": "tool_call", "request": {"event": "json_text_not_parsed", "tool": name},
                               "response": {"not_json": not_json}})
        if unwrapped:
            note = "sent as JSON text; read as " + ", ".join(f"{k} ({t})" for k, t in unwrapped.items())
            if trimmed:
                note += "; extra closing brackets removed: " + ", ".join(f"{k} ({t})" for k, t in trimmed.items())
            ctx.events.append({"kind": "tool_call", "request": {"event": "json_text_arguments", "tool": name},
                               "response": {"unwrapped": unwrapped, **({"trimmed": trimmed} if trimmed else {}),
                                            "note": note}})
        problems = sorted(
            json_text_problem(e.absolute_path[0], not_json[e.absolute_path[0]])
            if len(e.absolute_path) == 1 and e.absolute_path[0] in not_json
            else f"{'.'.join(str(x) for x in e.absolute_path) or 'arguments'}: {e.message}"[:200]
            for e in Draft202012Validator(tool.parameters).iter_errors(args)
        )
        if problems:
            return fail("invalid arguments: " + "; ".join(problems[:5]))
        timeout = tool.timeout_s if tool.uncapped else (min(tool.timeout_s, timeout_cap_s) if timeout_cap_s else tool.timeout_s)
        try:
            content = await asyncio.wait_for(tool.handler(args, ctx), timeout=timeout)
        except asyncio.TimeoutError:
            return fail(f"tool {name!r} timed out after {timeout:g}s")
        except ToolError as exc:
            return fail(str(exc))
        except Exception as exc:  # noqa: BLE001 - a tool bug must not kill the run
            return fail(f"tool {name!r} failed: {type(exc).__name__}: {str(exc)[:200]}")
        return ToolResult(True, content, int((time.monotonic() - t0) * 1000))
