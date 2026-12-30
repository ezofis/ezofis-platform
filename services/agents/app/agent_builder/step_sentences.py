"""The run record in plain language (Phase 4, P4-7 d).

Every stored step of a run (a tool call, a check result, a repair, the forced final round) gets ONE short sentence for normal users,
written by the platform from the step's recorded request/response: no model call, no stored text, derived at read time, so older runs
read the same way. One template per tool kind; the check, repair and bookkeeping events have their own.

Extension point: a new tool kind (formula tools, connectors, agent-as-tool, MCP...) registers its sentence with
``register_tool_sentence("tool_name", fn)``; ``fn(facts)`` returns the sentence (``facts`` is a ``StepFacts``) or ``None`` to fall back to the
generic "Used <tool name>". A tool that registers nothing never breaks the record: it gets the generic sentence.

Only an allow-list of arguments ever reaches a sentence (a table or rule name, a key, a document id, a short query), clipped, with control
characters removed. Rule ids and check messages come from the agent's own definition. Nothing here reads model text.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

MAX_ARG = 60
MAX_MSG = 140
MAX_CHECK_MSG = 2000  # why a check failed is read by a person: show all of it

_CTRL = re.compile(r"[\x00-\x1f\x7f]+")


def _clip(value: Any, limit: int = MAX_ARG) -> Optional[str]:
    if value is None or isinstance(value, (dict, bool)):
        return None
    if isinstance(value, (list, tuple)):
        value = ", ".join(str(v) for v in value[:4])
    text = _CTRL.sub(" ", str(value)).strip()
    if not text:
        return None
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


@dataclass
class StepFacts:
    """What a sentence may use: the step kind, the tool name, its (allow-listed) arguments and the recorded outcome."""

    kind: str
    name: Optional[str]
    args: dict[str, Any]
    ok: Optional[bool]
    error: Optional[str]
    response: dict[str, Any] = field(default_factory=dict)
    request: dict[str, Any] = field(default_factory=dict)
    duplicate: bool = False

    @property
    def label(self) -> Optional[str]:
        """The plain-language name the tool's author gave it (kinds only; never a model- or user-typed argument)."""
        return _clip(self.request.get("tool_label"), 60)

    def arg(self, key: str, limit: int = MAX_ARG) -> Optional[str]:
        return _clip(self.args.get(key), limit)


ToolSentence = Callable[[StepFacts], Optional[str]]
_TOOLS: dict[str, ToolSentence] = {}


def register_tool_sentence(tool_name: str, fn: ToolSentence) -> None:
    """Register the plain sentence for a tool kind (see the module docstring). A later registration for the same name wins."""
    _TOOLS[tool_name] = fn


def registered_tools() -> frozenset[str]:
    return frozenset(_TOOLS)


_KINDS: dict[str, ToolSentence] = {}


def register_kind_sentence(kind: str, fn: ToolSentence) -> None:
    """Register the sentence of a whole tool KIND whose tools are named by the user (web service, another agent...): a step's request carries
    ``tool_kind`` and ``tool_label`` (written by ``ToolRegistry.describe``), and ``fn(facts)`` reads the label from ``facts.label``. Checked
    before the by-name registry; ``None`` falls through to it."""
    _KINDS[kind] = fn


# ------------------------------------------------------------------ built-in tool kinds
def _of(prefix: str, thing: Optional[str], bare: str) -> str:
    return f"{prefix} {thing}" if thing else bare


