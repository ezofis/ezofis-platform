"""Tool contract tests (no database: in-memory repository)."""
import json

import pytest

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.run_facts import unread
from app.agent_builder.tools import ToolContext, registry_for
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit
from app.agent_builder.runner import tool_turn

ALL = ["submit_output", "calculate", "lookup", "search_rules", "get_rule", "load_skill", "load_rule", "read_document", "search_memory"]


def make_ctx(repo=None, **over):
    repo = repo or MemoryRepo()
    d = definition_from_dict(definition(tools=ALL, **over.pop("defn", {})))
    over.setdefault("output_schema", d.output.json_schema)
    ctx = ToolContext(repo=repo, agent_id="agent-1", definition=d, **over)
    return ctx


async def call(ctx, name, args):
    res = await registry_for(ALL).execute(name, json.dumps(args), ctx)
    return res


# ------------------------------------------------------------------ calculate
@pytest.mark.parametrize("expr,inputs,rounding,expected", [
    ("0.1 + 0.2", {}, None, "0.3"),  # exact, no float error
    ("qty * price", {"qty": 3, "price": "19.99"}, {"places": 2}, "59.97"),
    ("2.675", {}, {"places": 2, "mode": "half_up"}, "2.68"),  # float rounding would give 2.67
    ("2.675", {}, {"places": 2, "mode": "half_even"}, "2.68"),
    ("2.665", {}, {"places": 2, "mode": "half_even"}, "2.66"),
    ("2.5", {}, {"places": 0, "mode": "half_even"}, "2"),
    ("2.5", {}, {"places": 0, "mode": "half_up"}, "3"),
    ("-2.5", {}, {"places": 0, "mode": "half_up"}, "-3"),
    ("2.99", {}, {"places": 0, "mode": "down"}, "2"),
    ("2.01", {}, {"places": 0, "mode": "up"}, "3"),
    ("-2.01", {}, {"places": 0, "mode": "floor"}, "-3"),
    ("-2.99", {}, {"places": 0, "mode": "ceiling"}, "-2"),
    ("1 / 3", {}, {"places": 4}, "0.3333"),
    ("sum(lines) * (1 + tax)", {"lines": ["10.10", "20.20", "30.30"], "tax": "0.0825"}, {"places": 2}, "65.60"),
    ("max(a, b) - min(a, b)", {"a": 5, "b": "2.5"}, None, "2.5"),
    ("-(abs(x))", {"x": -4}, None, "-4"),
    ("7 // 2 + 7 % 2 + 2 ** 3", {}, None, "12"),
    ("1e3 + 1", {}, None, "1001"),
    ("1234567890123456789.123456789 + 1", {}, None, "1234567890123456790.123456789"),  # beyond float precision
    ("x1 * 2", {"x1": 1}, None, "2"),  # a name that ends in digits is not a literal
])
async def test_calculate_golden(expr, inputs, rounding, expected):
    args = {"expression": expr, "inputs": inputs}
    if rounding:
        args["rounding"] = rounding
    res = await call(make_ctx(), "calculate", args)
    assert res.ok, res.content
    assert res.content["result"] == expected


async def test_calculate_reports_exact_and_rounded():
    res = await call(make_ctx(), "calculate", {"expression": "1 / 3", "rounding": {"places": 2}})
    assert res.content["result"] == "0.33" and res.content["exact"].startswith("0.3333333333") and res.content["rounding"] == {"places": 2, "mode": "half_up"}


@pytest.mark.parametrize("expr,inputs,msg", [
    ("1 / 0", {}, "division"),
    ("__import__('os')", {}, "not allowed"),
    ("x.real", {"x": 1}, "not allowed"),
    ("open('f')", {}, "not allowed"),
    ("'a' + 'b'", {}, "not allowed"),
    ("y + 1", {}, "unknown name"),
    ("2 ** 1000", {}, "exponent"),
    ("2 ** 0.5", {}, "exponent"),
    ("1 +", {}, "cannot parse"),
    ("a + 1", {"a": "abc"}, "not a number"),
    ("a + 1", {"a": True}, "number"),
    ("a + 1", {"a": "NaN"}, "finite"),
    ("sum()", {}, "at least one"),
    ("x + 1", {"x": [1]}, "lists"),
    ("1" + "+1" * 300, {}, "longer"),
])
async def test_calculate_rejects(expr, inputs, msg):
    res = await call(make_ctx(), "calculate", {"expression": expr, "inputs": inputs})
    assert not res.ok and msg in res.content["error"]


