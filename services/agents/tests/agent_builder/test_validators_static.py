"""Validator definitions: loading from a definition, publish-time static checks,
computed fields, rule tester. No database, no LLM."""
import copy

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import DefinitionError, load_definition  # noqa: E402
from app.agent_builder.validators.cel_engine import CelExpressionEngine  # noqa: E402
from app.agent_builder.validators.computed import check_computed, compute_fields  # noqa: E402
from app.agent_builder.validators.engine import EvalContext  # noqa: E402
from app.agent_builder.validators.integration import (  # noqa: E402
    check_definition_validators,
    compile_definition_validators,
    ensure_definition_validators_valid,
)
from app.agent_builder.validators.model import ValidatorDef, validators_from_definition  # noqa: E402
from app.agent_builder.validators.runner import ValidatorCompileError, ValidatorSet  # noqa: E402
from app.agent_builder.validators.schema_info import OutputSchema  # noqa: E402
from app.agent_builder.validators.static_checks import check_expression  # noqa: E402
from app.agent_builder.validators.tester import test_validator as run_rule_tester  # noqa: E402

JSON_SCHEMA = {
    "type": "object",
    "properties": {
        "decision": {"type": "string"},
        "project_type": {"type": "string"},
        "freight": {"type": "number"},
        "matched_items": {"type": "array", "items": {"type": "object", "properties": {"code": {"type": "string"}, "qty": {"type": "integer"}}}},
        "lines": {
            "type": "array",
            "items": {"type": "object", "properties": {"qty": {"type": "integer"}, "unit_price": {"type": "number"}}},
        },
        "subtotal_cents": {"type": "integer", "computed": 'sum_by(output.lines, "qty", "unit_price")'},
        "line_count": {"type": "integer", "computed": "count(output.lines)"},
    },
}
SCHEMA = OutputSchema(JSON_SCHEMA)


@pytest.fixture(scope="module")
def engine():
    return CelExpressionEngine()


def definition(validators, schema=JSON_SCHEMA):
    return load_definition(
        {
            "agent": "toy",
            "instructions": "x",
            "output": {"json_schema": copy.deepcopy(schema)},
            "validators": validators,
        }
    )


# ---------------------------------------------------------------- static checks
def test_clean_expressions_have_no_issues(engine):
    for e in [
        "decision == 'disqualify'",
        "output.lines.all(l, l.qty > 0 && l.unit_price >= 0)",
        "size(matched_items) > 0",
        "matched_items.filter(m, m.code == 'A').size() == 1",
        "has_rule(output, 'R1')",
        "freight in [0, 375, 450]",
    ]:
        assert check_expression(e, engine, SCHEMA) == [], e


def test_syntax_error_has_position(engine):
    [iss] = check_expression("decision == 'a' &&", engine, SCHEMA)
    assert iss.code == "syntax" and iss.line == 1 and iss.column and "Syntax error" in iss.message


def test_unknown_variable_and_function_at_save_time(engine):
    [a] = check_expression("decison == 'a'", engine, SCHEMA)
    assert a.code == "unknown_name" and "unknown name 'decison'" in a.message and "did you mean 'decision'" in a.message and a.column == 1
    [b] = check_expression("frobnicate(1) == 1", engine, SCHEMA)
    assert "frobnicate" in b.message


def test_unknown_fields_against_schema_with_hint(engine):
    [a] = check_expression("output.frieght in [0, 375]", engine, SCHEMA)
    assert a.code == "unknown_field" and "did you mean 'freight'" in a.message and a.column == 8
    [b] = check_expression("output.lines.all(l, l.qyt > 0)", engine, SCHEMA)
    assert "unknown field 'qyt'" in b.message and "did you mean 'qty'" in b.message
    [c] = check_expression("matched_items.exists(m, m.cod == 'A')", engine, SCHEMA)
    assert "unknown field 'cod' on m" in c.message
    [d] = check_expression("output.lines.filter(l, l.qty > 1).all(x, x.unit_prise > 0)", engine, SCHEMA)
    assert "unit_prise" in d.message
    # field names inside strings are not fields
    assert check_expression("decision == 'output.nonsense'", engine, SCHEMA) == []


