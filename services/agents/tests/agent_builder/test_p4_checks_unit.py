"""P4-4 checks editor, no database: the builder compiles to CEL that the real engine runs, round trip, validation messages, shipped
plain-language readings stay in step with the shipped checks."""
import glob
import json
from pathlib import Path

import pytest
import yaml

from app.agent_builder.checks_api import shipped_explanations
from app.agent_builder.checks_model import (
    TEMPLATES,
    BuilderError,
    compile_builder,
    diff_checks,
    expression_hash,
    field_catalog,
    normalize_checks,
    plain_summary,
    prepare_save,
)
from app.agent_builder.validators.engine import EvalContext
from app.agent_builder.validators.integration import get_default_engine
from app.agent_builder.validators.runner import ValidatorSet
from app.agent_builder.validators.schema_info import OutputSchema
from app.agent_builder.validators.tester import test_validator as eval_check

pytest.importorskip("cel_expr_python")
BUILTIN = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin"
SCHEMA = OutputSchema({"type": "object", "properties": {
    "decision": {"type": "string"}, "freight": {"type": "number"}, "ship_to": {"type": "string"},
    "orders": {"type": "array", "items": {"type": "object", "properties": {
        "status": {"type": "string"}, "note": {"type": "string"},
        "lines": {"type": "array", "items": {"type": "object", "properties": {
            "code": {"type": "string"}, "category": {"type": "string"}, "qty": {"type": "number"}, "price": {"type": "number"}, "note": {"type": "string"}}}}}}}}})
OUT = {"decision": "ok", "freight": 375, "ship_to": "Toronto", "orders": [
    {"status": "generated", "note": "", "lines": [{"code": "A", "category": "operator", "qty": 2, "price": 10, "note": ""},
                                                   {"code": "B", "category": "clutch", "qty": 2, "price": 5, "note": "x"}]},
    {"status": "generated", "note": "n", "lines": [{"code": "A", "category": "operator", "qty": 3, "price": 10, "note": ""},
                                                   {"code": "B", "category": "clutch", "qty": 1, "price": 5, "note": ""}]}]}


def run(builder, output=OUT):
    checks, issues = normalize_checks([{"name": "t", "builder": builder}], SCHEMA)
    assert not issues, issues
    return eval_check(checks[0], output, get_default_engine(), schema=SCHEMA)


def measure_sum(cat):
    return {"kind": "sum", "array": "item.lines", "field": "qty", "where": [{"field": "each.category", "op": "eq", "value": cat}]}


def test_the_templates():
    assert [t["id"] for t in TEMPLATES] == ["equals_lookup", "count_equals", "value_in_list", "sum_equals", "required_when", "none_of_category", "at_most", "text_not_empty", "whole_documents_read", "named_pages_read", "terms_addressed"]


def test_sum_equals_per_row_fails_on_the_second_order_only():
    r = run({"v": 1, "template": "sum_equals", "scope": {"path": "orders[]"}, "params": {"left": measure_sum("operator"), "right": measure_sum("clutch")}})
    assert r.outcome == "failed"
    ok = {**OUT, "orders": OUT["orders"][:1]}
    assert run({"v": 1, "template": "sum_equals", "scope": {"path": "orders[]"}, "params": {"left": measure_sum("operator"), "right": measure_sum("clutch")}}, ok).outcome == "passed"


def test_count_equals_value_in_list_at_most_none_of_text_not_empty():
    assert run({"v": 1, "template": "count_equals", "params": {"left": {"kind": "count", "array": "output.orders"}, "right": {"kind": "number", "value": 2}}}).outcome == "passed"
    assert run({"v": 1, "template": "value_in_list", "params": {"field": "output.freight", "values": [0, 375, 450]}}).outcome == "passed"
    assert run({"v": 1, "template": "value_in_list", "params": {"field": "output.freight", "values": [0, 450]}}).outcome == "failed"
    assert run({"v": 1, "template": "value_in_list", "params": {"field": "output.freight", "values": [0, 450], "negate": True}}).outcome == "passed"
    assert run({"v": 1, "template": "at_most", "scope": {"path": "orders[]"}, "params": {"measure": {"kind": "count", "array": "item.lines"}, "max": 1}}).outcome == "failed"
    assert run({"v": 1, "template": "at_most", "scope": {"path": "orders[]"}, "params": {"measure": {"kind": "count", "array": "item.lines"}, "max": 2}}).outcome == "passed"
    assert run({"v": 1, "template": "none_of_category", "scope": {"path": "orders[]"}, "params": {"array": "item.lines", "field": "category", "values": ["clutch"]}}).outcome == "failed"
    assert run({"v": 1, "template": "none_of_category", "scope": {"path": "orders[]"}, "params": {"array": "item.lines", "field": "category", "values": ["panel"]}}).outcome == "passed"
    assert run({"v": 1, "template": "text_not_empty", "params": {"field": "output.ship_to"}}).outcome == "passed"
    assert run({"v": 1, "template": "text_not_empty", "params": {"field": "output.ship_to"}}, {**OUT, "ship_to": "  "}).outcome == "failed"


def test_the_run_checks_pass_without_a_run_and_say_what_is_missing_inside_one():
    from app.agent_builder.run_facts import RunFacts

    read_all = {"v": 1, "template": "whole_documents_read", "params": {}}
    named = {"v": 1, "template": "terms_addressed", "params": {"terms": ["clutch: clutch", "governor"], "matched_list": "output.orders", "ruled_out_list": "output.orders"}}
    assert run(read_all).outcome == "passed" and run(named).outcome == "passed"
    seen = RunFacts({"spec": {"pages": [{"page": 1, "text": "Replace the governor."}]}}, {"spec"}, {})
    ctx = EvalContext(run=seen)
    for builder, words in ((read_all, "spec (not read at all)"), (named, "governor: spec page 1")):
        comp = compile_builder(builder, SCHEMA)
        vset = ValidatorSet.compile([{"id": "C", "expect": comp["expect"]}], SCHEMA, get_default_engine())
        [result] = vset.run(OUT, ctx).results
        assert result.outcome == "failed" and words in result.message


