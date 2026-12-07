"""Chat agents: fill a form through a short conversation (contract: contracts/agent-builder/chat-api.md).

A chat agent's definition holds only what the builder writes (instructions, skills, tables, checks...). Everything that depends on the form
is added here, in memory, for one run: the platform's filling instructions, the output schema generated from the form, and checks that
inform the person without making the agent retry. What is still missing is worked out from the form, never taken from the model.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

KIND = "chat"
DEFAULT_FOLLOW_UPS = 3
MAX_FOLLOW_UPS = 10

FieldType = Literal["text", "long_text", "number", "date", "date_time", "time", "boolean", "choice", "multi_choice", "table"]

PLATFORM_INSTRUCTIONS = """You fill a form through a short chat. The input has `form` (the fields), `message` (what the person just said), `today`,
any attached documents, `values` (the form as it is now, when given) and, on later turns, `conversation`.

- Fill as much as you can on every turn, so the person is asked as little as possible.
- `values` in your answer holds EVERY field known so far, keyed by field id. Leave out what is unknown.
- Choose a listed option when the person's words point to it. Write short titles, summaries and descriptions yourself from what was said.
- Never invent facts the person did not give: names, numbers, codes, prices or dates. Turn relative dates into real ones using `today`.
- If several records or table rows fit and the person named none, pick none: list them in `matches` and ask which.
- `reply` is at most two sentences, in plain words, asking at once for everything required that you still lack. If nothing is missing,
  say the form is ready to review.

The builder's own instructions follow.
"""


class FormColumn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=200)
    type: FieldType = "text"
    required: bool = False
    options: Optional[list[str]] = Field(default=None, max_length=500)


class FormField(FormColumn):
    help: Optional[str] = Field(default=None, max_length=500)
    columns: Optional[list[FormColumn]] = Field(default=None, max_length=50)


def _value_schema(f: FormColumn) -> dict[str, Any]:
    option: dict[str, Any] = {"type": "string", **({"enum": list(f.options)} if f.options else {})}
    if f.type == "number":
        return {"type": "number"}
    if f.type == "boolean":
        return {"type": "boolean"}
    if f.type == "choice":
        return option
    if f.type == "multi_choice":
        return {"type": "array", "items": option}
    if f.type == "date":
        return {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"}
    if f.type == "table":
        columns = getattr(f, "columns", None) or []
        return {"type": "array", "items": {"type": "object", "additionalProperties": False, "properties": {c.id: _value_schema(c) for c in columns}}}
    return {"type": "string"}


def output_schema(form: list[FormField]) -> dict[str, Any]:
    return {
        "type": "object",
        "required": ["reply", "values"],
        "properties": {
            "reply": {"type": "string"},
            "values": {"type": "object", "additionalProperties": False, "properties": {f.id: _value_schema(f) for f in form}},
            "matches": {"type": "array", "items": {"type": "object", "required": ["field", "options"], "properties": {
                "field": {"type": "string"},
                "row": {"type": "integer", "minimum": 0},
                "options": {"type": "array", "items": {"type": "object", "required": ["label"], "properties": {
                    "label": {"type": "string"}, "values": {"type": "object"}}}},
            }}},
            "notes": {"type": "array", "items": {"type": "object", "required": ["text"], "properties": {
                "text": {"type": "string"}, "source": {"type": "string"}}}},
        },
    }


def parse_form(raw: Any) -> list[FormField]:
    """The form description of one run. A run without one (a workflow step, an evaluation case) fills no fields."""
    return [FormField.model_validate(f) for f in raw] if isinstance(raw, list) else []


def for_run(definition: Any, inputs: dict[str, Any]) -> Any:
    """The definition one chat run uses: an in-memory copy, the stored version is untouched."""
    form = parse_form(inputs.get("form"))
    return definition.model_copy(update={
        "instructions": f"{PLATFORM_INSTRUCTIONS}\n{definition.instructions}",
        "output": definition.output.model_copy(update={"json_schema": output_schema(form), "schema_ref": None, "routing": None}),
        # a business check informs the person; it never sends the agent round again
        "validators": [v.model_copy(update={"severity": "warn"}) for v in definition.validators],
        "inputs": definition.inputs.model_copy(update={"fields": []}),  # the form, values and conversation must all reach the model
    })


def _empty(value: Any) -> bool:
    return value is None or value == [] or (isinstance(value, str) and not value.strip())


def missing_fields(form: list[FormField], values: dict[str, Any]) -> list[dict[str, Any]]:
    """Required fields, and required table cells, that have no value."""
    missing: list[dict[str, Any]] = []
    for f in form:
        value = values.get(f.id)
        if f.required and _empty(value):
            missing.append({"field": f.id, "label": f.label})
        elif f.type == "table" and isinstance(value, list):
            for i, row in enumerate(value):
                for c in f.columns or []:
                    if c.required and _empty((row or {}).get(c.id)):
                        missing.append({"field": f.id, "label": f"{f.label}, row {i + 1}: {c.label}", "row": i, "column": c.id})
    return missing


def check_view(definition: Any, steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Each check of the accepted answer with its outcome, so a check that did not run is never shown as passed."""
    last = next((s for s in reversed(steps) if s.get("kind") == "validator"), None)
    response = (last or {}).get("response")
    results = response.get("results") if isinstance(response, dict) else None
    names = {v.id: v.name or v.id for v in definition.validators}
    return [{"id": r["validator_id"], "name": names.get(r["validator_id"], r["validator_id"]), "outcome": r["outcome"],
             "message": r["message"] if r["outcome"] != "passed" else ""} for r in (results or [])]


def turn_view(definition: Any, form: list[FormField], output: Optional[dict[str, Any]], steps: list[dict[str, Any]], turn: int) -> dict[str, Any]:
    out = output or {}
    values = out.get("values") if isinstance(out.get("values"), dict) else {}
    limit = definition.chat.max_follow_ups if definition.chat else DEFAULT_FOLLOW_UPS
    return {"reply": out.get("reply") or "", "values": values, "missing": missing_fields(form, values),
            "matches": out.get("matches") or [], "notes": out.get("notes") or [], "checks": check_view(definition, steps),
            "follow_ups_left": max(limit - (turn - 1), 0)}
