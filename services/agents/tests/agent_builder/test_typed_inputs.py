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
