"""Validator engine: conformance of the five spike validators, strictness, errors,
JSON numbers, tenant isolation, sandbox limits. No database, no LLM."""
import random
import time

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.validators.cel_engine import CelExpressionEngine  # noqa: E402
from app.agent_builder.validators.engine import (  # noqa: E402
    EngineLimits,
    EvalContext,
    ExpressionCompileError,
    ExpressionSchema,
)
from app.agent_builder.validators.model import ValidatorDef  # noqa: E402
from app.agent_builder.validators.runner import ValidatorSet  # noqa: E402
from app.agent_builder.validators.schema_info import OutputSchema  # noqa: E402

OUTPUT_SCHEMA = OutputSchema(
    {
        "type": "object",
        "properties": {
            "project_type": {"type": "string"},
            "decision": {"type": "string"},
            "freight": {"type": "number"},
            "subtotal": {"type": "number"},
            "hst": {"type": "number"},
            "total": {"type": "number"},
            "lines": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "code": {"type": "string"},
                        "category": {"type": "string"},
                        "qty": {"type": "integer"},
                        "unit_price": {"type": "number"},
                    },
                },
            },
        },
    }
)

# The five validators of the S1 spike (identical expressions).
FIVE = [
    ValidatorDef("V-PRICE", 'output.lines.all(l, money(l.unit_price) == lookup("price_book", l.code))', message="price"),
    ValidatorDef(
        "V-CLUTCH",
        'output.lines.filter(l, l.category == "clutch").size() == '
        'output.lines.filter(l, l.category == "door_operator").size()',
    ),
    ValidatorDef("V-FREIGHT", "output.freight in [0, 375, 450]"),
    ValidatorDef(
        "V-MONEY",
        'money(output.subtotal) == sum_by(output.lines, "qty", "unit_price") && '
        "money(output.hst) == round2_div(money(output.subtotal) * 13, 100) && "
        "money(output.total) == money(output.subtotal) + money(output.freight) + money(output.hst)",
    ),
    ValidatorDef("V-NEWCONST", 'output.project_type != "new_construction" || output.decision == "disqualify"'),
]
PRICE_BOOK = {"C1": 1250_00, "C2": 99_99, "O1": 2399_50, "O2": 5}
CTX = EvalContext(tenant_id="t-a", lookup_tables={"price_book": PRICE_BOOK})


@pytest.fixture(scope="module")
def engine():
    return CelExpressionEngine()


@pytest.fixture(scope="module")
def vset(engine):
    return ValidatorSet.compile(FIVE, OUTPUT_SCHEMA, engine)


def good_output(**over):
    lines = [
        {"code": "C1", "category": "clutch", "qty": 2, "unit_price": 1250.00},
        {"code": "O1", "category": "door_operator", "qty": 2, "unit_price": 2399.50},
        {"code": "C2", "category": "other", "qty": 3, "unit_price": 99.99},
    ]
    out = {
        "project_type": "retrofit",
        "decision": "qualify",
        "freight": 375,
        "lines": lines,
        "subtotal": 7598.97,
        "hst": 987.87,
        "total": 7598.97 + 375 + 987.87,
    }
    out.update(over)
    return out


def outcomes(vset, out, ctx=CTX):
    return {r.validator_id: r.outcome for r in vset.run(out, ctx).results}


# ------------------------------------------------------------- five validators
def test_good_output_passes_all_five(vset):
    out = good_output(total=8961.84)
    assert 759897 * 13 == 9878661  # 987.8661 -> 987.87 half up
    assert outcomes(vset, out) == {v.id: "passed" for v in FIVE}


def test_each_fault_fails_only_its_validator(vset):
    base = good_output(total=8961.84)
    cases = {
        "V-PRICE": dict(base, lines=[dict(base["lines"][0], unit_price=1249.0)] + base["lines"][1:]),
        "V-CLUTCH": dict(base, lines=base["lines"][:1] + base["lines"][2:]),
        "V-FREIGHT": dict(base, freight=300),
        "V-MONEY": dict(base, hst=987.86),
        "V-NEWCONST": dict(base, project_type="new_construction"),
    }
    for vid, out in cases.items():
        res = outcomes(vset, out)
        assert res[vid] == "failed", (vid, res)
        assert [k for k, o in res.items() if o == "failed"][0] == vid


def test_new_construction_with_disqualify_passes(vset):
    assert outcomes(vset, good_output(project_type="new_construction", decision="disqualify", total=8961.84))["V-NEWCONST"] == "passed"


