"""Definition models + loader: valid, invalid, round trip, examples. No database needed."""
import copy
import json

import pytest

from app.agent_builder.definition import (
    AgentDefinition,
    DefinitionError,
    content_hash,
    dump_definition,
    json_schema,
    load_definition,
    load_example,
)
from app.agent_builder.definition.loader import EXAMPLES_DIR

MINIMAL = {"agent": "toy", "instructions": "Do the thing."}


def _ok(**over):
    d = copy.deepcopy(MINIMAL)
    d.update(over)
    return d


def _errors(data, fmt=None):
    with pytest.raises(DefinitionError) as exc:
        load_definition(data, fmt)
    return str(exc.value)


# ------------------------------------------------------------------ valid
def test_minimal_definition_gets_defaults():
    d = load_definition(MINIMAL)
    assert d.model.source == "tenant_default"
    assert d.model.params.max_tool_rounds == 6
    assert d.tools == ["submit_output"]
    assert d.on_failure.max_repairs == 2


@pytest.mark.parametrize("name", sorted(p.stem for p in EXAMPLES_DIR.glob("*.yaml")))
def test_examples_load(name):
    d = load_example(name)
    assert isinstance(d, AgentDefinition)
    assert d.agent


def test_both_examples_present():
    names = {p.stem for p in EXAMPLES_DIR.glob("*.yaml")}
    assert {"toy-summarizer", "qualify-skeleton"} <= names


def test_qualify_skeleton_covers_every_section():
    d = load_example("qualify-skeleton")
    assert d.skills and d.rules and d.rulebooks and d.resources and d.validators
    assert d.output.routing.map["qualify"] == "QUALIFY"
    assert "PLACEHOLDER" in d.instructions


def test_prefixed_tools_allowed():
    d = load_definition(_ok(tools=["submit_output", "agent:document-preparation", "http:erp"]))
    assert "agent:document-preparation" in d.tools


def test_pinned_revision_allowed():
    d = load_definition(_ok(tools=["submit_output", "search_rules"], rulebooks=[{"name": "rb", "revision": 3}]))
    assert d.rulebooks[0].revision == 3


# ---------------------------------------------------------------- invalid
def test_missing_required_fields_are_readable():
    msg = _errors({"agent": "toy"})
    assert "instructions" in msg and "Field required" in msg


def test_unknown_key_is_rejected_with_path():
    msg = _errors(_ok(model={"params": {"temprature": 0}}))
    assert "model.params.temprature" in msg


def test_bad_slug():
    assert "slug" in _errors(_ok(agent="My Agent!"))


def test_unknown_tool():
    msg = _errors(_ok(tools=["submit_output", "launch_rocket"]))
    assert "launch_rocket" in msg and "built-in tools" in msg


def test_submit_output_required():
    assert "submit_output" in _errors(_ok(tools=["calculate"]))


def test_enum_error_names_the_field():
    msg = _errors(_ok(skills=[{"name": "a", "body": "x", "mode": "sometimes"}]))
    assert "skills[0].mode" in msg


def test_duplicate_names_and_ids():
    msg = _errors(
        _ok(
            skills=[{"name": "a", "body": "x"}, {"name": "a", "body": "y"}],
            validators=[{"id": "V1", "expect": "true"}, {"id": "V1", "expect": "true"}],
        )
    )
    assert "duplicate skill name 'a'" in msg and "duplicate validator id 'V1'" in msg


def test_on_demand_skill_needs_load_skill():
    assert "load_skill" in _errors(_ok(skills=[{"name": "a", "body": "x", "mode": "on_demand"}]))


def test_rulebook_needs_rule_tool():
    assert "search_rules" in _errors(_ok(rulebooks=[{"name": "rb"}]))


def test_schema_ref_and_inline_schema_conflict():
    msg = _errors(_ok(output={"schema_ref": "x", "json_schema": {"type": "object", "properties": {}}}))
    assert "either schema_ref or json_schema" in msg


def test_routing_field_must_exist_in_inline_schema():
    msg = _errors(
        _ok(output={"json_schema": {"type": "object", "properties": {"a": {"type": "string"}}}, "routing": {"field": "decision"}})
    )
    assert "routing.field" in msg


def test_pinned_revision_must_be_positive():
    assert "revision" in _errors(_ok(tools=["submit_output", "search_rules"], rulebooks=[{"name": "rb", "revision": 0}]))


def test_top_level_must_be_mapping():
    assert "mapping" in _errors("- just\n- a list\n")


def test_yaml_syntax_error_has_position():
    msg = _errors("agent: [unclosed\ninstructions: x\n")
    assert "line" in msg


def test_duplicate_yaml_keys_rejected():
    msg = _errors("agent: a\nagent: b\ninstructions: x\n")
    assert "duplicate key 'agent'" in msg


def test_bad_json():
    assert "JSON" in _errors("{not json", "json")


# ------------------------------------------------------------ round trips
@pytest.mark.parametrize("name", ["toy-summarizer", "qualify-skeleton"])
def test_yaml_round_trip_is_lossless(name):
    d1 = load_example(name)
    text = dump_definition(d1, "yaml")
    d2 = load_definition(text, "yaml")
    assert d2 == d1
    assert dump_definition(d2, "yaml") == text  # stable text


@pytest.mark.parametrize("name", ["toy-summarizer", "qualify-skeleton"])
def test_json_round_trip_and_cross_format(name):
    d1 = load_example(name)
    as_json = dump_definition(d1, "json")
    assert load_definition(as_json, "json") == d1
    assert load_definition(dump_definition(load_definition(as_json), "yaml")) == d1
    assert json.loads(as_json) == d1.to_dict()


def test_multiline_and_awkward_strings_survive_yaml():
    awkward = "line one\n  indented  \n\ttab\n\nlast line without newline"
    d1 = load_definition(_ok(instructions=awkward, description="  leading and trailing  ", skills=[{"name": "s", "body": "a: b # not a comment\n- x"}]))
    d2 = load_definition(dump_definition(d1, "yaml"), "yaml")
    assert d2 == d1


def test_non_ascii_survives():
    d1 = load_definition(_ok(instructions="Prüfe die Anfrage — 検証 ✓"))
    assert load_definition(dump_definition(d1), "yaml") == d1


# ------------------------------------------------------------------- hash
def test_hash_ignores_version_but_not_content():
    base = load_definition(_ok()).to_dict()
    assert content_hash(base) == content_hash({**base, "version": 9})
    assert content_hash(base) != content_hash({**base, "instructions": "other"})


def test_hash_independent_of_key_order():
    a = {"agent": "x", "instructions": "y", "tools": ["submit_output"]}
    b = {"tools": ["submit_output"], "instructions": "y", "agent": "x"}
    assert content_hash(a) == content_hash(b)


def test_json_schema_export():
    s = json_schema()
    assert s["title"] == "AgentDefinition" and "instructions" in s["properties"]
