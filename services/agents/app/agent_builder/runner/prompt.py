"""Prompt assembly (design section 5 step 3).

system = instructions + always-on skills and rules + catalogue of on-demand items
         + rule-book summary + resources + output contract + authority order
user   = selected input fields + documents (inline when small, else by reference)
"""
from __future__ import annotations

import json
from typing import Any, Optional

from app.agent_builder.contracts import rule_is_active
from app.agent_builder.definition import AgentDefinition
from app.agent_builder.validators.schema_info import strip_computed_schema

INLINE_DOCUMENT_CHARS = 20000


def compact_json(value: Any, **kw: Any) -> str:
    """The same JSON value without the layout whitespace (no indent, no space after ``,`` and ``:``): parses back to exactly the same value, costs fewer tokens."""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, **kw)


def get_path(data: Any, path: str) -> Any:
    cur = data
    for part in path.split("."):
        if isinstance(cur, dict) and part in cur:
            cur = cur[part]
        else:
            return None
    return cur


def _prompt_files(files: Any) -> Any:
    """The ``files`` input as the model sees it: names and blob paths only. ``content_b64`` (the caller's inline bytes for a small file) is
    the file itself: put in the prompt it is hundreds of thousands of characters of base64 the model cannot use, and a request that big is
    refused by Azure's rate limiter at admission (a 429 on an idle deployment). The model reads files through the tools."""
    if not isinstance(files, list):
        return files
    return [{k: v for k, v in f.items() if k != "content_b64"} if isinstance(f, dict) else f for f in files]


def _typed_value(typed: Any, path: str) -> Any:
    """A value typed in try or an evaluation case for the declared input ``path``. The text box of a dotted input (``steps.qualify``)
    sends it under that literal name, so the flat key is looked up too. Text that is a JSON object or list (a pasted step result) is
    read as that value; any other text stays text."""
    value = get_path(typed, path)
    if value is None and isinstance(typed, dict):
        value = typed.get(path)
    if isinstance(value, str) and value.lstrip()[:1] in ("{", "["):
        try:
            parsed = json.loads(value, strict=False)
        except ValueError:
            return value
        if isinstance(parsed, (dict, list)):
            return parsed
    return value


def _has_value(value: Any) -> bool:
    return value not in (None, "", [], {})


def select_fields(definition: AgentDefinition, inputs: dict[str, Any]) -> dict[str, Any]:
    """The definition's ``inputs.fields`` by dotted path; all non-document input when none are listed. File bytes never go in.
    Typed values (``inputs["fields"]``, from try and evaluation) fill a field the real input does not have; see ``_typed_value``."""
    if definition.inputs.fields:
        typed = inputs.get("fields")  # try and evaluation send typed values here, not at the top level
        picked = {}
        for p in definition.inputs.fields:
            value = get_path(inputs, p)
            if value is None:
                value = inputs.get(p)  # a workflow step sends each mapped field under its declared name ("ticket.body")
            picked[p] = _typed_value(typed, p) if value is None else value
        message = inputs.get("message")
        if isinstance(message, str) and message.strip() and "message" not in picked and not any(_has_value(v) for v in picked.values()):
            picked["message"] = message  # Try it: the person typed free text and filled no field; the agent still reads it
    else:
        picked = {k: v for k, v in inputs.items() if k != "documents"}
    return {k: (_prompt_files(v) if k == "files" or k.startswith("files.") else v) for k, v in picked.items()}


def document_text(doc: dict[str, Any]) -> str:
    if doc.get("pages"):
        return "\n\n".join(f"[page {p['page']}]\n{p.get('text', '')}" for p in doc["pages"])
    return str(doc.get("text", ""))


def _doc_is_readable(doc: dict[str, Any]) -> bool:
    return not doc.get("unreadable") and bool(document_text(doc).strip())