def test_agrees_with_plain_python_reference_on_random_outputs(vset):
    rnd = random.Random(7)
    for _ in range(300):
        out = _random_output(rnd)
        res = outcomes(vset, out)
        ref = _reference(out)
        assert {k: v == "passed" for k, v in res.items()} == ref


def _random_output(rnd):
    n = rnd.randint(3, 10)
    lines = []
    for _ in range(n):
        code = rnd.choice(list(PRICE_BOOK))
        cat = rnd.choice(["clutch", "door_operator", "other"])
        lines.append({"code": code, "category": cat, "qty": rnd.randint(1, 4), "unit_price": PRICE_BOOK[code] / 100})
    sub_c = sum(l["qty"] * round(l["unit_price"] * 100) for l in lines)
    hst_c = (2 * sub_c * 13 + 100) // 200
    freight = rnd.choice([0, 375, 450])
    out = {
        "project_type": rnd.choice(["retrofit", "new_construction"]),
        "decision": rnd.choice(["qualify", "disqualify"]),
        "freight": freight,
        "lines": lines,
        "subtotal": sub_c / 100,
        "hst": hst_c / 100,
        "total": (sub_c + freight * 100 + hst_c) / 100,
    }
    f = rnd.random()
    if f < 0.1:
        out["freight"] = 300
    elif f < 0.2:
        out["hst"] = out["hst"] + 0.01
    elif f < 0.3:
        lines[0]["unit_price"] += 1
    return out


def _reference(out):
    lines = out["lines"]
    sub_c = sum(l["qty"] * round(l["unit_price"] * 100) for l in lines)
    return {
        "V-PRICE": all(round(l["unit_price"] * 100) == PRICE_BOOK[l["code"]] for l in lines),
        "V-CLUTCH": sum(l["category"] == "clutch" for l in lines) == sum(l["category"] == "door_operator" for l in lines),
        "V-FREIGHT": out["freight"] in (0, 375, 450),
        "V-MONEY": round(out["subtotal"] * 100) == sub_c
        and round(out["hst"] * 100) == (2 * round(out["subtotal"] * 100) * 13 + 100) // 200
        and round(out["total"] * 100) == round(out["subtotal"] * 100) + out["freight"] * 100 + round(out["hst"] * 100),
        "V-NEWCONST": out["project_type"] != "new_construction" or out["decision"] == "disqualify",
    }


# ------------------------------------------------------------- strictness
def test_error_value_is_errored_never_passed(vset):
    out = good_output(total=8961.84)
    del out["freight"]
    r = {x.validator_id: x for x in vset.run(out, CTX).results}
    assert r["V-FREIGHT"].outcome == "errored"
    assert r["V-MONEY"].outcome == "errored"
    assert not vset.run(out, CTX).ok
    assert "freight" in r["V-FREIGHT"].message


def test_non_boolean_result_is_errored(engine):
    vs = ValidatorSet.compile([ValidatorDef("V-DYN", "output.decision")], OUTPUT_SCHEMA, engine)
    rep = vs.run({"decision": "qualify"})
    assert rep.results[0].outcome == "errored" and "true or false" in rep.results[0].message
    # truthy values never pass
    for val in ("true", 1, "x", [1]):
        assert vs.run({"decision": val}).results[0].outcome == "errored"
    assert vs.run({"decision": True}).results[0].outcome == "passed"


def test_when_guard(engine):
    schema = OutputSchema({"type": "object", "properties": {"project_type": {}, "decision": {}}})
    vs = ValidatorSet.compile(
        [
            ValidatorDef("A", "decision == 'disqualify'", when="project_type == 'new_construction'"),
            ValidatorDef("C", "true", when="decision"),  # guard not boolean: errored, not skipped
        ],
        schema,
        engine,
    )
    assert [r.outcome for r in vs.run({"project_type": "retrofit", "decision": "x"}).results] == ["skipped", "errored"]
    assert [r.outcome for r in vs.run({"project_type": "new_construction", "decision": "qualify"}).results][0] == "failed"
    assert vs.run({"project_type": "new_construction", "decision": "disqualify"}).results[0].outcome == "passed"


def test_severity_warn_does_not_block(engine):
    vs = ValidatorSet.compile(
        [ValidatorDef("W", "freight == 1", severity="warn", message="odd freight"), ValidatorDef("E", "freight == 1")],
        OutputSchema({"type": "object", "properties": {"freight": {}}}),
        engine,
    )
    rep = vs.run({"freight": 2})
    assert [r.blocking for r in rep.results] == [False, True]
    assert [w.validator_id for w in rep.warnings] == ["W"]
    assert rep.feedback() == [{"rule_id": "E", "path": "", "message": "the check failed: freight == 1"}]


