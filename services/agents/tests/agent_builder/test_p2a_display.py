"""Phase 2 (P2-A): the `display` block and `x-display` hints of the definition, and the run envelope that uses them."""
import copy
import json
from pathlib import Path

import pytest
import yaml

from app.agent_builder.definition import DefinitionError, definition_from_dict, definition_warnings, load_definition_file
from app.agent_builder.display import full_display_block, get_path, resolve_display
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit

ROOT = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder"
FIX = ROOT / "fixtures"
BUILTIN = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin"
SLUGS = ["ftl-qualify", "document-preparation"]


def load(p):
    return json.loads(p.read_text(encoding="utf-8"))


def issues(exc: DefinitionError) -> str:
    return "\n".join(str(i) for i in exc.issues)


def with_display(display=None, hints=None):
    d = definition()
    if display is not None:
        d["display"] = display
    if hints is not None:
        d["output"]["json_schema"]["properties"]["summary"]["x-display"] = hints
    return d


# ------------------------------------------------------------------ definition: display block
def test_a_definition_without_display_is_unchanged_and_hashes_the_same():
    d = definition_from_dict(definition())
    assert d.display is None and "display" not in d.to_dict()
    assert "allow_node_loosen" not in d.to_dict()["on_failure"]  # unset optional flags stay out of the stored form (hash stability)


def test_display_block_validates_and_round_trips():
    d = definition_from_dict(with_display({"tab_title": "Toy", "summary_field": "summary", "insight_field": "summary",
                                           "status_map": {"DONE": {"label": "Done", "tone": "success"}}}))
    assert d.display.status_map["DONE"].tone == "success"
    assert definition_from_dict(d.to_dict()).to_dict() == d.to_dict()


@pytest.mark.parametrize("display,fragment", [
    ({"tab_title": "x" * 41}, "tab_title"),
    ({"summary_field": "nope"}, "display.summary_field 'nope' is not a property path"),
    ({"score_field": "summary.deeper"}, "display.score_field"),
    ({"status_map": {"DONE": {"label": "Done", "tone": "loud"}}}, "tone"),
    ({"status_map": {"DONE": {"label": "Done"}}}, "tone"),
    ({"unknown_field": "x"}, "unknown_field"),
])
def test_display_block_errors_are_path_qualified(display, fragment):
    with pytest.raises(DefinitionError) as e:
        definition_from_dict(with_display(display))
    assert fragment in issues(e.value)


def test_display_paths_resolve_through_nested_properties():
    d = definition()
    d["output"]["json_schema"]["properties"]["details"] = {"type": "object", "properties": {"project_name": {"type": "string"}}}
    d["display"] = {"project_field": "details.project_name"}
    assert definition_from_dict(d).display.project_field == "details.project_name"
    d["display"] = {"project_field": "details.missing"}
    with pytest.raises(DefinitionError):
        definition_from_dict(d)


# ------------------------------------------------------------------ definition: x-display hints
def test_valid_hints_are_accepted_and_never_change_validation():
    hints = {"section": "A", "order": 2, "label": "Summary", "layout": "text", "format": "text", "headline": True, "tone": "info", "warning": False,
             "editable": True, "hidden": False}
    d = definition_from_dict(with_display(hints=hints))
    assert d.output.json_schema["properties"]["summary"]["x-display"] == hints
    assert definition_warnings(d) == []


@pytest.mark.parametrize("hints,fragment", [
    ({"layout": "carousel"}, "layout"),
    ({"format": "pounds"}, "format"),
    ({"currency": "usd"}, "currency"),
    ({"order": "first"}, "order"),
    ({"tone": "purple"}, "tone"),
    ({"columns": [{"label": "no path"}]}, "path"),
    ({"columns": [{"path": "a", "width": 101}]}, "width"),
    ({"section": "s" * 61}, "section"),
    ("not an object", "must be an object"),
])
def test_invalid_hint_values_are_errors(hints, fragment):
    with pytest.raises(DefinitionError) as e:
        definition_from_dict(with_display(hints=hints))
    assert "output.json_schema.summary" in issues(e.value) and fragment in issues(e.value)


def test_unknown_hint_keys_are_warnings_not_errors():
    d = definition_from_dict(with_display(hints={"layout": "text", "sparkle": True}))
    assert definition_warnings(d) == ["output.json_schema.summary: unknown x-display hint 'sparkle' (ignored)"]


def test_hints_are_found_in_nested_properties_and_array_items():
    d = definition()
    d["output"]["json_schema"]["properties"]["rows"] = {"type": "array", "items": {"type": "object", "properties": {
        "a": {"type": "string", "x-display": {"format": "pounds"}}}}}
    with pytest.raises(DefinitionError) as e:
        definition_from_dict(d)
    assert "rows[].a" in issues(e.value)


def test_hints_do_not_change_what_the_output_schema_accepts():
    plain = definition_from_dict(definition())
    hinted = definition_from_dict(with_display(hints={"layout": "text", "hidden": True}))
    from jsonschema import Draft202012Validator

    for dfn in (plain, hinted):
        v = Draft202012Validator(dfn.output.json_schema)
        assert not list(v.iter_errors(GOOD)) and list(v.iter_errors({"summary": 1}))


