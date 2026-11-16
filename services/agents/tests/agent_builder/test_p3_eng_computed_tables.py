"""P3-ENG: nested / array-item ``computed`` fields, CEL ``has_row``, tools ``lookup_many`` and ``search_table``.
No database, no LLM."""
import copy
import json

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.contracts import ValidationContext  # noqa: E402
from app.agent_builder.definition import DefinitionError, definition_from_dict, load_definition  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from app.agent_builder.validators.cel_engine import CelExpressionEngine  # noqa: E402
from app.agent_builder.validators.computed import check_computed, compute_fields  # noqa: E402
from app.agent_builder.validators.engine import EvalContext  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from app.agent_builder.validators.schema_info import OutputSchema  # noqa: E402
from app.agent_builder.validators.static_checks import check_expression  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, definition  # noqa: E402


@pytest.fixture(scope="module")
def engine():
    return CelExpressionEngine()


LINE = {
    "type": "object",
    "properties": {
        "code": {"type": "string"},
        "qty": {"type": "integer"},
        "unit_price": {"type": "number"},
        "line_no": {"type": "integer", "computed": "index + 1"},
        "line_total": {"type": "integer", "computed": "item.qty * money(item.unit_price)"},
    },
}
QUOTE = {
    "type": "object",
    "properties": {
        "variant": {"type": "integer"},
        "lines": {"type": "array", "items": LINE},
        "freight": {"type": "integer"},
        "subtotal": {"type": "integer", "computed": 'sum_by(item.lines, "line_total")'},
        "hst": {"type": "integer", "computed": "round2_div(item.subtotal * 13, 100)"},
        "total": {"type": "integer", "computed": "item.subtotal + item.freight + item.hst"},
    },
}
SCHEMA = OutputSchema(
    {
        "type": "object",
        "properties": {
            "quotes": {"type": "array", "items": QUOTE},
            "header": {"type": "object", "properties": {"lines_in_quote_1": {"type": "integer", "computed": "size(output.quotes[0].lines)"}}},
            "quote_1_total": {"type": "integer", "computed": "quotes[0].total"},
        },
    }
)


def out():
    return {
        "quotes": [
            {"variant": 1, "freight": 37500, "lines": [{"code": "A", "qty": 2, "unit_price": 10.5}, {"code": "B", "qty": 3, "unit_price": 0.285}]},
            {"variant": 2, "freight": 0, "lines": []},
            {"variant": 3, "freight": 0, "lines": [{"code": "C", "qty": 1, "unit_price": 10.5}]},
        ],
        "header": {},
        "quote_1_total": 1,  # the model's value is replaced
    }


# ------------------------------------------------------------------ computed
def test_computed_in_array_items_nested_arrays_and_top_level_in_schema_order(engine):
    o = out()
    r = compute_fields(SCHEMA, o, engine)
    assert r.ok, r.issues
    q1, q2, q3 = r.output["quotes"]
    # line_total: integer cents, half up: 3 * money(0.285) = 3 * 29 (28.5 -> 29) = 87
    assert [l["line_total"] for l in q1["lines"]] == [2100, 87] and [l["line_no"] for l in q1["lines"]] == [1, 2]
    assert q1["subtotal"] == 2187
    assert q1["hst"] == 284  # 2187 * 13 / 100 = 284.31 -> 284
    assert q1["total"] == 2187 + 37500 + 284
    assert q2["lines"] == [] and (q2["subtotal"], q2["hst"], q2["total"]) == (0, 0, 0)  # an empty variant is all zeros
    assert q3["subtotal"] == 1050 and q3["hst"] == 137  # 136.5 -> 137 half up
    assert r.output["quote_1_total"] == q1["total"]  # a top-level field after `quotes` sees the nested results
    assert r.output["header"]["lines_in_quote_1"] == 2
    assert "quotes[0].lines[1].line_total" in r.changed and "quote_1_total" in r.changed
    assert o["quotes"][0]["lines"][0].get("line_total") is None  # input not mutated
    assert compute_fields(SCHEMA, r.output, engine).changed == ()  # idempotent