def build_system_prompt(
    definition: AgentDefinition, rulebooks: dict[str, dict[str, Any]], rulebook_rows: dict[str, list[dict[str, Any]]],
    output_schema: dict[str, Any],
) -> str:
    parts: list[str] = [definition.instructions.strip()]

    always = [s for s in definition.skills if s.enabled and s.mode == "always"]
    if always:
        parts.append("## Skills (always apply)\n" + "\n\n".join(f"### {s.name}\n{s.body.strip()}" for s in always))
    arules = [r for r in definition.rules if r.mode == "always"]
    if arules:
        parts.append("## Rules (always apply)\n" + "\n\n".join(f"### {r.name}\n{r.body.strip()}" for r in arules))

    cat: list[str] = []
    for s in definition.skills:
        if s.enabled and s.mode in ("on_demand", "example"):
            cat.append(f"- {'example' if s.mode == 'example' else 'skill'} `{s.name}`: {s.description or '(no description)'}  -> load_skill")
    for r in definition.rules:
        if r.mode in ("on_demand", "example"):
            cat.append(f"- {'example' if r.mode == 'example' else 'rule'} `{r.name}`: {r.description or '(no description)'}  -> load_rule")
    if cat:
        parts.append("## On-demand material (load only what you need)\n" + "\n".join(cat))

    if rulebooks:
        lines = []
        names = list(rulebooks)
        keys = {n: {str(r["rule_key"]).strip().upper() for r in rulebook_rows.get(n, []) if rule_is_active(r)} for n in names}
        for i, (name, rb) in enumerate(rulebooks.items()):
            rows = [r for r in rulebook_rows.get(name, []) if rule_is_active(r)]
            lines.append(f"### {name} (revision {rb['revision']}, {len(rows)} rules" + (f", precedence {i + 1} of {len(names)}" if len(names) > 1 else "") + ")")
            for r in rows[:200]:
                k = str(r["rule_key"]).strip().upper()
                over = [n for n in names[i + 1:] if k in keys[n]]
                under = [n for n in names[:i] if k in keys[n]]
                note = (f" (overrides {', '.join(over)})" if over else "") + (f" (OVERRIDDEN by {', '.join(under)}: do not use this one)" if under else "")
                lines.append(f"- {r['rule_key']}" + (f" [{r['severity']}]" if r.get("severity") else "") + (f": {r['category']}" if r.get("category") else "") + note)
            if rb.get("authority_order"):
                lines.append("Authority order (higher wins on conflict): " + " > ".join(map(str, rb["authority_order"])))
        head = "## Rule books (use search_rules / get_rule for the full text; cite rule ids)"
        if len(names) > 1:
            head += "\nThe rule books are listed in precedence order: when the same rule id is in several, the EARLIER book wins."
        parts.append(head + "\n" + "\n".join(lines))

    res = [f"- {r.name} ({r.kind})" for r in definition.resources]
    res += [f"- {t.name} (shared table, read with find_rows{', change with change_rows' if t.write else ''})" + (f": {t.description}" if t.description else "") for t in (definition.data_tables or [])]
    if res:
        parts.append("## Resources available through tools\n" + "\n".join(res))

    contract = ["## Output contract",
                "Finish ONLY by calling `submit_output` with an `output` object that matches this JSON Schema. "
                "Do not answer in plain text. If submit_output returns errors, fix them and submit again. "
                "Never invent values: if information is missing, say so in the output fields provided for that.",
                "```json\n" + compact_json(strip_computed_schema(output_schema)) + "\n```"]
    if definition.required_tools:
        contract.append("`submit_output` is refused until you have called these tools at least once each: "
                        + ", ".join(f"`{t}`" for t in definition.required_tools) + ".")
    if definition.output.routing:
        contract.append(f"The field `{definition.output.routing.field}` decides the outcome.")
    parts.append("\n".join(contract))
    return "\n\n".join(parts)


def build_user_message(definition: AgentDefinition, inputs: dict[str, Any], documents: dict[str, Any], *, has_read_document: bool,
                       inline_chars: int = INLINE_DOCUMENT_CHARS) -> tuple[str, dict[str, Any]]:
    """Returns (message, notes). ``notes`` records unreadable / truncated documents."""
    parts = ["## Input\n" + compact_json(select_fields(definition, inputs), default=str)]
    notes: dict[str, Any] = {"unreadable": [], "truncated": [], "by_reference": []}
    readable = {k: d for k, d in documents.items() if _doc_is_readable(d)}
    notes["unreadable"] = sorted(set(documents) - set(readable))
    total = sum(len(document_text(d)) for d in readable.values())
    if readable:
        if total <= inline_chars:
            parts.append("## Documents\n" + "\n\n".join(f"### {k} ({d.get('name', k)})\n{document_text(d)}" for k, d in readable.items()))
        elif has_read_document:
            notes["by_reference"] = sorted(readable)
            parts.append("## Documents (too long to include; read them with read_document)\n" + "\n".join(
                f"- {k} ({d.get('name', k)}): {len(d.get('pages') or [])} pages, {len(document_text(d))} characters" for k, d in readable.items()))
        else:
            budget, chunks = inline_chars, []
            for k, d in readable.items():
                t = document_text(d)[:max(budget, 0)]
                if len(t) < len(document_text(d)):
                    notes["truncated"].append(k)
                chunks.append(f"### {k} ({d.get('name', k)})\n{t}")
                budget -= len(t)
            parts.append("## Documents (TRUNCATED to the input size limit: " + ", ".join(notes["truncated"]) + ")\n" + "\n\n".join(chunks))
    if notes["unreadable"]:
        parts.append("## Unreadable attachments (could not be read; do not guess their content, flag them)\n" + "\n".join(f"- {k}" for k in notes["unreadable"]))
    return "\n\n".join(parts), notes