def test_messages_do_not_leak_the_activation(engine):
    secret = "SECRET-CUSTOMER-NAME-12345"
    schema = OutputSchema({"type": "object", "properties": {"customer": {}, "amount": {}}})
    vs = ValidatorSet.compile(
        [ValidatorDef("V1", "customer + amount == 3"), ValidatorDef("V3", "amount / 0 == 1")],
        schema,
        engine,
    )
    rep = vs.run({"customer": secret, "amount": 7, "extra": {"k": secret}})
    for r in rep.results:
        assert secret not in r.message and secret not in str(r.to_dict())
    # huge ints are normalised so the library cannot echo them
    big = vs.run({"customer": secret, "amount": 2**70})
    assert all("1180591620717411303424" not in r.message for r in big.results)


def test_error_message_quality(engine):
    es = ExpressionSchema({"output": "map"})
    for expr, line, col, frag in [
        ("output.freight in [0, 375", 1, 26, "Syntax error"),
        ("output.freight in [0, 375]\n && money('x')", 2, 10, "money"),
        ("outptu.freight == 1", 1, 7, "undeclared reference to 'outptu"),
        ("foo(1)", 1, 4, "foo"),
    ]:
        with pytest.raises(ExpressionCompileError) as exc:
            engine.compile(expr, es)
        iss = exc.value.issues[0]
        assert frag in iss.message
        assert (iss.line, iss.column) == (line, col), (expr, iss)
    # runtime messages are short and plain
    c = engine.compile("output.frieght", es)
    r = engine.evaluate(c, {"output": {"freight": 1}})
    assert r.error.code == "missing_field" and r.error.message == "field 'frieght' is missing"
    c = engine.compile("output.a + output.b", es)
    r = engine.evaluate(c, {"output": {"a": "x", "b": 1}})
    assert r.error.code == "type" and "string" in r.error.message and "x" not in r.error.message.replace("string", "")


# --------------------------------------------------------- JSON numbers
@pytest.mark.parametrize("freight", [375, 375.0])
def test_int_and_float_numbers_match(vset, freight):
    assert outcomes(vset, good_output(freight=freight, total=8961.84))["V-FREIGHT"] == "passed"


@pytest.mark.parametrize("val", [19.99, 20, 20.0, 0.285, 1e-7, 123456789.125])
def test_money_accepts_int_and_double(engine, val):
    es = ExpressionSchema({"x": "dyn"})
    r = engine.evaluate(engine.compile("money(x)", es), {"x": val})
    assert r.type_name == "int" and not r.is_error


def test_money_rounds_half_up_exactly(engine):
    es = ExpressionSchema({"x": "dyn"})
    ev = lambda e, v: engine.evaluate(engine.compile(e, es), {"x": v}).value  # noqa: E731
    assert ev("money(x)", 0.285) == 29  # float 0.285*100 = 28.499999...; decimal text is 0.285
    assert ev("money(x)", 1.005) == 101
    assert ev("money(x)", 19.99) == 1999
    assert ev("money(x)", 20) == 2000
    assert ev("money(x)", -0.285) == -29
    assert ev("round2(x)", 2.675) == 2.68
    assert ev("round2(x)", 3) == 3.0
    assert engine.evaluate(engine.compile("round2_div(x, 100)", es), {"x": 1250}).value == 13  # 12.5 -> 13
    assert engine.evaluate(engine.compile("round2_div(x, 100)", es), {"x": 1249}).value == 12
    assert engine.evaluate(engine.compile("round2_div(x, 100)", es), {"x": -1250}).value == -13
    assert engine.evaluate(engine.compile("round2_div(x, 0)", es), {"x": 1}).error.message.startswith("round2_div")


def test_money_rejects_non_numbers_and_bad_values(engine):
    es = ExpressionSchema({"x": "dyn"})
    c = engine.compile("money(x)", es)
    for bad in ("12", None, True, float("nan"), float("inf"), [1]):
        assert engine.evaluate(c, {"x": bad}).is_error, bad
    assert engine.evaluate(c, {"x": 2**70}).is_error  # normalised to double 1.18e21 -> out of int64 cents