async def test_calculate_unknown_rounding_mode_rejected():
    res = await call(make_ctx(), "calculate", {"expression": "1", "rounding": {"places": 2, "mode": "banana"}})
    assert not res.ok


# ----------------------------------------------------------------- lookup
async def test_lookup_exact_and_revision_selection():
    repo = MemoryRepo()
    repo.add_table("agent-1", "price-book", ["sku"], [{"sku": "DR-1", "price": "10.00"}], revision=1, status="superseded")
    repo.add_table("agent-1", "price-book", ["sku"], [{"sku": "DR-1", "price": "12.50"}], revision=2)
    active = make_ctx(repo, tables={"price-book": None})
    res = await call(active, "lookup", {"table": "price-book", "key": "dr-1"})  # case-insensitive key
    assert res.content == {"found": True, "table": "price-book", "revision": 2, "key_columns": ["sku"], "row": {"sku": "DR-1", "price": "12.50"}}
    pinned = make_ctx(repo, tables={"price-book": 1})
    res = await call(pinned, "lookup", {"table": "price-book", "key": "DR-1"})
    assert res.content["revision"] == 1 and res.content["row"]["price"] == "10.00"
    miss = await call(active, "lookup", {"table": "price-book", "key": "NOPE"})
    assert miss.ok and miss.content["found"] is False and miss.content["row"] is None and miss.content["revision"] == 2
    unknown = await call(active, "lookup", {"table": "other", "key": "x"})
    assert not unknown.ok and "unknown table" in unknown.content["error"]


# ------------------------------------------------------------------ rules
def rulebook_ctx():
    repo = MemoryRepo()
    rb = repo.add_rulebook("agent-1", "qual", [
        {"rule_key": "QUAL-5", "category": "project", "when_text": "new construction project", "then_text": "disqualify by default", "severity": "block"},
        {"rule_key": "RT-014", "category": "routing", "when_text": "carrier is unknown", "then_text": "needs review", "severity": "review"},
        {"rule_key": "QUAL-9", "category": "retired", "when_text": "new construction", "then_text": "old", "severity": "info", "status": "retired"},
    ], revision=3)
    return make_ctx(repo, rulebooks={"qual": rb})


async def test_search_and_get_rule():
    ctx = rulebook_ctx()
    res = await call(ctx, "search_rules", {"query": "new construction"})
    keys = [r["rule_key"] for r in res.content["rules"]]
    assert keys == ["QUAL-5"]  # retired rule excluded; revision reported
    assert res.content["rules"][0]["revision"] == 3 and res.content["rules"][0]["rulebook"] == "qual"
    exact = await call(ctx, "search_rules", {"query": "what does RT-014 say"})
    assert exact.content["rules"][0]["rule_key"] == "RT-014"
    sev = await call(ctx, "search_rules", {"query": "project carrier", "severity": "review"})
    assert [r["rule_key"] for r in sev.content["rules"]] == ["RT-014"]
    got = await call(ctx, "get_rule", {"rule_key": "RT-014"})
    assert got.content["then"] == "needs review" and got.content["severity"] == "review"
    assert not (await call(ctx, "get_rule", {"rule_key": "ZZ"})).ok
    assert not (await call(ctx, "search_rules", {"query": "x", "rulebook": "other"})).ok


async def test_rules_without_rulebooks_is_a_tool_error():
    assert not (await call(make_ctx(), "search_rules", {"query": "x"})).ok


# ------------------------------------------------------------ skills / rules
async def test_load_skill_and_rule_from_snapshot():
    ctx = make_ctx(defn={"skills": [{"name": "s1", "mode": "on_demand", "body": "SKILL-BODY"}, {"name": "off", "mode": "on_demand", "body": "x", "enabled": False}],
                         "rules": [{"name": "r1", "mode": "on_demand", "body": "RULE-BODY"}]})
    assert (await call(ctx, "load_skill", {"name": "s1"})).content["body"] == "SKILL-BODY"
    assert (await call(ctx, "load_rule", {"name": "r1"})).content["body"] == "RULE-BODY"
    assert not (await call(ctx, "load_skill", {"name": "off"})).ok  # disabled skills are not served
    assert not (await call(ctx, "load_skill", {"name": "r1"})).ok


