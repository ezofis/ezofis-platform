"""Typed values from try and evaluation (``inputs.fields``) reach an agent that declares those inputs."""
from types import SimpleNamespace

from app.agent_builder.runner.prompt import select_fields


def _definition(*fields):
    return SimpleNamespace(inputs=SimpleNamespace(fields=list(fields)))


def test_typed_values_reach_declared_inputs():
    assert select_fields(_definition("email_body"), {"fields": {"email_body": "hello"}}) == {"email_body": "hello"}


def test_top_level_value_wins_and_missing_stays_none():
    inputs = {"email_body": "top", "fields": {"email_body": "typed"}}
    assert select_fields(_definition("email_body", "subject"), inputs) == {"email_body": "top", "subject": None}


def test_a_declared_fields_path_still_works():
    assert select_fields(_definition("fields.email_body"), {"fields": {"email_body": "x"}}) == {"fields.email_body": "x"}


QUALIFY = '{"decision": "qualify", "project_type": "modernization",\n "matched_items": [{"item": "Door operator", "category": "door_operator"}]}'


def test_a_dotted_input_typed_under_its_own_name_reaches_the_agent():
    # Try it sends the "Steps qualify" box as {"steps.qualify": ...}: a flat key, not steps -> qualify.
    out = select_fields(_definition("email", "steps.qualify"), {"fields": {"email": "hi", "steps.qualify": QUALIFY}})
    assert out["email"] == "hi"
    assert out["steps.qualify"] == {"decision": "qualify", "project_type": "modernization",
                                    "matched_items": [{"item": "Door operator", "category": "door_operator"}]}


def test_typed_json_text_is_read_as_data_and_other_text_stays_text():
    d = _definition("a", "b", "c", "d")
    out = select_fields(d, {"fields": {"a": "[1, 2]", "b": "{not json", "c": "plain text", "d": "\"quoted\""}})
    assert out == {"a": [1, 2], "b": "{not json", "c": "plain text", "d": "\"quoted\""}


def test_real_nested_input_wins_over_a_typed_value():
    inputs = {"steps": {"qualify": {"decision": "disqualify"}}, "fields": {"steps.qualify": QUALIFY}}
    assert select_fields(_definition("steps.qualify"), inputs) == {"steps.qualify": {"decision": "disqualify"}}


def test_a_dotted_field_mapped_in_a_workflow_step_arrives_under_its_flat_name():
    inputs = {"files": [], "ticket.body": "Please change the price", "ticket.subject": ""}
    assert select_fields(_definition("ticket.subject", "ticket.body"), inputs) == {"ticket.subject": "", "ticket.body": "Please change the price"}


def test_free_text_typed_in_try_it_reaches_the_agent_when_no_listed_field_is_filled():
    definition = _definition("ticket.subject", "ticket.body")
    assert select_fields(definition, {"files": [], "message": "Please change ZZ-100"}) == {
        "ticket.subject": None, "ticket.body": None, "message": "Please change ZZ-100"}
    # a filled field wins: the message is not added next to it
    assert "message" not in select_fields(definition, {"files": [], "message": "x", "ticket.body": "Real body"})
    # no free text, nothing added
    assert "message" not in select_fields(definition, {"files": []})