def test_sum_by_and_count(engine):
    es = ExpressionSchema({"output": "map"})
    data = {"output": {"l": [{"q": 2, "p": 1.005}, {"q": 1.5, "p": 2}]}}
    ev = lambda e: engine.evaluate(engine.compile(e, es), data)  # noqa: E731
    assert ev('sum_by(output.l, "q", "p")').value == 2 * 101 + 300  # 2*101 + 1.5*200
    assert ev('sum_by(output.l, "q")').value == 3.5
    assert ev("count(output.l)").value == 2
    assert ev('sum_by(output.l, "zz")').error.message == "sum_by: item 0 has no field 'zz'"


def test_has_rule(engine):
    es = ExpressionSchema({"output": "map"})
    data = {"output": {"warnings": [{"rule": "RT-014", "msg": "x"}], "decision": "qualify"}}

    def has(out, rid):
        c = engine.compile(f'has_rule(output, "{rid}")', es)
        return engine.evaluate(c, {"output": out}).value

    assert has(data["output"], "RT-014") is True
    assert has(data["output"], "RT-999") is False
    ctx = EvalContext(rule_ids={"RT-014"})
    r = engine.evaluate(engine.compile('has_rule(output, "RT-999")', es), data, ctx)
    assert r.is_error and "unknown rule id" in r.error.message


def test_has_rule_looks_only_at_named_fields(engine):
    es = ExpressionSchema({"output": "map"})

    def has(out, rid="RT-014"):
        return engine.evaluate(engine.compile(f'has_rule(output, "{rid}")', es), {"output": out}).value

    # counted: rule_ids and warnings[].rule, at the top and nested at any depth
    assert has({"rule_ids": ["RT-014", "X"]}) is True
    assert has({"rule_ids": [" RT-014 "]}) is True  # surrounding whitespace trimmed
    assert has({"lines": [{"n": 1, "rule_ids": ["RT-014"]}]}) is True
    assert has({"detail": {"warnings": [{"rule": "RT-014"}]}}) is True
    # NOT counted: the same string anywhere else
    assert has({"notes": "RT-014"}) is False
    assert has({"flags": [{"rule": "RT-014", "text": "x"}]}) is False  # a list that is not called `warnings`
    assert has({"warnings": ["RT-014"]}) is False  # warnings items must be objects with a `rule`
    assert has({"warnings": [{"code": "RT-014"}]}) is False
    assert has({"rule_ids": "RT-014"}) is False  # must be a list
    assert has({"rule_ids": [["RT-014"]]}) is False  # no extra nesting inside the list
    assert has({"description": "RT-014", "id": "RT-014", "rule": "RT-014"}) is False


# --------------------------------------------------------- tenant isolation
def test_lookup_is_tenant_scoped_per_evaluation(engine):
    es = ExpressionSchema({"code": "dyn"})
    c = engine.compile('lookup("price_book", code)', es)
    a = EvalContext(tenant_id="a", lookup_tables={"price_book": {"X": 100}})
    b = EvalContext(tenant_id="b", lookup_tables={"price_book": {"X": 999, "Y": 5}})
    act_a = engine.activation({"code": "X"}, a)
    act_b = engine.activation({"code": "X"}, b)
    # interleave: closures must not bleed between activations
    assert engine.evaluate(c, act_a).value == 100
    assert engine.evaluate(c, act_b).value == 999
    assert engine.evaluate(c, act_a).value == 100
    assert engine.evaluate(c, {"code": "Y"}, a).error.message.startswith("lookup: no row 'Y'")
    assert engine.evaluate(c, {"code": "Y"}, b).value == 5
    none = engine.evaluate(c, {"code": "X"}, None)
    assert none.is_error and "no tables" in none.error.message
    unknown = engine.evaluate(engine.compile('lookup("other", code)', es), {"code": "X"}, a)
    assert unknown.error.message == "lookup: unknown table 'other'"


def test_lookup_key_types_and_callable_source(engine):
    es = ExpressionSchema({"k": "dyn"})
    c = engine.compile('lookup("t", k)', es)
    ctx = EvalContext(lookup_tables={"t": {5: "five", "7": "seven"}})
    assert engine.evaluate(c, {"k": 5}, ctx).value == "five"
    assert engine.evaluate(c, {"k": 5.0}, ctx).value == "five"  # 5.0 and 5 are the same key
    assert engine.evaluate(c, {"k": 7}, ctx).value == "seven"  # str fallback
    seen = []
    ctx2 = EvalContext(lookup_tables=lambda t, k: seen.append((t, k)) or {"a": 1}[k])
    assert engine.evaluate(c, {"k": "a"}, ctx2).value == 1
    assert seen == [("t", "a")]
    assert engine.evaluate(c, {"k": "zz"}, ctx2).is_error