def _read_document(f: StepFacts) -> str:
    doc = f.arg("doc_id") or f.arg("name")
    page = f.arg("page") or (f"{f.arg('page_start')}-{f.arg('page_end')}" if f.arg("page_start") and f.arg("page_end") else None)
    section = f.arg("section")
    if doc and f.ok and f.arg("find"):
        hits = f.response.get("pages_with_match")
        return f"Searched {doc} for \"{f.arg('find')}\" ({len(hits) if isinstance(hits, list) else 0} pages)"
    got, rest = f.response.get("pages"), f.response.get("next_page")
    if doc and f.ok and f.arg("pages") and isinstance(got, str):
        left = f.response.get("remaining_pages")
        return f"Read {doc} pages {got}" + (f" (pages {left} not read yet)" if left else "")
    if doc and f.ok and rest and isinstance(got, list) and len(got) == 2:  # say what was read, not what was asked for
        return f"Read {doc} (page {got[0]}-{got[1]} only; page {rest} onwards was too much for one read)"
    where = f" (page {page})" if page else (f" (section {section})" if section else "")
    return f"Read {doc}{where}" if doc else "Read a document"


def _lookup(f: StepFacts) -> str:
    table, key = f.arg("table"), f.arg("key")
    found = f.response.get("found")
    tail = ""
    if f.ok and found is False:
        tail = ": not found"
    if table and key:
        return f"Looked up {key} in {table}{tail}"
    return f"Looked up a value in {table}{tail}" if table else "Looked up a value in a table"


def _lookup_many(f: StepFacts) -> str:
    table = f.arg("table")
    keys = f.args.get("keys")
    n = len(keys) if isinstance(keys, list) else None
    missing = f.response.get("missing")
    tail = f" ({len(missing)} not found)" if isinstance(missing, list) and missing else ""
    what = f"{n} values" if n and n > 1 else "a value"
    return f"Looked up {what} in {table}{tail}" if table else f"Looked up {what} in a table{tail}"


def _search_table(f: StepFacts) -> str:
    table, q = f.arg("table"), f.arg("query")
    base = f"Searched {table}" if table else "Searched a table"
    return f"{base} for '{q}'" if q else base


def _find_record(f: StepFacts) -> str:
    source = f.arg("source")
    match = f.args.get("match")
    value = _clip(next(iter(match.values()), None)) if isinstance(match, dict) and match else None
    base = f"Looked up {value} in {source}" if source and value else (f"Looked up an entry in {source}" if source else "Looked up an entry in a master form")
    if f.ok and f.response.get("found") is False:
        return base + ": not found"
    return base


def _add_record(f: StepFacts) -> str:
    source, value = f.arg("source"), _clip(f.response.get("key_value"))
    where = f" to {source}" if source else ""
    return f"Added {value}{where}" if f.ok and value else f"Tried to add an entry{where}"


def _search_records(f: StepFacts) -> str:
    source = f.arg("source")
    base = f"Searched {source}" if source else "Searched a master"
    return base + ": nothing found" if f.ok and f.response.get("found") is False else base


def _find_rows(f: StepFacts) -> str:
    table = f.arg("table")
    base = f"Read the {table} table" if table else "Read a shared table"
    if f.ok and f.response.get("found") is False:
        return base + ": nothing found"
    return base


def _search_tickets(f: StepFacts) -> str:
    source = f.arg("source")
    match = f.args.get("match")
    value = _clip(next(iter(match.values()), None)) if isinstance(match, dict) and match else None
    base = f"Searched earlier tickets in {source}" if source else "Searched earlier tickets"
    if value:
        base += f" for {value}"
    if f.ok:
        n = f.response.get("count")
        if f.response.get("found") is False:
            return base + ": none found"
        if isinstance(n, int) and n > 0:
            return base + f": {n} found" + (" (more exist)" if f.response.get("more") else "")
    return base


def _search_rules(f: StepFacts) -> str:
    q = f.arg("query")
    return f"Searched the rules for '{q}'" if q else "Searched the rules"


def _get_rule(f: StepFacts) -> str:
    return _of("Looked up rule", f.arg("rule_key"), "Looked up a rule")


def _load_rule(f: StepFacts) -> str:
    return _of("Read the rule", f.arg("name"), "Read a rule")


def _load_skill(f: StepFacts) -> str:
    return _of("Read the guidance", f.arg("name"), "Read some guidance")