# ---------------------------------------------------------------- documents
DOC = {"name": "rfq.pdf", "pages": [{"page": i, "text": f"text of page {i}"} for i in range(1, 6)],
       "sections": [{"title": "Scope of Work", "text": "build doors"}, {"title": "Terms", "text": "net 30"}]}


async def test_read_document_pages_and_sections():
    ctx = make_ctx(documents={"d1": DOC})
    one = await call(ctx, "read_document", {"doc_id": "d1", "page": 2})
    assert one.content["text"] == "[page 2]\ntext of page 2" and one.content["pages"] == [2, 2] and one.content["page_count"] == 5
    rng = await call(ctx, "read_document", {"doc_id": "d1", "page_start": 4, "page_end": 9})
    assert rng.content["pages"] == [4, 5] and "page 3" not in rng.content["text"]
    sec = await call(ctx, "read_document", {"doc_id": "d1", "section": "terms"})
    assert "net 30" in sec.content["text"] and "build doors" not in sec.content["text"]
    assert not (await call(ctx, "read_document", {"doc_id": "zz"})).ok
    assert not (await call(ctx, "read_document", {"doc_id": "d1", "page": 99})).ok
    assert not (await call(ctx, "read_document", {"doc_id": "d1", "section": "nope"})).ok
    first = await call(ctx, "read_document", {"doc_id": "d1"})
    assert first.content["pages"] == [1, 1]


async def test_read_document_returns_whole_pages_and_says_what_is_left():
    # 6 pages of 7,000 characters against the 20,000 limit: two fit, and the result must not claim the other four
    doc = {"pages": [{"page": n, "text": str(n) * 7000} for n in range(1, 7)]}
    ctx = make_ctx(documents={"s": doc})
    res = (await call(ctx, "read_document", {"doc_id": "s", "page_start": 1, "page_end": 6})).content
    assert res["pages"] == [1, 2] and res["next_page"] == 3 and res["truncated"] is True
    assert "[page 2]" in res["text"] and "[page 3]" not in res["text"] and "NOT been read" in res["note"]
    # the ranges left are named, so they can all be asked for in one turn
    assert res["remaining_ranges"] == [{"page_start": 3, "page_end": 4}, {"page_start": 5, "page_end": 6}]
    assert "in one turn" in res["note"]
    rest = (await call(ctx, "read_document", {"doc_id": "s", "page_start": 5, "page_end": 6})).content
    assert rest["pages"] == [5, 6] and rest["truncated"] is False and "next_page" not in rest
    assert "remaining_ranges" not in rest


async def test_read_document_names_at_most_four_remaining_ranges():
    doc = {"pages": [{"page": n, "text": str(n % 10) * 7000} for n in range(1, 21)]}
    res = (await call(make_ctx(documents={"s": doc}), "read_document", {"doc_id": "s", "page_start": 1, "page_end": 20})).content
    assert [r["page_start"] for r in res["remaining_ranges"]] == [3, 5, 7, 9]


async def test_the_run_functions_see_which_pages_read_document_returned():
    doc = {"pages": [{"page": n, "text": str(n) * 7000} for n in range(1, 4)]}
    ctx = make_ctx(documents={"s": doc}, by_reference={"s"})
    await call(ctx, "read_document", {"doc_id": "s", "page_start": 1, "page_end": 3})  # only pages 1-2 fit
    assert unread(ctx.validation_context().run) == ["s page 3"]
    await call(ctx, "read_document", {"doc_id": "s", "page": 3})
    assert unread(ctx.validation_context().run) == []


async def test_read_document_truncates_large_pages():
    big = {"pages": [{"page": 1, "text": "y" * 50000}]}
    res = await call(make_ctx(documents={"b": big}), "read_document", {"doc_id": "b"})
    assert res.content["truncated"] is True and len(res.content["text"]) == 20000