# --------------------------------------------------------- limits
def test_expression_length_cap(engine):
    es = ExpressionSchema({"x": "dyn"})
    with pytest.raises(ExpressionCompileError) as exc:
        engine.compile(" && ".join(["x == 1"] * 600), es)
    assert exc.value.issues[0].code == "limit" and "too long" in exc.value.issues[0].message


def test_20000_term_expression_refused_by_library_even_without_our_cap():
    eng = CelExpressionEngine(EngineLimits(max_expression_chars=10**7))
    t0 = time.perf_counter()
    with pytest.raises(ExpressionCompileError) as exc:
        eng.compile(" && ".join(["true"] * 20000), ExpressionSchema({"x": "dyn"}))
    assert "limit" in exc.value.issues[0].message.lower()
    assert time.perf_counter() - t0 < 2


def test_deep_nesting_refused():
    eng = CelExpressionEngine(EngineLimits(max_expression_chars=10**5))
    with pytest.raises(ExpressionCompileError) as exc:
        eng.compile("(" * 100 + "1" + ")" * 100 + " == 1", ExpressionSchema({"x": "dyn"}))
    assert "nest" in exc.value.issues[0].message.lower() or "limit" in exc.value.issues[0].message.lower()


def test_cubic_comprehension_is_stopped_quickly(engine):
    es = ExpressionSchema({"big": "list"})
    c = engine.compile("big.all(x, big.all(y, big.all(z, z >= 0)))", es)
    t0 = time.perf_counter()
    r = engine.evaluate(c, {"big": list(range(100))})
    assert time.perf_counter() - t0 < 1
    assert r.is_error and r.error.code == "budget" and not r.is_true


def test_wall_clock_guard_stops_slow_platform_functions():
    eng = CelExpressionEngine(EngineLimits(max_eval_seconds=0.05))
    ctx = EvalContext(lookup_tables=lambda t, k: time.sleep(0.03) or 1)
    es = ExpressionSchema({"xs": "list"})
    c = eng.compile('xs.all(k, lookup("t", k) == 1)', es)
    t0 = time.perf_counter()
    r = eng.evaluate(c, {"xs": list(range(200))}, ctx)
    assert time.perf_counter() - t0 < 0.5  # stopped after ~2 slow calls, not 200 x 30 ms
    assert r.is_error and r.error.code in ("timeout", "runtime") and not r.is_true


def test_deeply_nested_data_is_refused_not_crashing(engine):
    deep = cur = {}
    for _ in range(200):
        cur["a"] = {}
        cur = cur["a"]
    with pytest.raises(ValueError):
        engine.activation({"output": deep})


# --------------------------------------------------------- timing
@pytest.mark.slow
def test_1000_outputs_five_validators_within_time(vset):
    rnd = random.Random(11)
    outs = [_random_output(rnd) for _ in range(1000)]
    t0 = time.perf_counter()
    mismatches = 0
    for o in outs:
        res = {r.validator_id: r.outcome == "passed" for r in vset.run(o, CTX).results}
        mismatches += res != _reference(o)
    dt = time.perf_counter() - t0
    assert mismatches == 0
    assert dt < 10, f"1000 outputs took {dt:.2f}s"  # spike: 0.04s raw; generous for slow CI


def test_clip_cuts_display_strings_and_leaves_short_ones(engine):
    schema = OutputSchema({"type": "object", "properties": {"s": {"type": "string"}, "note": {"type": "string", "computed": "clip(s, 10)"}}})
    vs = ValidatorSet.compile([], schema, engine)
    from app.agent_builder.validators.computed import compute_fields

    ctx = EvalContext(tenant_id="t")
    assert compute_fields(vs.schema, {"s": "short", "note": ""}, engine, ctx).output["note"] == "short"
    assert compute_fields(vs.schema, {"s": "this is far too long", "note": ""}, engine, ctx).output["note"] == "this is..."


def test_same_text_ignores_case_and_spaces_but_never_matches_empty(engine):
    schema = OutputSchema({"type": "object", "properties": {"a": {"type": "string"}, "b": {"type": "string"},
                                                            "same": {"type": "boolean", "computed": "same_text(a, b)"}}})
    vs = ValidatorSet.compile([], schema, engine)
    from app.agent_builder.validators.computed import compute_fields

    ctx = EvalContext(tenant_id="t")
    for a, b, want in (("INV-1001", " inv-1001 ", True), ("INV  10 01", "inv 10 01", True), ("INV-1001", "INV-1002", False), ("", "", False), (" ", "", False)):
        assert compute_fields(vs.schema, {"a": a, "b": b, "same": False}, engine, ctx).output["same"] is want, (a, b)