def test_parent_and_index_variables(engine):
    schema = OutputSchema({
        "type": "object",
        "properties": {"rate": {"type": "integer"}, "quotes": {"type": "array", "items": {"type": "object", "properties": {
            "discount": {"type": "integer"},
            "lines": {"type": "array", "items": {"type": "object", "properties": {
                "qty": {"type": "integer"},
                "note": {"type": "string", "computed": "string(parent.discount) + '/' + string(output.rate) + '/' + string(index)"}}}}}}}},
    })
    r = compute_fields(schema, {"rate": 7, "quotes": [{"discount": 5, "lines": [{"qty": 1}, {"qty": 2}]}]}, engine)
    assert r.ok and [l["note"] for l in r.output["quotes"][0]["lines"]] == ["5/7/0", "5/7/1"]


def test_money_half_up_for_fractional_quantities(engine):
    schema = OutputSchema({"type": "object", "properties": {"rows": {"type": "array", "items": {"type": "object", "properties": {
        "qty": {"type": "number"}, "price": {"type": "number"},
        "cents": {"type": "integer", "computed": 'sum_by([item], "qty", "price")'}}}}}})
    r = compute_fields(schema, {"rows": [{"qty": 0.5, "price": 0.01}, {"qty": 1.5, "price": 0.01}, {"qty": 2.5, "price": 0.01}]}, engine)
    assert [x["cents"] for x in r.output["rows"]] == [1, 2, 3]  # 0.5 -> 1, 1.5 -> 2, 2.5 -> 3: half up, never banker's


def test_nested_errors_name_the_element(engine):
    o = out()
    del o["quotes"][2]["lines"][0]["unit_price"]
    r = compute_fields(SCHEMA, o, engine)
    assert not r.ok
    [i] = [i for i in r.issues if i["rule_id"] == "computed:quotes[].lines[].line_total"]
    assert i["path"] == "quotes[2].lines[0].line_total"
    assert r.output["quotes"][0]["total"] == 2187 + 37500 + 284  # the other variants are still computed


def test_missing_or_null_containers_have_nothing_to_compute(engine):
    r = compute_fields(SCHEMA, {"quotes": None, "header": None}, engine)
    assert {i["rule_id"] for i in r.issues} <= {"computed:quote_1_total", "computed:header.lines_in_quote_1"}  # these two need quotes
    r = compute_fields(SCHEMA, {"quotes": []}, engine)
    assert r.output["quotes"] == []


def test_static_checks_of_nested_computed(engine):
    assert check_computed(SCHEMA, engine) == []
    bad = copy.deepcopy(SCHEMA.json_schema)
    bad["properties"]["quotes"]["items"]["properties"]["total"]["computed"] = "item.subtotl + item.freight"
    [i] = check_computed(OutputSchema(bad), engine)
    assert "unknown field 'subtotl'" in str(i) and "did you mean 'subtotal'" in str(i)
    assert i.validator_id == "computed:quotes.items.properties.total"
    # the publish check points at the real schema path
    d = load_definition({"agent": "toy", "instructions": "x", "output": {"json_schema": bad}})
    [di] = check_definition_validators(d, engine=engine)
    assert di.path == "output.json_schema.properties.quotes.items.properties.total.computed"


def test_item_scope_is_only_for_nested_fields(engine):
    top = OutputSchema({"type": "object", "properties": {"a": {"type": "integer"}, "b": {"type": "integer", "computed": "item.a"}}})
    assert check_computed(top, engine)  # `item` is undeclared at the top level


def _ordered():
    return OutputSchema({"type": "object", "properties": {"rows": {"type": "array", "items": {"type": "object", "properties": {
        "total": {"type": "integer", "computed": "item.sub + 1"},  # written above the field it reads
        "sub": {"type": "integer", "computed": "1"}}}}}})


def test_reading_a_computed_sibling_written_below_is_fine(engine):
    """Order is by dependency, not by where the key is written."""
    assert check_computed(_ordered(), engine) == []
    r = compute_fields(_ordered(), {"rows": [{}, {}]}, engine)
    assert r.ok and r.output["rows"] == [{"sub": 1, "total": 2}] * 2


def test_two_sibling_arrays_and_object_schema_paths(engine):
    entries = SCHEMA.computed_entries()
    assert [e.label for e in entries] == [
        "quotes[].lines[].line_no", "quotes[].lines[].line_total", "quotes[].subtotal", "quotes[].hst", "quotes[].total",
        "header.lines_in_quote_1", "quote_1_total",
    ]
    assert SCHEMA.computed_fields()["quote_1_total"] == "quotes[0].total"  # top-level keys stay plain