# ------------------------------------------------------------ search_memory
async def test_search_memory_low_confidence_flag():
    repo = MemoryRepo()
    ctx = make_ctx(repo, defn={"resources": [{"name": "manuals"}]})
    empty = await call(ctx, "search_memory", {"query": "x"})
    assert empty.content["results"] == [] and empty.content["low_confidence"] is True
    repo.chunks = [{"text": "hinge spec", "resource": "manuals", "revision": 2, "page": 3, "section": None, "score": 0.9}]
    good = await call(ctx, "search_memory", {"query": "hinge"})
    assert good.content["low_confidence"] is False and good.content["results"][0]["source"] == "manuals" and good.content["results"][0]["page"] == 3
    repo.chunks[0]["score"] = 0.01
    assert (await call(ctx, "search_memory", {"query": "hinge"})).content["low_confidence"] is True
    assert not (await call(ctx, "search_memory", {"query": "x", "collection": "other"})).ok


# -------------------------------------------------------------- submit_output
async def test_submit_output_accept_reject_and_warn():
    from app.agent_builder.contracts import ValidationIssue

    ctx = make_ctx()
    bad = await call(ctx, "submit_output", {"output": {"summary": 1}})
    assert bad.content["accepted"] is False and {e["path"] for e in bad.content["errors"]} == {"summary", ""} and ctx.accepted_output is None
    assert ctx.events[-1]["kind"] == "validator" and ctx.events[-1]["response"]["accepted"] is False
    ctx.validator = RuleValidator(lambda o, c: [err("nope")])
    assert (await call(ctx, "submit_output", {"output": GOOD})).content["errors"][0]["id"] == "V-1"
    ctx.validator = RuleValidator(lambda o, c: [ValidationIssue("W-1", "heads up", "warn")])
    ok = await call(ctx, "submit_output", {"output": GOOD})
    assert ok.content["accepted"] is True and ctx.accepted_output == GOOD and ctx.warnings[0]["rule"] == "W-1"


async def test_submit_output_requires_object_and_async_validator():
    ctx = make_ctx()
    assert not (await call(ctx, "submit_output", {"output": "text"})).ok

    class AsyncV:
        async def validate(self, output, context):
            row = await context.lookup("tbl", "k")
            return [err("price mismatch")] if row is None else []

    repo = MemoryRepo()
    repo.add_table("agent-1", "tbl", ["id"], [{"id": "k"}])
    ctx2 = make_ctx(repo, tables={"tbl": None})
    ctx2.validator = AsyncV()
    assert (await call(ctx2, "submit_output", {"output": GOOD})).content["accepted"] is True
    ctx3 = make_ctx(repo)  # table not declared for this run: lookups from validators see nothing
    ctx3.validator = AsyncV()
    assert (await call(ctx3, "submit_output", {"output": GOOD})).content["accepted"] is False


async def test_registry_exposes_only_enabled_tools_with_schemas():
    reg = registry_for(["submit_output", "calculate"])
    assert reg.names() == ["submit_output", "calculate"]
    for spec in reg.specs():
        assert spec["type"] == "function" and spec["function"]["parameters"]["type"] == "object" and spec["function"]["description"]


# ------------------------------------------------------- rule book precedence
def precedence_ctx(order=("overrides", "main")):
    repo = MemoryRepo()
    main = repo.add_rulebook("agent-1", "main", [
        {"rule_key": "R-1", "category": "x", "when_text": "alpha base condition", "then_text": "base action", "severity": "review"},
        {"rule_key": "R-2", "category": "x", "when_text": "alpha only in main", "then_text": "main only", "severity": "info"},
    ], revision=2)
    ovr = repo.add_rulebook("agent-1", "overrides", [
        {"rule_key": "R-1", "category": "x", "when_text": "alpha written override", "then_text": "override action", "severity": "block"},
        {"rule_key": "R-9", "category": "x", "when_text": "alpha new rule", "then_text": "new", "severity": "info"},
    ], revision=1)
    books = {"main": main, "overrides": ovr}
    return make_ctx(repo, rulebooks={n: books[n] for n in order})


