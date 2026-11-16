"""Replay of recorded legacy qualifier runs (offline): conversion to the new schema, validators, and a real evaluation run on the
in-memory path (no model). Synthetic records only."""
import json
import os

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin.ftl_replay import NO_EVIDENCE, category_of, legacy_to_output, replay_script  # noqa: E402
from app.agent_builder.evaluation.cases import EvalCase  # noqa: E402
from app.agent_builder.tools.builtin import schema_issues  # noqa: E402
from tests.agent_builder import ftl_support as F  # noqa: E402

LEGACY = {"qualify": "qualify", "project_type": "modernization", "confidence": 0.72, "ai_insight": "Pursue — modernization with roller guides. Confirm qty, then quote.",
          "matched_items": [{"item": "Car roller guide assemblies, top and bottom", "category": "roller guide assemblies", "match": "exact",
                             "catalog_ref": "WRG_ROLLER_GUIDE_RG100", "note": "family clear"},
                            {"item": "Door operators: new GAL MOVFE", "category": "door operators", "match": "exact", "catalog_ref": "SGV2 CAR DOOR OPERATOR - LINEAR SYSTEM MOD KITS", "note": ""}],
          "hold_items": [{"item": "Car safeties type B", "category": "car safeties", "match": "ambiguous", "catalog_ref": None}],
          "excluded_items": [{"item": "Hall lanterns", "reason": "out of scope"}], "flags": ["needs engineering review"], "reasoning": "Roller guides are called out. Door operators are ambiguous."}


def test_category_mapping_follows_the_legacy_keyword_tags():
    assert category_of({"item": "Formula System Power Supply for the detector", "category": "detector"}) == "power_supply"
    assert category_of({"item": "x", "category": "unidirectional car safeties"}) == "car_safety"
    assert category_of({"item": "new SGV2 operator", "category": ""}) == "door_operator"
    assert category_of({"item": "pit steel", "category": ""}) == "other"


def test_conversion_matches_the_schema_and_marks_what_was_not_recorded():
    out = legacy_to_output(LEGACY, known_codes={"WRG_ROLLER_GUIDE_RG100"})
    assert schema_issues(F.definition().output.json_schema, out) == []
    cats = [i["category"] for i in out["matched_items"]]
    assert cats == ["roller_guide", "door_operator", "car_safety"]  # hold_items (car safeties) are listed, as ambiguous
    assert out["matched_items"][0]["catalog_ref"] == "WRG_ROLLER_GUIDE_RG100" and out["matched_items"][1]["catalog_ref"] is None  # prose ref dropped
    assert out["matched_items"][2]["match"] == "ambiguous" and out["matched_items"][2]["needs_engineering_review"] is True
    assert all(i["evidence"]["quote"] == NO_EVIDENCE for i in out["matched_items"])
    assert any("catalog_ref dropped" in f for f in out["flags"]) and "needs engineering review" in out["flags"]
    assert out["decision"] == "qualify" and out["confidence"] == 0.72 and out["reasons"][0]["text"] == "Roller guides are called out."


def test_conversion_replaces_a_missing_or_wrong_insight_and_scales_percent_confidence():
    out = legacy_to_output({"qualify": "needs_review", "confidence": 42, "ai_insight": "Pursue — wrong start", "matched_items": []})
    assert out["ai_insight"].startswith("Review") and out["confidence"] == 0.42 and out["project_type"] == "unknown"
    assert legacy_to_output({"decision": "Disqualified", "matched_items": []})["decision"] == "disqualify"


async def test_a_converted_clean_run_passes_the_validators_and_a_contradicting_one_does_not():
    v = F.Validate(price_book=F.PRICE_BOOK)
    clean = legacy_to_output(LEGACY, known_codes={"WRG_ROLLER_GUIDE_RG100"})
    assert await v.errors(clean) == []
    bad = legacy_to_output({**LEGACY, "qualify": "disqualify", "project_type": "modernization"}, known_codes={"WRG_ROLLER_GUIDE_RG100"})
    bad["ai_insight"] = "Skip — recorded."
    assert await v.errors(bad) == ["FTL-THRESHOLD"]


def test_replay_script_is_keyed_by_file_name_three_identical_turns_and_lists_unscripted_cases():
    def case(cid, files, runs):
        return EvalCase(case_id=cid, kind="qualifier", inputs={"files": files}, expected_raw=runs)
    cases = [case("a", ["/x/Fw_ RFQ one.eml"], [{"result": LEGACY, "started_at": "1"}, {"result": {**LEGACY, "qualify": "needs_review"}, "started_at": "2"}]),
             case("b", ["/x/none.eml"], []), case("c", ["/x/1.eml", "/x/2.pdf"], [{"result": LEGACY}])]
    script, skipped = replay_script(cases)
    assert list(script) == ["Fw_ RFQ one.eml"] and skipped == ["b", "c"]
    turns = script["Fw_ RFQ one.eml"]
    assert len(turns) == 3 and turns[0]["tool_calls"][0]["arguments"]["output"]["decision"] == "needs_review"  # the latest recorded run
    json.dumps(script)  # a plain JSON document for --fake-script
