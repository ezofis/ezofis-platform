"""The reading limit: the ``limits`` draft section writes ``model.params.token_budget`` as a named level."""
import pytest
from fastapi import HTTPException

from app import config
from app.agent_builder.builtin import builtin_path
from app.agent_builder.definition import load_definition
from app.agent_builder.draft_api import build_candidate, limits_view


def _head():
    return load_definition(builtin_path("document-preparation").read_text(encoding="utf-8"), "yaml").to_dict()


def test_a_level_sets_the_token_budget_and_nothing_else():
    head = _head()
    out = build_candidate(head, "limits", {"level": "large"})
    assert out["model"]["params"]["token_budget"] == 300_000 and "token_ceiling" not in out["model"]["params"]
    assert out["instructions"] == head["instructions"]
    assert limits_view(300_000)["level"] == "large" and limits_view(150_000)["level"] == "custom" and limits_view(None)["level"] == "none"


def test_levels_above_the_server_maximum_are_refused(monkeypatch):
    for bad in ({"level": "very_large"}, {"level": "huge"}, {"level": "large", "token_budget": 9}, "large", None):
        with pytest.raises(HTTPException) as e:
            build_candidate(_head(), "limits", bad)
        assert e.value.status_code == 422
    monkeypatch.setattr(config._base_settings(), "agent_builder_max_reading_level", "very_large", raising=False)
    assert build_candidate(_head(), "limits", {"level": "very_large"})["model"]["params"]["token_budget"] == 600_000