def _search_memory(f: StepFacts) -> str:
    q, c = f.arg("query"), f.arg("collection")
    where = c or "the uploaded documents"
    return f"Searched {where} for '{q}'" if q else f"Searched {where}"


def _calculate(f: StepFacts) -> str:
    expr = f.arg("expression", 50)
    return f"Calculated {expr}" if expr else "Calculated a value"


def _derive_variant(f: StepFacts) -> str:
    v = f.arg("variant")
    status = f.response.get("status")
    base = f"Worked out option {v}" if v else "Worked out an option"
    if status == "no_valid_option":
        return base + ": no valid option"
    return base


def _submit_output(f: StepFacts) -> str:
    if f.ok is False or f.response.get("accepted") is False:
        return "Submitted the answer: not accepted yet"
    return "Submitted the answer"


def _ez_decide(f: StepFacts) -> str:
    questions = f.args.get("questions")
    names = ", ".join(sorted(questions))[:60] if isinstance(questions, dict) and questions else ""
    base = f"Asked EZOFIS Decide: {names}" if names else "Asked EZOFIS Decide"
    return base


def _generic(f: StepFacts) -> str:
    return "Used " + (_clip((f.name or "a tool").replace("_", " ")) or "a tool")


for _name, _fn in {
    "read_document": _read_document, "read_attachment": _read_document, "lookup": _lookup, "lookup_many": _lookup_many,
    "search_table": _search_table, "search_rules": _search_rules, "get_rule": _get_rule, "load_rule": _load_rule,
    "load_skill": _load_skill, "search_memory": _search_memory, "calculate": _calculate, "derive_variant": _derive_variant,
    "submit_output": _submit_output, "find_record": _find_record, "add_record": _add_record, "search_records": _search_records, "find_rows": _find_rows, "search_tickets": _search_tickets,
    "ez_decide": _ez_decide,
    "read_email": lambda f: "Read the email", "list_attachments": lambda f: "Listed the attachments",
    "detect_headings": lambda f: "Found the sections of the document", "read_form_fields": lambda f: "Read the form fields",
}.items():
    register_tool_sentence(_name, _fn)


def _called_service(f: StepFacts) -> str:
    return f"Called the {f.label}" if f.label else "Called a web service"


def _asked_agent(f: StepFacts) -> str:
    label = (f.label or "").removesuffix(" agent").removesuffix(" Agent").strip()
    return f"Asked the {label} agent" if label else "Asked another agent"


register_kind_sentence("http", _called_service)
register_kind_sentence("agent", _asked_agent)


# ------------------------------------------------------------------ events (bookkeeping rows recorded as tool_call with request.event)
def _event_sentence(f: StepFacts) -> Optional[str]:
    event = f.request.get("event")
    if event == "required_tools":
        missing = f.response.get("missing")
        names = ", ".join(str(m).replace("_", " ") for m in (missing or [])[:4])
        return f"Answer not accepted yet: {names or 'a required tool'} must be used first"
    if event == "computed_fields_ignored":
        n = f.response.get("count") or len(f.response.get("ignored") or [])
        return f"Ignored {n} calculated field{'s' if n != 1 else ''} (the platform fills them in)"
    if event == "input_notes":
        return "Noted what could not be read from the inputs"
    return None


# ------------------------------------------------------------------ one step
def _issue_text(issue: dict[str, Any]) -> str:
    msg = _clip(issue.get("message") or issue.get("msg"), MAX_CHECK_MSG) or "a check did not pass"
    rid = _clip(issue.get("id") or issue.get("rule"), 40)
    return f"{msg} (rule {rid})" if rid else msg


def _validator_sentence(resp: dict[str, Any]) -> str:
    issues = [i for i in (resp.get("issues") or []) if isinstance(i, dict)]
    errors = [i for i in issues if i.get("severity") != "warn"]
    warns = [i for i in issues if i.get("severity") == "warn"]
    if resp.get("accepted") is False or errors:
        extra = f" and {len(errors) - 1} more" if len(errors) > 1 else ""
        return f"Check failed: {_issue_text(errors[0])}{extra}" if errors else "Check failed"
    if warns:
        return f"Checks passed, with {len(warns)} warning{'s' if len(warns) != 1 else ''}"
    return "Checks passed"