async def test_finalize_runs_nested_computed_through_the_validator():
    d = definition_from_dict(definition(output=None) | {"output": {"json_schema": copy.deepcopy(SCHEMA.json_schema)}})
    res = await CelValidator(d).finalize(out(), ValidationContext(agent="toy"))
    assert not res.issues and res.output["quote_1_total"] == 2187 + 37500 + 284


# --------------------------------------------------------------------- has_row
BOOK = {"price_book": {"A-1": {"price": 1}, "5": {"price": 2}}}


def _eval(engine, expr, ctx):
    from app.agent_builder.validators.engine import ExpressionSchema

    c = engine.compile(expr, ExpressionSchema({"code": "dyn"}))
    return engine.evaluate(c, engine.activation({"code": None}, ctx))


def test_has_row_true_false_and_never_an_error_for_a_missing_row(engine):
    ctx = EvalContext(lookup_tables=BOOK)
    assert _eval(engine, "has_row('price_book', 'A-1')", ctx).value is True
    assert _eval(engine, "has_row('price_book', 'NOPE')", ctx).value is False
    assert _eval(engine, "has_row('price_book', 5)", ctx).value is True and _eval(engine, "has_row('price_book', 5.0)", ctx).value is True
    r = _eval(engine, "has_row('nope_table', 'x')", ctx)  # a wrong table name is a definition bug: still an error
    assert r.is_error and "unknown table" in r.error.message
    assert _eval(engine, "has_row('price_book', 'A-1')", EvalContext()).is_error  # no tables for this agent
    # guards lookup: no error for the unknown code
    assert _eval(engine, "has_row('price_book', 'X') ? lookup('price_book', 'X').price == 1 : true", ctx).value is True
    callable_ctx = EvalContext(lookup_tables=lambda t, k: {"ok": 1}[k])
    assert _eval(engine, "has_row('t', 'ok') && !has_row('t', 'no')", callable_ctx).value is True


def test_has_row_static_table_check(engine):
    schema = OutputSchema({"type": "object", "properties": {"code": {"type": "string"}}})
    assert check_expression("has_row('book', code)", engine, schema, known_tables={"book"}) == []
    [i] = check_expression("has_row('boook', code)", engine, schema, known_tables={"book"})
    assert i.code == "unknown_table"


async def test_has_row_with_prefetch_and_alias_codes_end_to_end():
    d = definition_from_dict(definition(
        output={"json_schema": {"type": "object", "properties": {"code": {"type": "string"}}}},
        validators=[{"id": "V-CODE", "when": "true", "expect": "has_row('ftl-price-book', output.code)", "severity": "error", "message": "unknown code"}],
    ))
    book = {"NEW-1": {"revision": 1, "row": {"code": "NEW-1"}}, "OLD-1": {"revision": 1, "row": {"code": "NEW-1", "_alias_of": "NEW-1"}}}

    async def lookup(table, key):
        return book.get(key)

    ctx = ValidationContext(agent="toy", lookup=lookup, tables=frozenset({"ftl-price-book"}))
    v = CelValidator(d)
    assert await v.validate({"code": "NEW-1"}, ctx) == []
    assert await v.validate({"code": "OLD-1"}, ctx) == []  # an alias resolves
    [i] = await v.validate({"code": "ZZZ"}, ctx)
    assert i.id == "V-CODE" and i.message.endswith("unknown code")


# ------------------------------------------------------------------- tools
TOOLS = ["submit_output", "lookup", "lookup_many", "search_table"]
ROWS = [
    {"code": "SGV2-DOOR-OP-1S42-L", "description": "SGV2 door operator single speed 42 inch left hand", "category": "operator", "price_cents": 150000},
    {"code": "SGV2-DOOR-OP-1S42-R", "description": "SGV2 door operator single speed 42 inch right hand", "category": "operator", "price_cents": 150000},
    {"code": "WRG-RG100", "description": "Roller guide set RG100", "category": "guide", "price_cents": 30000},
    {"code": "OL35-RC", "description": "Governor remote control OL35", "category": "governor", "price_cents": 210000},
    {"code": "FS-3D", "description": "VisionPlus 3D detector", "category": "detector", "price_cents": 80000},
    {"code": "FS-3D-OLD", "description": "VisionPlus 3D detector", "category": "detector", "price_cents": 80000, "_alias_of": "FS-3D"},
    {"code": "HW-KIT", "description": "Hardware kit for governor tension pulley", "category": "governor", "price_cents": 5000},
]