async def test_get_rule_first_listed_book_wins_and_reports_source():
    ctx = precedence_ctx()
    got = (await call(ctx, "get_rule", {"rule_key": "R-1"})).content
    assert got["then"] == "override action" and got["source"] == "overrides r1" and got["overrides"] == ["main r2"]
    assert "overridden_by" not in got
    only_main = (await call(ctx, "get_rule", {"rule_key": "R-2"})).content
    assert only_main["source"] == "main r2" and "overrides" not in only_main and "overridden_by" not in only_main


async def test_get_rule_explicit_later_book_reports_overridden_by():
    got = (await call(precedence_ctx(), "get_rule", {"rule_key": "R-1", "rulebook": "main"})).content
    assert got["then"] == "base action" and got["overridden_by"] == ["overrides r1"]


async def test_order_reversed_changes_the_winner():
    got = (await call(precedence_ctx(order=("main", "overrides")), "get_rule", {"rule_key": "R-1"})).content
    assert got["source"] == "main r2" and got["overrides"] == ["overrides r1"]


async def test_search_rules_dedupes_by_precedence_and_labels_sources():
    res = (await call(precedence_ctx(), "search_rules", {"query": "alpha", "top_k": 10})).content
    by = {r["rule_key"].upper(): r for r in res["rules"]}
    assert sorted(by) == ["R-1", "R-2", "R-9"] and res["total_matches"] == 3  # the shadowed main R-1 is not listed twice
    assert by["R-1"]["source"] == "overrides r1" and by["R-1"]["overrides"] == ["main r2"] and by["R-1"]["then"] == "override action"
    assert by["R-2"]["source"] == "main r2"
    explicit = (await call(precedence_ctx(), "search_rules", {"query": "alpha", "rulebook": "main", "top_k": 10})).content["rules"]
    assert {r["rule_key"]: r.get("overridden_by") for r in explicit} == {"R-1": ["overrides r1"], "R-2": None}


def test_prompt_lists_precedence_and_marks_shadowed_rules():
    from app.agent_builder.runner.prompt import build_system_prompt

    ctx = precedence_ctx()
    rows = {n: [{"rule_key": r["rule_key"], "status": "active", "severity": "info"} for r in ctx.repo.rulebook_rows[rb["id"]]] for n, rb in ctx.rulebooks.items()}
    text = build_system_prompt(ctx.definition, ctx.rulebooks, rows, ctx.output_schema)
    assert "precedence order" in text and "precedence 1 of 2" in text
    assert "R-1 [info] (overrides main)" in text and "R-1 [info] (OVERRIDDEN by overrides" in text


# ---- rule status is often a strength ("required", "ftl standard"), not a lifecycle state (found while importing FTL's rule book)
def test_rule_is_active_only_excludes_lifecycle_words():
    from app.agent_builder.contracts import rule_is_active

    for s in ("active", "required", "recommended", "block", "ftl standard", "resolved", "open", None, ""):
        assert rule_is_active({"status": s}), s
    for s in ("retired", "Superseded", "INACTIVE", "deprecated"):
        assert not rule_is_active({"status": s}), s
    assert rule_is_active({})


async def test_search_and_get_rule_see_rules_whose_status_is_a_strength():
    from app.agent_builder.runner.prompt import build_system_prompt
    from tests.agent_builder.runner_support import MemoryRepo, definition

    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(rulebooks=[{"name": "rb"}], tools=["submit_output", "search_rules", "get_rule"]))
    aid = repo.versions[vid]["agent_id"]
    rb = repo.add_rulebook(aid, "rb", [{"rule_key": "DET-002", "category": "Detector", "when_text": "SGV2 package", "then_text": "no separate power supply", "status": "required"},
                                       {"rule_key": "OLD-1", "category": "Detector", "when_text": "SGV2 package old", "then_text": "gone", "status": "retired"}])
    d = definition_from_dict(repo.versions[vid]["definition"])
    ctx = ToolContext(repo=repo, agent_id=aid, definition=d, rulebooks={"rb": rb})
    res = (await registry_for(d.tools).execute("search_rules", json.dumps({"query": "SGV2 package power supply"}), ctx)).content
    assert [r["rule_key"] for r in res["rules"]] == ["DET-002"]
    prompt = build_system_prompt(d, {"rb": rb}, {"rb": await repo.list_rulebook_rows(rb["id"])}, {"type": "object"})
    assert "DET-002" in prompt and "OLD-1" not in prompt