def sentence_for_step(step: dict[str, Any]) -> Optional[str]:
    """The plain sentence of one stored step (``kind``, ``request``, ``response``), or ``None`` for a row that is not shown."""
    kind = step.get("kind")
    req = step.get("request") if isinstance(step.get("request"), dict) else {}
    resp = step.get("response") if isinstance(step.get("response"), dict) else {}
    if kind == "model_call":
        if resp.get("status") == "failed":
            return "The model did not answer; trying again"
        if req.get("forced_by") == "token_limit":
            return "Token limit almost reached: the agent had to submit what it had"
        if req.get("forced_by") == "repeated_calls":
            return "The agent kept repeating the same calls, so it had to submit what it had"
        if req.get("forced_final"):
            return "Last round: the agent had to submit its answer"
        return "Thought about the next step"
    if kind == "validator":
        return _validator_sentence(resp)
    if kind == "repair":
        n, mx = req.get("round"), req.get("max_repairs")
        return f"Asked the agent to fix its answer (repair {n} of {mx})" if n and mx else "Asked the agent to fix its answer"
    if kind == "tool_call":
        facts = StepFacts(kind="tool_call", name=req.get("name"), args=req.get("arguments") if isinstance(req.get("arguments"), dict) else {},
                          ok=resp.get("ok"), error=_clip(resp.get("error"), MAX_MSG), response=resp, request=req,
                          duplicate=bool(resp.get("duplicate_of_earlier_call")))
        if not facts.name:
            return _event_sentence(facts)
        try:
            kind_fn = _KINDS.get(str(req.get("tool_kind"))) if req.get("tool_kind") else None
            text = (kind_fn(facts) if kind_fn else None) or (_TOOLS.get(facts.name) or _generic)(facts) or _generic(facts)
        except Exception:  # noqa: BLE001  a bad template must never break reading a run
            text = _generic(facts)
        if facts.ok is False and facts.name != "submit_output":
            text += f" (did not work: {facts.error})" if facts.error else " (did not work)"
        if facts.duplicate:
            text += " (same answer as before)"
        return text
    return None


def narrate(steps: list[dict[str, Any]], *, final_status: Optional[str] = None) -> list[dict[str, Any]]:
    """The whole run as plain sentences, in order: ``[{"seq", "kind", "text", "tone"}]``. Plain thinking rounds are left out (they say
    nothing to a reader); a failed check is completed with how it ended ("fixed on repair 1", or "not fixed")."""
    rows: list[dict[str, Any]] = []
    pending: list[dict[str, Any]] = []  # failed checks not yet fixed
    repairs = 0
    for s in steps:
        text = sentence_for_step(s)
        if text is None:
            continue
        kind = s.get("kind")
        resp = s.get("response") if isinstance(s.get("response"), dict) else {}
        if kind == "model_call" and not (resp.get("status") == "failed" or (s.get("request") or {}).get("forced_final")):
            continue
        tone = "neutral"
        if kind == "validator":
            if resp.get("accepted") is False or text.startswith("Check failed"):
                tone = "warning"
            else:
                tone = "success"
                for p in pending:
                    p["text"] += f", fixed on repair {repairs}" if repairs else ""
                pending = []
        elif kind == "repair":
            repairs += 1
            tone = "warning"
        elif kind == "model_call":
            tone = "warning"
        elif resp.get("ok") is False:
            tone = "warning"
        row = {"seq": s.get("seq"), "kind": kind, "text": text, "tone": tone}
        if kind == "validator" and tone == "warning":
            pending.append(row)
        rows.append(row)
    if final_status in ("succeeded", "review", "failed"):
        for p in pending:
            p["text"] += ", not fixed"
    return rows