def tctx(rows=ROWS, **kw):
    repo = MemoryRepo()
    repo.add_table("agent-1", "book", ["code"], rows)
    d = definition_from_dict(definition(tools=TOOLS, resources=[{"name": "book", "kind": "table"}]))
    return ToolContext(repo=repo, agent_id="agent-1", definition=d, output_schema=d.output.json_schema, tables={"book": None}, **kw)


async def call(ctx, name, args):
    return await registry_for(TOOLS).execute(name, json.dumps(args), ctx)


async def test_lookup_many_exact_missing_duplicates_and_aliases():
    ctx = tctx()
    r = await call(ctx, "lookup_many", {"table": "book", "keys": ["wrg-rg100", "NOPE", "FS-3D-OLD", "wrg-rg100", " OL35-RC "]})
    assert r.ok
    c = r.content
    assert c["found_count"] == 4 and c["missing"] == ["NOPE"] and c["key_columns"] == ["code"] and c["revision"] == 1
    assert [x["found"] for x in c["results"]] == [True, False, True, True, True]
    assert c["results"][0]["row"]["price_cents"] == 30000 and c["results"][3]["row"]["code"] == "WRG-RG100"
    assert ctx.repo.lookup_calls == 4  # a repeated key is one query


async def test_lookup_many_limits_and_errors():
    ctx = tctx()
    assert not (await call(ctx, "lookup_many", {"table": "book", "keys": []})).ok
    r = await call(ctx, "lookup_many", {"table": "book", "keys": [str(i) for i in range(101)]})
    assert not r.ok
    r = await call(ctx, "lookup_many", {"table": "other", "keys": ["a"]})
    assert not r.ok and "unknown table" in r.content["error"]


async def test_search_table_ranks_exact_code_then_description_words():
    ctx = tctx()
    r = (await call(ctx, "search_table", {"table": "book", "query": "ol35-rc"})).content
    assert r["search"] == "keyword" and r["results"][0]["row"]["code"] == "OL35-RC"
    r = (await call(ctx, "search_table", {"table": "book", "query": "door operator 42 inch right hand"})).content
    assert r["results"][0]["row"]["code"] == "SGV2-DOOR-OP-1S42-R" and r["results"][0]["matched_words"] == r["results"][0]["query_words"] == 6
    r = (await call(ctx, "search_table", {"table": "book", "query": "governor"})).content
    assert {x["row"]["code"] for x in r["results"]} == {"OL35-RC", "HW-KIT"}  # category column counts too
    r = (await call(ctx, "search_table", {"table": "book", "query": "tensio pulle"})).content  # word prefixes (3+ letters)
    assert r["results"][0]["row"]["code"] == "HW-KIT"
    assert (await call(ctx, "search_table", {"table": "book", "query": "zzzz qqqq"})).content["results"] == []


async def test_search_table_filters_columns_alias_rows_and_top_k():
    ctx = tctx()
    r = (await call(ctx, "search_table", {"table": "book", "query": "3d detector"})).content
    assert [x["row"]["code"] for x in r["results"]] == ["FS-3D"] and r["total_matches"] == 1  # the alias row is not repeated
    assert all(not k.startswith("_") for k in r["results"][0]["row"])
    r = (await call(ctx, "search_table", {"table": "book", "query": "door operator", "filters": {"category": ["guide", "operator"]}, "top_k": 1})).content
    assert len(r["results"]) == 1 and r["total_matches"] == 2
    r = (await call(ctx, "search_table", {"table": "book", "query": "governor", "filters": {"category": "guide"}})).content
    assert r["results"] == []
    r = (await call(ctx, "search_table", {"table": "book", "query": "kit", "columns": ["code"]})).content
    assert [x["row"]["code"] for x in r["results"]] == ["HW-KIT"]
    bad = await call(ctx, "search_table", {"table": "book", "query": "x", "filters": {"nope": "1"}})
    assert not bad.ok and "no column 'nope'" in bad.content["error"]
    assert not (await call(ctx, "search_table", {"table": "book", "query": "---"})).ok


