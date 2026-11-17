"""P4-0 pure parts of the draft API (no database): candidate building and validation, name rules, diff, ETag, fixtures are valid JSON."""
import json
from pathlib import Path

import pytest
from fastapi import HTTPException

from app.agent_builder.draft_api import NAME_RE, build_candidate, diff_definitions
from app.agent_builder.store.draft_repo import etag_of
from tests.agent_builder.runner_support import definition

FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "draft"


def head(**over):
    d = definition(instructions="Hello.", tools=["submit_output", "load_skill"],
                   skills=[{"name": "a", "mode": "always", "description": "", "body": "A."}], rules=[], **over)
    return {**d, "version": 3}


def issues(section, value):
    with pytest.raises(HTTPException) as e:
        build_candidate(head(), section, value)
    assert e.value.status_code == 422
    return e.value.detail


@pytest.mark.parametrize("name,ok", [("tone", True), ("edge-cases", True), ("Rate table v2", True), ("a", True), ("x" * 64, True), ("x" * 65, False), ("", False),
                                      (" lead", False), ("trail ", False), ("two\nlines", False), ("`tick`", False), ("-dash", False), ("slash/name", False)])
def test_skill_and_rule_names(name, ok):
    assert bool(NAME_RE.match(name)) is ok


def test_build_candidate_replaces_only_the_section_and_drops_the_version():
    c = build_candidate(head(), "instructions", "New text.")
    assert c["instructions"] == "New text." and "version" not in c and c["skills"][0]["name"] == "a"
    c2 = build_candidate(head(), "skills", [{"name": "b", "mode": "example", "body": "B."}])
    assert c2["skills"][0]["mode"] == "example" and c2["skills"][0]["enabled"] is True and c2["instructions"] == "Hello."


def test_invalid_input_lists_every_problem_with_its_path():
    d = issues("skills", [{"name": "bad\nname", "mode": "x", "body": "ok"}, {"name": "dup", "body": "1"}, {"name": "DUP", "body": "2"}])
    assert d["error"] == "invalid"
    assert {i["path"] for i in d["issues"]} >= {"skills[0].name", "skills[0].mode", "skills[2].name"}
    assert issues("instructions", "  ")["issues"][0]["path"] == "instructions"
    assert issues("skills", {"a": 1})["issues"][0]["path"] == "skills"
    no_tool = {**head(), "tools": ["submit_output"]}
    with pytest.raises(HTTPException) as e:
        build_candidate(no_tool, "skills", [{"name": "x", "mode": "on_demand", "body": "b"}])
    assert "load_skill" in json.dumps(e.value.detail)


def test_diff_reports_added_removed_changed_reordered_and_other_sections():
    a = {"instructions": "one\ntwo", "skills": [{"name": "a", "body": "A"}, {"name": "b", "body": "B"}], "rules": [], "tools": ["submit_output"]}
    b = {"instructions": "one\nthree", "skills": [{"name": "b", "body": "B2"}, {"name": "c", "body": "C"}], "rules": [], "tools": ["submit_output", "calculate"]}
    d = diff_definitions(a, b)
    assert d["changed"] and d["instructions"]["changed"] and "-two" in d["instructions"]["diff"] and "+three" in d["instructions"]["diff"]
    assert d["skills"]["added"] == ["c"] and d["skills"]["removed"] == ["a"] and d["skills"]["changed_items"][0]["fields"] == ["body"]
    assert d["other_sections_changed"] == ["tools"] and d["rules"]["changed"] is False
    swapped = diff_definitions({"skills": [{"name": "a"}, {"name": "b"}]}, {"skills": [{"name": "b"}, {"name": "a"}]})
    assert swapped["skills"]["reordered"] is True and swapped["skills"]["added"] == [] and swapped["changed"] is True
    assert diff_definitions(a, dict(a))["changed"] is False


def test_etag_follows_number_and_hash():
    assert etag_of({"number": 4, "content_hash": "abcdef0123456789ffff"}) == "v4-abcdef0123456789"
    assert etag_of({"number": 4, "content_hash": "abcdef0123456789ffff"}) != etag_of({"number": 5, "content_hash": "abcdef0123456789ffff"})


def test_contract_fixtures_are_valid_json_and_consistent():
    files = sorted(FIX.glob("*.json"))
    assert len(files) >= 15
    for p in files:
        json.loads(p.read_text(encoding="utf-8"))
    view = json.loads((FIX / "draft.get.json").read_text())
    web = json.loads((FIX / "draft.get.web.json").read_text())
    assert {k: v for k, v in web.items() if k != "used_by"} == view and web["used_by"]["count"] == 2
    assert view["etag"].startswith(f"v{view['head']['number']}-")
