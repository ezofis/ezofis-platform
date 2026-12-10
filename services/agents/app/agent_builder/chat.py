"""Chat agents: fill a form through a short conversation (contract: contracts/agent-builder/chat-api.md).

A chat agent's definition holds only what the builder writes (instructions, skills, tables, checks...). Everything that depends on the form
is added here, in memory, for one run: the platform's filling instructions, the output schema generated from the form, and checks that
inform the person without making the agent retry. What is still missing is worked out from the form, never taken from the model.
"""
from __future__ import annotations

import re
import unicodedata
from typing import Any, Callable, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

KIND = "chat"
DEFAULT_FOLLOW_UPS = 3
MAX_FOLLOW_UPS = 10
TAP_TYPES = ("choice", "multi_choice", "boolean", "date")

FieldType = Literal["text", "long_text", "number", "date", "date_time", "time", "boolean", "choice", "multi_choice", "table"]

PLATFORM_INSTRUCTIONS = """You fill a form through a short chat. The input has `form` (the fields), `message` (what the person just said), `today`,
any attached documents, `values` (the form as it is now, when given) and, on later turns, `conversation`.

- Fill as much as you can on every turn, so the person is asked as little as possible.
- `values` in your answer holds EVERY field known so far, keyed by field id. Leave out what is unknown.
- Choose a listed option when the person's words point to it. Write short titles, summaries and descriptions yourself from what was said.
- Never invent facts the person did not give: names, numbers, codes, prices or dates. Turn relative dates into real ones using `today`.
- If several records or table rows fit and the person named none, pick none: list them in `matches` and ask which.
- `reply` is at most two sentences, in plain words. When something required is still lacking, ask for ONE field only and put its id in
  `ask`: choices, yes/no and dates first, then typed answers. Never list everything that is missing. The screen offers the choices as
  buttons, so do not write them out. Never ask for a field that is not required, or one already filled. If nothing required is missing,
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


class Names:
    """The form's fields under other names, both ways. Field ids are often long random codes: a model that has to copy one back gets a
    character wrong now and then, and a person cannot read them. Table columns are renamed too. Unknown keys are left as they are."""

    def __init__(self, form: list[FormField], name: Callable[[FormColumn, set[str]], str]):
        self.form = form
        self.fields = self._map(form, name)
        self.columns = {f.id: self._map(f.columns or [], name) for f in form if f.type == "table"}

    @staticmethod
    def _map(fields: list[Any], name: Callable[[FormColumn, set[str]], str]) -> dict[str, str]:
        out: dict[str, str] = {}
        taken: set[str] = set()
        for f in fields:
            out[f.id] = name(f, taken)
            taken.add(out[f.id])
        return out

    def _field_id(self, key: Any) -> Any:
        return next((i for i, n in self.fields.items() if n == key), key)

    def values(self, values: Any, *, back: bool = False) -> Any:
        """``values`` keyed by id, renamed; with ``back`` the other way round."""
        if not isinstance(values, dict):
            return values
        table = {n: i for i, n in self.fields.items()} if back else self.fields
        out = {}
        for key, value in values.items():
            field_id = self._field_id(key) if back else key
            if field_id in self.columns and isinstance(value, list):
                value = [self.row(field_id, r, back=back) for r in value]
            out[table.get(key, key)] = value
        return out

    def row(self, field_id: str, row: Any, *, back: bool = False) -> Any:
        if not isinstance(row, dict):
            return row
        columns = self.columns.get(field_id) or {}
        table = {n: i for i, n in columns.items()} if back else columns
        return {table.get(k, k): v for k, v in row.items()}

    def _matches(self, matches: Any, *, back: bool) -> Any:
        if not isinstance(matches, list):
            return matches
        out = []
        for m in matches:
            if not isinstance(m, dict):
                out.append(m)
                continue
            field_id = self._field_id(m.get("field")) if back else m.get("field")
            options = []
            for o in m.get("options") or []:
                if isinstance(o, dict) and isinstance(o.get("values"), dict):
                    keyed = self.row(field_id, o["values"], back=back) if m.get("row") is not None else self.values(o["values"], back=back)
                    o = {**o, "values": keyed}
                options.append(o)
            out.append({**m, "field": field_id if back else self.fields.get(field_id, field_id), "options": options})
        return out

    def answer(self, output: Any, *, back: bool = False) -> Any:
        """An agent answer (``values`` and ``matches``), renamed."""
        if not isinstance(output, dict):
            return output
        out = dict(output)
        if "values" in out:
            out["values"] = self.values(out["values"], back=back)
        if "matches" in out:
            out["matches"] = self._matches(out["matches"], back=back)
        if isinstance(out.get("ask"), str):
            out["ask"] = self._field_id(out["ask"]) if back else self.fields.get(out["ask"], out["ask"])
        return out

    def inputs(self, inputs: dict[str, Any]) -> dict[str, Any]:
        """The inputs of one run as the model sees them."""
        if not self.form:
            return inputs
        out = dict(inputs)
        out["form"] = [{**f.model_dump(exclude_none=True), "id": self.fields[f.id],
                        **({"columns": [{**c.model_dump(exclude_none=True), "id": self.columns[f.id][c.id]} for c in f.columns]} if f.columns else {})}
                       for f in self.form]
        if "values" in out:
            out["values"] = self.values(out["values"])
        if isinstance(out.get("conversation"), list):
            out["conversation"] = [{**t, "answer": self.answer(t.get("answer"))} if isinstance(t, dict) else t for t in out["conversation"]]
        return out


_PLAIN_ID = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,39}")


def _unique(base: str, taken: set[str], suffix: str) -> str:
    name, n = base, 1
    while name in taken:
        n += 1
        name = base + suffix.format(n)
    return name


def model_names(form: list[FormField]) -> Names:
    """Names for the model: an id that is already a short word stays; any other becomes one made from the label (``needed_by``)."""
    kept = {c.id for f in form for c in [f, *(f.columns or [])] if _PLAIN_ID.fullmatch(c.id)}

    def name(f: FormColumn, taken: set[str]) -> str:
        if f.id in kept:
            return f.id
        plain = unicodedata.normalize("NFKD", f.label).encode("ascii", "ignore").decode()
        base = "_".join(re.findall(r"[a-z0-9]+", plain.lower()))[:40] or "field"
        if base[0].isdigit():
            base = f"field_{base}"
        return _unique(base, taken | kept, "_{}")

    return Names(form, name)


def display_names(form: list[FormField]) -> Names:
    """Names for people: the field labels."""
    return Names(form, lambda f, taken: _unique(f.label, taken, " ({})"))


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
            "ask": {"type": "string"},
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
    """Required fields, and required table cells, that have no value. Those answered with a tap come first."""
    missing: list[dict[str, Any]] = []
    for f in form:
        value = values.get(f.id)
        if f.required and _empty(value):
            missing.append({"field": f.id, "label": f.label, "type": f.type, **({"options": f.options} if f.options else {})})
        elif f.type == "table" and isinstance(value, list):
            for i, row in enumerate(value):
                for c in f.columns or []:
                    if c.required and _empty((row or {}).get(c.id)):
                        missing.append({"field": f.id, "label": f"{f.label}, row {i + 1}: {c.label}", "row": i, "column": c.id})
    return sorted(missing, key=lambda m: m.get("type") not in TAP_TYPES)  # stable: form order within each group


def next_ask(missing: list[dict[str, Any]], wanted: Any) -> Optional[str]:
    """The one field to ask for now: the agent's own choice when it is still missing, else the first one."""
    fields = [m["field"] for m in missing if "row" not in m]
    return wanted if wanted in fields else next(iter(fields), None)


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
    missing = missing_fields(form, values)
    return {"reply": out.get("reply") or "", "values": values, "missing": missing, "ask": next_ask(missing, out.get("ask")),
            "matches": out.get("matches") or [], "notes": out.get("notes") or [], "checks": check_view(definition, steps),
            "follow_ups_left": max(limit - (turn - 1), 0)}