async def test_search_table_finds_every_code_and_description_of_a_larger_book():
    rows = []
    for i in range(300):
        rows.append({"code": f"P{i:04d}-X{i % 7}", "description": f"Widget type {i % 13} size {i} bracket mount {['steel', 'zinc', 'brass'][i % 3]}", "category": "w"})
    ctx = tctx(rows)
    code_ok = desc_top3 = 0
    for r in rows:
        top = (await call(ctx, "search_table", {"table": "book", "query": r["code"]})).content["results"]
        code_ok += bool(top) and top[0]["row"]["code"] == r["code"]
        top = (await call(ctx, "search_table", {"table": "book", "query": r["description"]})).content["results"][:3]
        desc_top3 += any(t["row"]["code"] == r["code"] for t in top)
    assert code_ok == 300 and desc_top3 >= 285


def test_definition_needs_a_table_resource_for_the_table_tools():
    base = definition(tools=TOOLS)
    with pytest.raises(Exception, match="lookup_many"):
        definition_from_dict(base)
    definition_from_dict(definition(tools=TOOLS, resources=[{"name": "book", "kind": "table"}]))
    for t in ("lookup_many", "search_table"):
        from app.agent_builder.definition.schema import BUILTIN_TOOLS
        from app.agent_builder.tools import IMPLEMENTED

        assert t in BUILTIN_TOOLS and t in IMPLEMENTED


# ------------------------------------------------- order by dependency (not key order)
def jsonb_roundtrip(x):
    """What Postgres JSONB does to an object: keys come back ordered by length, then bytes."""
    if isinstance(x, dict):
        return {k: jsonb_roundtrip(x[k]) for k in sorted(x, key=lambda k: (len(k.encode()), k.encode()))}
    if isinstance(x, list):
        return [jsonb_roundtrip(v) for v in x]
    return x


def reverse_keys(x):
    if isinstance(x, dict):
        return {k: reverse_keys(x[k]) for k in reversed(list(x))}
    if isinstance(x, list):
        return [reverse_keys(v) for v in x]
    return x


def test_shuffled_key_order_gives_the_same_values(engine):
    expect = compute_fields(SCHEMA, out(), engine).output
    for variant in (jsonb_roundtrip(SCHEMA.json_schema), reverse_keys(SCHEMA.json_schema)):
        shuffled = OutputSchema(variant)
        assert check_computed(shuffled, engine) == []
        r = compute_fields(shuffled, out(), engine)
        assert r.ok, r.issues
        assert r.output == expect and r.output["quote_1_total"] == 2187 + 37500 + 284


def test_dependency_chain_across_nested_and_item_fields_in_the_worst_written_order(engine):
    """summary (top level) <- header.grand (object) <- quotes[].total <- quotes[].lines[].amount, all written backwards."""
    schema = OutputSchema({"type": "object", "properties": {
        "summary": {"type": "integer", "computed": "header.grand * 2"},
        "header": {"type": "object", "properties": {"grand": {"type": "integer", "computed": 'sum_by(output.quotes, "total")'}}},
        "quotes": {"type": "array", "items": {"type": "object", "properties": {
            "fee": {"type": "integer"},
            "total": {"type": "integer", "computed": 'int(sum_by(item.lines, "amount")) + item.fee'},
            "lines": {"type": "array", "items": {"type": "object", "properties": {
                "amount": {"type": "integer", "computed": "item.qty * 10 + parent.fee"}, "qty": {"type": "integer"}}}}}}},
    }})
    deps = __import__("app.agent_builder.validators.computed", fromlist=["x"]).computed_dependencies(schema)
    assert deps[("summary",)] == {("header", "grand")}
    assert deps[("header", "grand")] == {("quotes", "[]", "total")}
    assert deps[("quotes", "[]", "total")] == {("quotes", "[]", "lines", "[]", "amount")}
    for sch in (schema, OutputSchema(jsonb_roundtrip(schema.json_schema)), OutputSchema(reverse_keys(schema.json_schema))):
        r = compute_fields(sch, {"header": {}, "quotes": [{"fee": 1, "lines": [{"qty": 1}, {"qty": 2}]}, {"fee": 3, "lines": [{"qty": 5}]}]}, engine)
        assert r.ok, r.issues
        assert [l["amount"] for l in r.output["quotes"][0]["lines"]] == [11, 21] and r.output["quotes"][1]["lines"][0]["amount"] == 53
        assert [q["total"] for q in r.output["quotes"]] == [32 + 1, 53 + 3]
        assert r.output["header"]["grand"] == 89 and r.output["summary"] == 178