def test_unknown_fields_not_checked_without_a_schema(engine):
    assert check_expression("output.anything.at_all > 1", engine, OutputSchema(None)) == []
    # but bare names then do not exist
    [i] = check_expression("anything > 1", engine, OutputSchema(None))
    assert i.code == "unknown_name"


def test_unknown_rule_ids_and_tables(engine):
    issues = check_expression(
        "has_rule(output, 'QUAL-9') && lookup('price_boook', 'x') == 1",
        engine,
        SCHEMA,
        known_rule_ids={"QUAL-5"},
        known_tables={"price_book"},
    )
    assert sorted(i.code for i in issues) == ["unknown_rule", "unknown_table"]
    assert check_expression("has_rule(output, 'QUAL-5')", engine, SCHEMA, known_rule_ids={"QUAL-5"}) == []
    # not checked when no set is supplied
    assert check_expression("has_rule(output, 'whatever')", engine, SCHEMA) == []


def test_non_boolean_expression_rejected(engine):
    [i] = check_expression("freight + 1", engine, SCHEMA)
    assert i.code == "return_type" and "true/false" in i.message


def test_too_long_expression(engine):
    [i] = check_expression(" && ".join(["freight == 1"] * 400), engine, SCHEMA)
    assert i.code == "limit"


# ---------------------------------------------------------------- definition integration
def test_validators_load_from_definition_with_rule_id():
    d = definition(
        [
            {"id": "V-1", "expect": "decision == 'disqualify'", "when": "project_type == 'new_construction'",
             "message": "RULE QUAL-5", "applies_to": "decision", "rule_id": "QUAL-5"},
            {"id": "V-2", "severity": "warn", "expect": "size(matched_items) > 0"},
        ]
    )
    defs = validators_from_definition(d)
    assert [x.effective_rule_id for x in defs] == ["QUAL-5", "V-2"]
    assert defs[0].applies_to == "decision" and defs[1].severity == "warn"
    # additive field: a definition without rule_id hashes exactly as before
    assert "rule_id" not in definition([{"id": "V-2", "expect": "true"}]).to_dict()["validators"][0]


def test_publish_checks_report_paths(engine):
    d = definition(
        [
            {"id": "V-1", "expect": "decision == 'a'"},
            {"id": "V-2", "expect": "output.frieght == 1", "when": "decison == 'x'"},
            {"id": "V-3", "expect": "has_rule(output, 'NOPE')"},
        ]
    )
    issues = check_definition_validators(d, known_rule_ids={"R1"}, engine=engine)
    got = {i.path: i.message for i in issues}
    assert set(got) == {"validators[1].when", "validators[1].expect", "validators[2].expect"}
    assert "unknown field 'frieght'" in got["validators[1].expect"]
    with pytest.raises(DefinitionError) as exc:
        ensure_definition_validators_valid(d, known_rule_ids={"R1"}, engine=engine)
    assert "validators[2].expect" in str(exc.value)
    with pytest.raises(ValidatorCompileError):
        compile_definition_validators(d, known_rule_ids={"R1"}, engine=engine)


def test_unknown_rule_id_field_on_validator(engine):
    d = definition([{"id": "V-1", "expect": "true", "rule_id": "QUAL-404"}])
    [i] = check_definition_validators(d, known_rule_ids={"QUAL-5"}, engine=engine)
    assert i.path == "validators[0].rule_id" and "QUAL-404" in i.message


def test_valid_definition_compiles_and_runs(engine):
    d = definition([{"id": "V-NEW", "when": "project_type == 'new_construction'", "expect": "decision == 'disqualify'", "rule_id": "QUAL-5", "message": "RULE QUAL-5: new construction defaults to disqualify"}])
    assert check_definition_validators(d, engine=engine) == []
    vs = compile_definition_validators(d, engine=engine)
    rep = vs.run({"project_type": "new_construction", "decision": "qualify"})
    assert not rep.ok and rep.feedback() == [
        {"rule_id": "QUAL-5", "path": "", "message": "RULE QUAL-5: new construction defaults to disqualify"}
    ]
    assert vs.run({"project_type": "retrofit", "decision": "qualify"}).ok