def test_required_when_uses_row_conditions_and_output_conditions_become_the_check_when():
    b = {"v": 1, "template": "required_when", "scope": {"path": "orders[].lines[]"}, "when": [{"field": "item.category", "op": "eq", "value": "clutch"}], "params": {"field": "item.note"}}
    assert run(b).outcome == "failed"  # order 2's clutch has an empty note
    b2 = {"v": 1, "template": "text_not_empty", "when": [{"field": "output.decision", "op": "eq", "value": "other"}], "params": {"field": "output.ship_to"}}
    comp = compile_builder(b2, SCHEMA)
    assert comp["when"] == 'output.decision == "other"'
    assert run(b2, {**OUT, "ship_to": ""}).outcome == "skipped"


def test_any_row_quantifier():
    b = {"v": 1, "template": "value_in_list", "scope": {"path": "orders[]", "quantifier": "any"}, "params": {"field": "item.status", "values": ["generated"]}}
    assert run(b).outcome == "passed"
    assert run({**b, "params": {"field": "item.status", "values": ["nope"]}}).outcome == "failed"


def test_round_trip_keeps_builder_and_cel_and_recompiles():
    b = {"v": 1, "template": "value_in_list", "params": {"field": "output.freight", "values": [0, 375]}}
    c1, iss = normalize_checks([{"name": "Freight allowed", "builder": b}], SCHEMA)
    assert not iss and c1[0]["builder"] == b and c1[0]["expect"] == "output.freight in [0, 375]" and c1[0]["id"] == "FREIGHT-ALLOWED"
    stale = dict(c1[0], expect="false")  # the editor sends its old CEL back: the builder wins
    c2, _ = normalize_checks([stale], SCHEMA)
    assert c2[0]["expect"] == "output.freight in [0, 375]"
    assert plain_summary(c2[0], SCHEMA)["kind"] == "builder"
    adv, _ = normalize_checks([{"id": "X", "expect": "freight > 0"}], SCHEMA)
    assert "builder" not in adv[0] and plain_summary(adv[0], SCHEMA)["text"] is None


def test_problems_are_plain_and_path_qualified():
    _c, iss = normalize_checks([{"name": "a", "builder": {"v": 1, "template": "value_in_list", "params": {"field": "freight", "values": []}}}], SCHEMA)
    assert iss and iss[0]["path"].startswith("checks[0].builder.params.field")
    _c, iss = normalize_checks([{"name": "a", "builder": {"v": 1, "template": "required_when", "params": {"field": "output.ship_to"}}}], SCHEMA)
    assert iss[0]["path"] == "checks[0].builder.when"
    _c, iss = normalize_checks([{"id": "A", "expect": "x"}, {"id": "a", "expect": "y"}, {"id": "C", "severity": "fatal", "expect": "z"}], SCHEMA)
    assert {"checks[1].id", "checks[2].severity"} <= {i["path"] for i in iss}
    _c, iss = normalize_checks([{"id": "A", "expect": "x", "bogus": 1}], SCHEMA)
    assert iss[0]["path"] == "checks[0].bogus"
    with pytest.raises(BuilderError):
        compile_builder({"v": 1, "template": "text_not_empty", "params": {"field": "item.x"}}, SCHEMA)  # no scope: no current row


def test_prepare_save_reports_unknown_fields_and_syntax_like_import():
    d = {"output": {"json_schema": SCHEMA.json_schema}}
    _c, iss = prepare_save(d, [{"id": "A", "expect": "orders.all(o, o.stauts == 'x')"}])
    assert iss and iss[0]["path"] == "checks[0].expect" and "status" in iss[0]["message"]
    _c, iss = prepare_save(d, [{"id": "A", "expect": "orders.all(o, "}])
    assert iss and iss[0]["path"] == "checks[0].expect"
    ok, iss = prepare_save(d, [{"id": "A", "expect": "freight >= 0"}])
    assert not iss and ok[0]["expect"] == "freight >= 0"


def test_field_catalog_marks_lists():
    f = {x["path"]: x for x in field_catalog(SCHEMA)}
    assert f["orders[]"]["array"] and f["orders[].lines[]"]["in_array"] == "orders[]" and f["orders[].lines[].qty"]["in_array"] == "orders[].lines[]"
    assert f["orders[].lines[].qty"]["relative"] == "qty"


def test_diff_checks():
    d = diff_checks([{"id": "A", "expect": "1"}, {"id": "B", "expect": "1"}], [{"id": "A", "expect": "2"}, {"id": "C", "expect": "1"}])
    assert d["added"] == ["C"] and d["removed"] == ["B"] and d["changed_items"] == [{"id": "A", "fields": ["expect"]}]


def test_every_shipped_check_has_a_current_plain_reading():
    shipped = shipped_explanations()
    ids = set()
    files = glob.glob(str(BUILTIN / "ftl-quote" / "validators" / "*.yaml")) + [str(BUILTIN / "ftl-qualify.yaml")]
    for f in files:
        for v in yaml.safe_load(open(f))["validators"]:
            ids.add(v["id"])
            hit = shipped.get(v["id"])
            assert hit and hit["text"], v["id"]
            assert hit["hash"] == expression_hash(v), f"{v['id']}: the check changed, rewrite its reading in check_explanations*.json"
            assert plain_summary(v, None, shipped)["text"] == hit["text"]
    assert set(shipped) == ids
