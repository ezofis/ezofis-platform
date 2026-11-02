"""What we send Burgr must use the names its API documents, or Burgr silently ignores it.

Found on the public demo (2 Nov 2026): `goal: "speed"` returned the same model as `cost`, and custom weights sent at
the top level of `preferences` (quality, cost, speed, max_cost, ...) had no effect. The documented names are `fastest`
and a `criteria` object (quality_weight, cost_weight, speed_weight, min_score, max_cost_per_request, max_latency_ms,
min_context_tokens). https://burgr.ai/#/docs
"""
from __future__ import annotations

import pytest

from app.llm import burgr_route
from app.llm.burgr_route import _option_for_goal, build_preferences

MIX = {"quality": 60, "cost": 30, "speed": 10, "max_cost": None, "max_latency_ms": None, "min_context": None, "min_score": None}
NAMES = ["gpt-4.1-mini", "gpt-5-nano"]
# What the docs allow in `preferences`, as far as this code uses it.
DOCUMENTED = {"goal", "providers", "models", "criteria", "compliance", "include_private", "private_only", "exclude", "retirement_buffer_days"}
LEGACY_TOP_LEVEL = {"quality", "cost", "speed", "max_cost", "max_latency_ms", "min_context", "min_score"}


@pytest.mark.parametrize(
    "ours,theirs",
    [("balanced", "balanced"), ("cost", "cost"), ("quality", "quality"), ("speed", "fastest"), ("custom", "custom")],
)
def test_goals_are_sent_under_the_names_burgr_accepts(ours, theirs):
    assert build_preferences(ours, MIX, NAMES, prompt_check=False)["goal"] == theirs


def test_an_unknown_goal_becomes_balanced_explicitly_not_by_accident():
    assert build_preferences("nonsense", MIX, NAMES, prompt_check=False)["goal"] == "balanced"


def test_custom_weights_go_under_criteria_with_the_documented_names():
    mix = dict(MIX, quality=70, cost=20, speed=10, max_cost=0.02, max_latency_ms=1500, min_context=32000, min_score=8)
    prefs = build_preferences("custom", mix, NAMES, prompt_check=False)

    assert prefs["criteria"] == {
        "quality_weight": 70, "cost_weight": 20, "speed_weight": 10,
        "max_cost_per_request": 0.02, "max_latency_ms": 1500, "min_context_tokens": 32000, "min_score": 8,
    }


def test_unset_limits_are_not_sent():
    prefs = build_preferences("custom", MIX, NAMES, prompt_check=False)
    assert set(prefs["criteria"]) == {"quality_weight", "cost_weight", "speed_weight"}


@pytest.mark.parametrize("goal", ["balanced", "cost", "quality", "speed", "custom"])
def test_nothing_burgr_would_ignore_is_sent_at_the_top_level(goal):
    prefs = build_preferences(goal, dict(MIX, max_cost=0.5, min_score=7), NAMES, prompt_check=True)

    assert set(prefs) <= DOCUMENTED, f"unknown preference fields: {set(prefs) - DOCUMENTED}"
    assert not (set(prefs) & LEGACY_TOP_LEVEL)


def test_criteria_only_accompany_the_custom_goal():
    assert "criteria" not in build_preferences("cost", MIX, NAMES, prompt_check=False)
    assert "criteria" not in build_preferences("speed", MIX, NAMES, prompt_check=False)


def test_models_providers_and_the_prompt_check_are_kept():
    prefs = build_preferences("balanced", MIX, NAMES, prompt_check=True)
    assert prefs["models"] == NAMES and prefs["providers"] == ["azure", "openai"] and prefs["compliance"] is True
    assert "compliance" not in build_preferences("balanced", MIX, NAMES, prompt_check=False)
    assert build_preferences("balanced", MIX, NAMES, prompt_check=False, providers=["openai"])["providers"] == ["openai"]


# ----------------------------------------------------- choosing from Burgr's ranked answer

def _row(model, score, cost):
    return {"model": model, "burgr_score": score, "burgr_cost": cost}


RANKED = [_row("fast-but-pricey", 8.0, 0.0050), _row("middle", 7.0, 0.0010), _row("cheap", 5.0, 0.0002)]


def test_fastest_keeps_burgrs_first_choice_and_is_not_turned_into_cheapest():
    # The old code re-sorted "speed" by cost and picked the last row here.
    assert _option_for_goal(RANKED, "speed")["model"] == "fast-but-pricey"


def test_cost_still_picks_the_cheapest_and_quality_the_strongest():
    assert _option_for_goal(RANKED, "cost")["model"] == "cheap"
    assert _option_for_goal(RANKED, "quality")["model"] == "fast-but-pricey"


def test_balanced_keeps_burgrs_order():
    assert _option_for_goal(RANKED, "balanced")["model"] == "fast-but-pricey"


def test_custom_keeps_burgrs_order_within_our_limits(monkeypatch):
    monkeypatch.setattr(burgr_route, "_mix", dict(MIX, max_cost=0.002))
    assert _option_for_goal(RANKED, "custom")["model"] == "middle"       # first one under the cost cap, in Burgr's order


def test_custom_with_nothing_inside_the_limits_keeps_the_catalog_order(monkeypatch):
    monkeypatch.setattr(burgr_route, "_mix", dict(MIX, max_cost=0.00001))
    assert _option_for_goal(RANKED, "custom") is None


def test_no_ranked_models_means_no_decision():
    assert _option_for_goal([], "speed") is None