@pytest.mark.parametrize(
    "text, dmy, mdy",
    [
        ("12/05/26", "2026-05-12", "2026-12-05"),       # both parts <= 12: the order decides
        ("20/05/26", "2026-05-20", "2026-05-20"),       # a part over 12 decides by itself
        ("05/20/2026", "2026-05-20", "2026-05-20"),
        ("05.12.2026", "2026-12-05", "2026-05-12"),
        ("2026-12-05", "2026-12-05", "2026-12-05"),
        ("05-Dec-26", "2026-12-05", "2026-12-05"),
        ("December 5, 2026", "2026-12-05", "2026-12-05"),
        ("5 Dec 2026", "2026-12-05", "2026-12-05"),
        ("Dec 052026", "2026-12-05", "2026-12-05"),   # OCR joined the day and the year
        ("Dec 2026", "", ""),                          # no day
        ("31/02/26", "", ""),                           # not a real date
        ("Net 30", "", ""),
        ("", "", ""),
    ],
)
def test_iso_date_reads_printed_dates(engine, text, dmy, mdy):
    schema = OutputSchema({"type": "object", "properties": {"t": {"type": "string"},
                                                            "d": {"type": "string", "computed": "iso_date(t, 'DMY')"},
                                                            "m": {"type": "string", "computed": "iso_date(t, 'MDY')"}}})
    vs = ValidatorSet.compile([], schema, engine)
    from app.agent_builder.validators.computed import compute_fields

    out = compute_fields(vs.schema, {"t": text, "d": "", "m": ""}, engine, EvalContext(tenant_id="t")).output
    assert (out["d"], out["m"]) == (dmy, mdy)


def test_date_order_and_add_days(engine):
    schema = OutputSchema({"type": "object", "properties": {
        "dates": {"type": "array", "items": {"type": "string"}},
        "order": {"type": "string", "computed": "date_order(dates, 'DMY')"},
        "due": {"type": "string", "computed": "add_days('2026-12-05', 31)"},
        "bad": {"type": "string", "computed": "add_days('12/05/26', 3)"}}})
    vs = ValidatorSet.compile([], schema, engine)
    from app.agent_builder.validators.computed import compute_fields

    def run(dates):
        return compute_fields(vs.schema, {"dates": dates, "order": "", "due": "", "bad": "x"}, engine, EvalContext(tenant_id="t")).output

    assert run(["05/20/26", "12/05/26"])["order"] == "MDY"
    assert run(["25/12/26"])["order"] == "DMY"
    assert run(["12/05/26", "", "2026-12-05"])["order"] == "DMY"  # nothing shows the order: the default
    out = run([])
    assert (out["due"], out["bad"]) == ("2027-01-05", "")


@pytest.mark.parametrize(
    "a, b, low, high",
    [
        ("VERTEX INDUSTRIAL SUPPLY LTD", "Vertex Logistics Services Ltd.", 0.0, 0.59),
        ("Vertex Industrial Supply", "Apex Industrial Supply", 0.0, 0.5),       # different first word: capped
        ("APEXINDUSTRIAL COMPONENTSLTD", "Apex Industrial Components Ltd.", 1.0, 1.0),
        ("Acme Corp", "The Acme Corporation", 1.0, 1.0),
        ("Smith & Sons", "Smith and Sons Inc", 1.0, 1.0),
        ("VERTEX INDUSTRIAL SUPPLY LTDE", "Vertex Industrial Supply Ltd", 0.85, 0.99),  # OCR noise
        ("", "Acme", 0.0, 0.0),
        ("Ltd", "Acme", 0.0, 0.0),
    ],
)
def test_name_similarity(engine, a, b, low, high):
    schema = OutputSchema({"type": "object", "properties": {"a": {"type": "string"}, "b": {"type": "string"},
                                                            "s": {"type": "number", "computed": "name_similarity(a, b)"}}})
    vs = ValidatorSet.compile([], schema, engine)
    from app.agent_builder.validators.computed import compute_fields

    s = compute_fields(vs.schema, {"a": a, "b": b, "s": 0.0}, engine, EvalContext(tenant_id="t")).output["s"]
    assert low <= s <= high, s