def test_the_shipped_example_definitions_validate():
    from app.agent_builder.definition import load_example

    for name in ("qualify-skeleton", "toy-summarizer"):
        d = load_example(name)
        issues = check_definition_validators(d)
        assert issues == [] or all("unknown" in i.message or "undeclared" in i.message for i in issues), issues


# ---------------------------------------------------------------- computed fields
def test_computed_fields_over_the_output(engine):
    out = {"lines": [{"qty": 2, "unit_price": 10.5}, {"qty": 1, "unit_price": 0.285}], "subtotal_cents": 999}
    r = compute_fields(SCHEMA, out, engine)
    assert r.ok and r.output["subtotal_cents"] == 2129 and r.output["line_count"] == 2
    assert set(r.changed) == {"subtotal_cents", "line_count"}  # model's 999 was replaced
    assert out["subtotal_cents"] == 999  # input is not mutated
    assert compute_fields(SCHEMA, r.output, engine).changed == ()


def test_computed_errors_are_reported_not_raised(engine):
    r = compute_fields(SCHEMA, {"lines": [{"qty": 1}]}, engine)  # missing unit_price
    assert not r.ok
    assert r.issues[0]["path"] == "subtotal_cents" and "no field 'unit_price'" in r.issues[0]["message"]
    assert "subtotal_cents" not in r.output
    bad = OutputSchema({"type": "object", "properties": {"n": {"type": "integer", "computed": "1.5 + 1.0"}}})
    assert "whole number" in compute_fields(bad, {}, engine).issues[0]["message"]


def test_computed_static_checks(engine):
    bad = OutputSchema({"type": "object", "properties": {"a": {}, "n": {"type": "number", "computed": "output.aa + 1"}}})
    [i] = check_computed(bad, engine)
    assert i.validator_id == "computed:n" and "unknown field 'aa'" in str(i)
    d = definition([], bad.json_schema)
    [di] = check_definition_validators(d, engine=engine)
    assert di.path == "output.json_schema.properties.n.computed"
    assert check_computed(SCHEMA, engine) == []


# ---------------------------------------------------------------- rule tester
def test_rule_tester_explains(engine):
    v = ValidatorDef("V-1", "decision == 'disqualify'", when="project_type == 'new_construction'", message="QUAL-5")
    t = lambda out, **kw: run_rule_tester(v, out, engine, schema=SCHEMA, **kw)  # noqa: E731
    r = t({"project_type": "new_construction", "decision": "qualify"})
    assert (r.outcome, r.passed, r.when_value, r.expect_value) == ("failed", False, True, False)
    assert "Failed: QUAL-5" in r.explanation
    r = t({"project_type": "new_construction", "decision": "disqualify"})
    assert r.passed and r.outcome == "passed" and "Passed" in r.explanation
    r = t({"project_type": "retrofit", "decision": "qualify"})
    assert r.outcome == "skipped" and r.passed and "does not apply" in r.explanation
    r = t({"project_type": "new_construction"})  # decision is null
    assert r.outcome == "failed"
    r = run_rule_tester("money(freight) > 0", {"freight": "x"}, engine, schema=SCHEMA)
    assert r.outcome == "errored" and not r.passed and "not passed" in r.explanation


def test_rule_tester_accepts_expression_string_dict_and_flags_invalid_rules(engine):
    assert run_rule_tester("freight == 375", {"freight": 375.0}, engine, schema=SCHEMA).passed
    assert run_rule_tester({"id": "d", "expect": "freight == 1"}, {"freight": 2}, engine, schema=SCHEMA).outcome == "failed"
    bad = run_rule_tester("frieght == 1", {"freight": 1}, engine, schema=SCHEMA)
    assert bad.outcome == "errored" and "unknown name 'frieght'" in bad.explanation and "did you mean 'freight'" in bad.explanation and "not valid" in bad.explanation
    ctx = EvalContext(lookup_tables={"t": {"A": 5}})
    assert run_rule_tester("lookup('t', 'A') == 5", {}, engine, context=ctx).passed