# ------------------------------------------------------------------ built-in definitions and fixtures
@pytest.mark.parametrize("slug", SLUGS)
def test_built_in_display_blocks_equal_the_contract_fixtures(slug):
    d = load_definition_file(BUILTIN / f"{slug}.yaml")
    assert full_display_block(d.display.model_dump(mode="json", exclude_none=True)) == load(FIX / "display" / f"{slug}.display.json")
    assert definition_warnings(d) == []


@pytest.mark.parametrize("slug", SLUGS)
def test_built_in_schemas_carry_exactly_the_fixture_hints(slug):
    built = yaml.safe_load((BUILTIN / f"{slug}.yaml").read_text(encoding="utf-8"))["output"]["json_schema"]
    assert built == load(FIX / "schemas" / f"{slug}.output.schema.json")


def test_ftl_qualify_envelope_fields_point_at_ai_insight_and_reasoning():
    d = load_definition_file(BUILTIN / "ftl-qualify.yaml")
    assert d.display.insight_field == "ai_insight" and d.display.summary_field == "reasoning"


# ------------------------------------------------------------------ envelope mapping against the fixtures
ENVELOPES = sorted((FIX / "envelopes").glob("*.json"))


@pytest.mark.parametrize("path", ENVELOPES, ids=lambda p: p.stem)
def test_resolve_display_reproduces_every_envelope_fixture(path):
    env = load(path)
    spec = load(FIX / "display" / f"{env['agent']}.display.json")
    got = resolve_display(spec, env["output"], env["outcome"])
    assert got == env["display"], path.name
    # top-level summary / insight come from the display fields too
    if env["output"] is not None:
        assert env["summary"] == got["summary"] and env["insight"] == got["insight"]


def test_insight_is_clipped_to_120_and_numbers_are_not_guessed():
    spec = {"insight_field": "i", "score_field": "s", "headline_amount_field": "a", "reference_field": "r"}
    out = {"i": "x" * 300, "s": "0.9", "a": True, "r": 42}
    got = resolve_display(spec, out, None)
    assert len(got["insight"]) == 120 and got["score"] is None and got["headline_amount"] is None and got["reference_no"] == "42"


def test_missing_display_block_gives_only_nulls():
    got = resolve_display(None, {"summary": "x"}, "DONE")
    assert set(got) == {"tab_title", "insight", "summary", "headline_amount", "currency", "score", "reference_no", "project", "party", "chip"}
    assert all(v is None for v in got.values())


def test_get_path_handles_nesting_and_absence():
    assert get_path({"a": {"b": 1}}, "a.b") == 1 and get_path({"a": 1}, "a.b") is None and get_path(None, "a") is None and get_path({"a": 1}, None) is None


# ------------------------------------------------------------------ a real run through the runner
DISPLAY = {"tab_title": "Toy", "summary_field": "note", "insight_field": "note", "score_field": "conf", "project_field": "who.name",
           "status_map": {"DONE": {"label": "Done", "tone": "success"}, "NEEDS_REVIEW": {"label": "Check", "tone": "warning"}}}


def display_definition():
    d = definition()
    props = d["output"]["json_schema"]["properties"]
    props.update({"note": {"type": "string"}, "conf": {"type": "number"}, "who": {"type": "object", "properties": {"name": {"type": "string"}}}})
    d["output"]["json_schema"]["required"] = ["summary", "decision"]
    d["display"] = DISPLAY
    return d


async def test_envelope_uses_the_display_fields_not_the_phase_1_keys():
    repo = MemoryRepo()
    vid = repo.add_agent_version(display_definition())
    out = {**GOOD, "note": "N" * 200, "conf": 0.75, "who": {"name": "Example Co"}}
    runner, _ = make_runner(repo, [submit(out)])
    env = await runner.run_version(vid, {"documents": {}})
    assert env["status"] == "succeeded" and env["outcome"] == "DONE"
    assert env["summary"] == "N" * 200 and env["insight"] == "N" * 120  # summary is whole, insight clipped
    assert env["display"] == {"tab_title": "Toy", "insight": "N" * 120, "summary": "N" * 200, "headline_amount": None, "currency": None, "score": 0.75,
                              "reference_no": None, "project": "Example Co", "party": None, "chip": {"label": "Done", "tone": "success"}}
    rebuilt = await runner.build_envelope(env["run_id"])
    assert rebuilt == env  # the envelope is always rebuilt from the stored run (idempotent repeats return the same thing)


async def test_phase_1_definitions_keep_their_summary_and_insight_keys():
    repo = MemoryRepo()
    d = definition()
    d["output"]["json_schema"]["properties"]["insight"] = {"type": "string"}
    vid = repo.add_agent_version(d)
    runner, _ = make_runner(repo, [submit({**GOOD, "insight": "short"})])
    env = await runner.run_version(vid, {"documents": {}})
    assert env["summary"] == "All fine." and env["insight"] == "short"
    assert env["display"]["summary"] == "All fine." and env["display"]["chip"] is None and env["display"]["tab_title"] is None


async def test_failed_and_running_runs_have_an_empty_display_with_the_tab_title():
    repo = MemoryRepo()
    vid = repo.add_agent_version(display_definition())
    runner, _ = make_runner(repo, [])  # no script: the model call fails
    env = await runner.run_version(vid, {"documents": {}})
    assert env["status"] == "failed"
    assert env["display"]["tab_title"] == "Toy" and env["display"]["insight"] is None and env["display"]["chip"] is None
