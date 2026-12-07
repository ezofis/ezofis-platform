"""Chat agents (contracts/agent-builder/chat-api.md): what one run adds, and what the platform works out itself."""
from __future__ import annotations

import pytest
from jsonschema import Draft202012Validator

from app.agent_builder import chat
from app.agent_builder.definition import definition_from_dict

FORM = [
    {"id": "department", "label": "Department", "type": "choice", "required": True, "options": ["Engineering", "Design"]},
    {"id": "needed_by", "label": "Needed by", "type": "date", "required": True},
    {"id": "items", "label": "Items", "type": "table", "required": True, "columns": [
        {"id": "description", "label": "Description", "required": True},
        {"id": "unit_price", "label": "Unit price", "type": "number", "required": True}]},
]


def _definition(**over):
    raw = {"agent": "buyer", "kind": "chat", "instructions": "Help buy things.", "tools": ["submit_output"],
           "inputs": {"fields": ["message"]}, "chat": {"max_follow_ups": 2},
           "validators": [{"id": "BUDGET", "name": "Within budget", "severity": "error", "when": "has(values.department)",
                           "expect": "values.department == 'Design'", "message": "Over budget."}]}
    raw.update(over)
    return definition_from_dict(raw)


def test_a_run_gets_the_form_schema_the_platform_instructions_and_checks_that_only_inform():
    stored = _definition()
    run = chat.for_run(stored, {"form": FORM})
    assert run.instructions.startswith(chat.PLATFORM_INSTRUCTIONS) and run.instructions.endswith("Help buy things.")
    assert [v.severity for v in run.validators] == ["warn"]
    assert run.inputs.fields == []
    assert stored.instructions == "Help buy things." and stored.validators[0].severity == "error"


@pytest.mark.parametrize("values, ok", [
    ({"department": "Design", "needed_by": "2027-01-11", "items": [{"description": "Laptop", "unit_price": 1190}]}, True),
    ({"department": "Sales"}, False),
    ({"needed_by": "next month"}, False),
    ({"colour": "red"}, False),
])
def test_the_output_schema_only_takes_values_the_form_can_hold(values, ok):
    schema = chat.output_schema(chat.parse_form(FORM))
    assert Draft202012Validator(schema).is_valid({"reply": "r", "values": values}) is ok


def test_missing_fields_and_table_cells_come_from_the_form():
    missing = chat.missing_fields(chat.parse_form(FORM), {"department": "Design", "items": [{"description": "Laptop"}]})
    assert [(m["field"], m.get("column")) for m in missing] == [("needed_by", None), ("items", "unit_price")]


def test_a_skipped_check_is_not_reported_as_passed_and_follow_ups_run_out():
    steps = [{"kind": "validator", "response": {"accepted": True, "issues": [], "results": [
        {"validator_id": "BUDGET", "outcome": "skipped", "message": ""}]}}]
    view = chat.turn_view(_definition(), chat.parse_form(FORM), {"reply": "r", "values": {}}, steps, turn=3)
    assert view["checks"] == [{"id": "BUDGET", "name": "Within budget", "outcome": "skipped", "message": ""}]
    assert view["follow_ups_left"] == 0
