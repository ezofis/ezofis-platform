"""The answer format of a Prompt agent step that keeps its own prompt.

`{"kind": "text"}` is a plain text answer (a summary). `{"kind": "json", "fields": [...]}` is a JSON object, where a field is
`{"name", "type", "required", "fields"?}`: `list` has one row of `fields` per item, `group` has one set of them.
The user sees and corrects the format before it is saved on the step.
"""
from __future__ import annotations

import json
from typing import Any, Optional

FIELD_TYPES = ("text", "number", "date", "yes_no", "list", "group")
NESTED = ("list", "group")
MAX_FIELDS = 60
_EXAMPLES = {"text": "text", "number": 0, "date": "YYYY-MM-DD", "yes_no": True}


def clean_fields(raw: Any, depth: int = 0) -> list[dict[str, Any]]:
    """The usable fields of a saved or proposed format; unknown types become text, nesting stops at the second level."""
    fields: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()[:100]
        if not name or name in seen:
            continue
        seen.add(name)
        kind = item.get("type") if item.get("type") in FIELD_TYPES else "text"
        field: dict[str, Any] = {"name": name, "type": kind, "required": item.get("required") is True}
        if kind in NESTED:
            children = clean_fields(item.get("fields"), depth + 1) if depth < 1 else []
            if children:
                field["fields"] = children
            elif kind == "group":
                field["type"] = "text"
        fields.append(field)
    return fields[:MAX_FIELDS]


def _field_of(name: str, value: Any) -> dict[str, Any]:
    field: dict[str, Any] = {"name": name, "type": "text", "required": False}
    if isinstance(value, bool):
        field["type"] = "yes_no"
    elif isinstance(value, (int, float)):
        field["type"] = "number"
    elif isinstance(value, dict) and value:
        field.update(type="group", fields=[_field_of(k, v) for k, v in value.items()])
    elif isinstance(value, list):
        field["type"] = "list"
        if value and isinstance(value[0], dict):
            field["fields"] = [_field_of(k, v) for k, v in value[0].items()]
    return field


def sample_fields(prompt: str) -> Optional[list[dict[str, Any]]]:
    """The fields of the JSON object written in the prompt, or None. The biggest one is taken; a JSON list at the top is not used."""
    decoder = json.JSONDecoder()
    best: dict[str, Any] = {}
    size = position = 0
    while position < len(prompt):
        starts = [i for i in (prompt.find("{", position), prompt.find("[", position)) if i >= 0]
        if not starts:
            break
        start = min(starts)
        try:
            value, end = decoder.raw_decode(prompt, start)
        except ValueError:
            position = start + 1
            continue
        if isinstance(value, dict) and value and end - start > size:
            best, size = value, end - start
        position = end
    return clean_fields([_field_of(k, v) for k, v in best.items()]) or None


def _example(fields: list[dict[str, Any]]) -> dict[str, Any]:
    def value(field: dict[str, Any]) -> Any:
        children = field.get("fields")
        if field["type"] == "list":
            return [_example(children)] if children else ["text"]
        return _example(children or []) if field["type"] == "group" else _EXAMPLES[field["type"]]

    return {field["name"]: value(field) for field in fields}


def instructions(output_format: dict[str, Any]) -> str:
    """What is added after the user's prompt so the answer has the saved format."""
    if output_format.get("kind") == "text":
        return "Answer with plain text only: no JSON and no code fences."
    shape = json.dumps(_example(clean_fields(output_format.get("fields"))), ensure_ascii=False, indent=2)
    return (
        "Answer with one JSON object only: no explanation and no code fences. Use exactly these names and this shape "
        f"(the values show the type only):\n{shape}\nUse null for anything that is not in the document. Never guess a value."
    )


def _is_empty(value: Any) -> bool:
    return value is None or value == [] or value == {} or (isinstance(value, str) and not value.strip())


def missing_required(fields: list[dict[str, Any]], answer: Any, prefix: str = "") -> list[str]:
    """Names of the required fields the answer leaves empty; in a list, every row is checked."""
    answer = answer if isinstance(answer, dict) else {}
    missing: list[str] = []
    for field in fields:
        name, value = field["name"], answer.get(field["name"])
        if _is_empty(value):
            if field.get("required"):
                missing.append(prefix + name)
            continue
        rows = value if field["type"] == "list" and isinstance(value, list) else [value]
        for row in rows if field.get("fields") else []:
            for inner in missing_required(field["fields"], row, f"{prefix}{name}."):
                if inner not in missing:
                    missing.append(inner)
    return missing