def test_container_read_depends_only_on_the_named_fields(engine):
    """A line's share reads the quote subtotal, the subtotal sums another line field: no false loop."""
    schema = OutputSchema({"type": "object", "properties": {"quotes": {"type": "array", "items": {"type": "object", "properties": {
        "subtotal": {"type": "integer", "computed": 'sum_by(item.lines, "amount")'},
        "lines": {"type": "array", "items": {"type": "object", "properties": {
            "share": {"type": "integer", "computed": "item.amount * 100 / parent.subtotal"}, "amount": {"type": "integer"}}}}}}}}})
    assert check_computed(schema, engine) == []
    r = compute_fields(schema, {"quotes": [{"lines": [{"amount": 1}, {"amount": 3}]}]}, engine)
    assert r.ok and [l["share"] for l in r.output["quotes"][0]["lines"]] == [25, 75]


def _loop_schema():
    return OutputSchema({"type": "object", "properties": {"rows": {"type": "array", "items": {"type": "object", "properties": {
        "a": {"type": "integer", "computed": "item.b + 1"}, "b": {"type": "integer", "computed": "item.c + 1"},
        "c": {"type": "integer", "computed": "item.a + 1"}, "ok": {"type": "integer", "computed": "7"}}}}}})


def test_a_loop_is_a_publish_error_naming_the_fields(engine):
    [i] = check_computed(_loop_schema(), engine)
    assert i.issue.code == "cycle"
    assert "loop: rows[].a -> rows[].b -> rows[].c -> rows[].a" in str(i)
    assert i.validator_id == "computed:rows.items.properties.a"
    d = load_definition({"agent": "toy", "instructions": "x", "output": {"json_schema": _loop_schema().json_schema}})
    [di] = check_definition_validators(d, engine=engine)
    assert di.path == "output.json_schema.properties.rows.items.properties.a.computed" and "loop" in di.message
    top = OutputSchema({"type": "object", "properties": {"x": {"type": "integer", "computed": "y + 1"}, "y": {"type": "integer", "computed": "x + 1"}}})
    assert "x -> y -> x" in str(check_computed(top, engine)[0])
    selfref = OutputSchema({"type": "object", "properties": {"x": {"type": "integer", "computed": "x + 1"}}})
    assert check_computed(selfref, engine) == []  # reading itself is the model's value, not a dependency


def test_a_loop_at_run_time_reports_each_field_and_still_computes_the_rest(engine):
    r = compute_fields(_loop_schema(), {"rows": [{}]}, engine)
    assert {i["rule_id"] for i in r.issues} == {"computed:rows[].a", "computed:rows[].b", "computed:rows[].c"}
    assert all("loop" in i["message"] for i in r.issues) and r.output["rows"][0]["ok"] == 7


@pytest.mark.parametrize("name", ["ftl-qualify", "document-preparation", "ftl-quote"])
def test_shipped_definitions_load_check_and_order_the_same_after_a_jsonb_round_trip(name, engine):
    from app.agent_builder.builtin import builtin_definition_dict
    from app.agent_builder.validators.computed import computed_dependencies, order_computed
    from app.agent_builder.validators.integration import output_schema_of

    raw = builtin_definition_dict(name)
    before = definition_from_dict(raw)
    after = definition_from_dict(jsonb_roundtrip(raw))
    assert check_definition_validators(after, engine=engine) == check_definition_validators(before, engine=engine)
    s_before, s_after = output_schema_of(before), output_schema_of(after)
    assert computed_dependencies(s_before) == computed_dependencies(s_after)
    ordered, loops = order_computed(s_after)
    assert loops == []
    deps, seen = computed_dependencies(s_after), set()
    for e in ordered:  # every field comes after everything it reads
        assert deps[e.path] <= seen
        seen.add(e.path)
    assert {e.label for e in ordered} == {e.label for e in s_before.computed_entries()}
