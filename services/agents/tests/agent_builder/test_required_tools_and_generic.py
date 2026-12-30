"""required_tools gate, platform-computed fields dropped from submissions, and genericness of the engine
(derive_variant on an invented insurance use case; no company or product names in the engine source)."""
import json
import re
from pathlib import Path

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.runner import text_turn, tool_turn  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit  # noqa: E402

INPUTS = {"ticket": {"subject": "Hello", "body": "Please do it."}}
CALC = ("calculate", {"expression": "1 + 1"})


def steps(repo, env, kind=None):
    return [s for s in repo.steps[env["run_id"]] if kind is None or s["kind"] == kind]


def events(repo, env, name):
    return [s for s in repo.steps[env["run_id"]] if (s["request"] or {}).get("event") == name]


async def run(script, **defn):
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(**defn))
    runner, fake = make_runner(repo, script, validator_factory=cel_validator_factory())
    return repo, fake, await runner.run_version(vid, INPUTS)


# --------------------------------------------------------------- required_tools
def test_required_tools_definition_rules():
    assert definition_from_dict(definition()).required_tools == []
    d = definition_from_dict(definition(tools=["submit_output", "calculate"], required_tools=["calculate"]))
    assert d.required_tools == ["calculate"] and d.to_dict()["required_tools"] == ["calculate"]
    for bad, text in ((["lookup"], "not in this agent's tools"), (["submit_output"], "must not list 'submit_output'"), (["calculate", "calculate"], "duplicate")):
        with pytest.raises(Exception, match=text):
            definition_from_dict(definition(tools=["submit_output", "calculate"], required_tools=bad))


async def test_submit_is_refused_until_the_required_tool_was_called_and_that_is_not_a_repair():
    repo, fake, env = await run([submit(GOOD), tool_turn(CALC), submit(GOOD)], tools=["submit_output", "calculate"], required_tools=["calculate"])
    assert env["status"] == "succeeded" and env["output"] == GOOD
    fed = json.loads(fake.requests[1].messages[-1]["content"])
    assert fed["accepted"] is False and fed["gate"] == "required_tools" and fed["missing_tools"] == ["calculate"] and "call calculate first" in fed["instruction"]
    assert not steps(repo, env, "repair")  # not a repair round: the repair budget is untouched
    [mark] = events(repo, env, "required_tools")  # the run view shows it
    assert mark["response"]["missing"] == ["calculate"] and mark["response"]["called"] == []
    assert "calculate" in fake.requests[0].messages[0]["content"] and "refused until" in fake.requests[0].messages[0]["content"]


async def test_a_failed_call_does_not_count_and_repeated_refusals_end_in_review():
    bad = tool_turn(("calculate", {"expression": "1 +"}))
    repo, fake, env = await run([bad, submit(GOOD), tool_turn(CALC), submit(GOOD)], tools=["submit_output", "calculate"], required_tools=["calculate"])
    assert env["status"] == "succeeded" and len(events(repo, env, "required_tools")) == 1
    repo, fake, env = await run([submit(GOOD)] * 6, tools=["submit_output", "calculate"], required_tools=["calculate"])
    assert env["status"] == "review" and env["review"]["reason"] == "required_tools_missing" and not steps(repo, env, "repair")


async def test_the_last_forced_round_can_still_call_the_required_tool():
    bad = tool_turn(("calculate", {"expression": "1 +"}))
    repo, fake, env = await run([bad, tool_turn(CALC), submit(GOOD)], tools=["submit_output", "calculate"], required_tools=["calculate"],
                                params={"max_tool_rounds": 1})
    assert env["status"] == "succeeded"
    assert [t["function"]["name"] for t in fake.requests[1].tools] == ["submit_output", "calculate"]
    assert "Call calculate first, then call submit_output" in fake.requests[1].messages[-1]["content"]


async def test_no_tool_call_on_the_last_round_is_reminded_and_a_tool_call_is_then_required():
    """The inkling run of 30 Dec: 20 rounds of searching, the required tool never called, then a reply without a tool call."""
    bad = tool_turn(("calculate", {"expression": "1 +"}))
    repo, fake, env = await run([bad, text_turn("search_table(...)"), tool_turn(CALC), submit(GOOD)], tools=["submit_output", "calculate"],
                                required_tools=["calculate"], params={"max_tool_rounds": 1})
    assert env["status"] == "succeeded" and env["output"] == GOOD
    assert [r.tool_choice.mode for r in fake.requests] == ["auto", "auto", "required", "tool"]
    assert "Call calculate first" in fake.requests[2].messages[-1]["content"]


async def test_no_required_tools_means_nothing_changes():
    repo, fake, env = await run([submit(GOOD)], tools=["submit_output", "calculate"])
    assert env["status"] == "succeeded" and not events(repo, env, "required_tools")


# ----------------------------------------------------------- computed fields
OUT = {"type": "object", "additionalProperties": False, "required": ["summary", "decision", "n", "rows"], "properties": {
    "summary": {"type": "string"}, "decision": {"type": "string", "enum": ["ok", "needs_review"]},
    "n": {"type": "integer", "computed": "42"},
    "rows": {"type": "array", "items": {"type": "object", "additionalProperties": False, "required": ["q", "dbl"],
                                         "properties": {"q": {"type": "integer"}, "dbl": {"type": "integer", "computed": "item.q * 2"}}}}}}
COMPUTED = dict(output={"json_schema": OUT, "routing": {"field": "decision", "map": {"ok": "DONE", "needs_review": "NEEDS_REVIEW"}}},
                validators=[{"id": "V-N", "expect": "n == 42 && output.rows.all(r, r.dbl == r.q * 2)", "message": "computed fields must be visible to validators"}])
BASE = {"summary": "s", "decision": "ok"}


async def test_computed_fields_are_not_asked_for_dropped_if_sent_and_visible_to_validators():
    repo, fake, env = await run([submit({**BASE, "rows": [{"q": 1}, {"q": 2}]})], **COMPUTED)
    assert env["status"] == "succeeded" and env["output"]["n"] == 42 and [r["dbl"] for r in env["output"]["rows"]] == [2, 4]
    prompt = fake.requests[0].messages[0]["content"]
    assert '"n"' not in prompt and '"dbl"' not in prompt and '"q"' in prompt  # the model is not shown the computed fields
    assert not events(repo, env, "computed_fields_ignored")

    repo, fake, env = await run([submit({**BASE, "n": 7, "rows": [{"q": 1, "dbl": 99}, {"q": 2}]})], **COMPUTED)
    assert env["status"] == "succeeded" and env["output"]["n"] == 42 and env["output"]["rows"][0]["dbl"] == 2
    assert not steps(repo, env, "repair")
    [note] = events(repo, env, "computed_fields_ignored")
    assert note["response"]["ignored"] == ["n", "rows[0].dbl"] and "ignored: n, rows[0].dbl" in note["response"]["note"]


async def test_genuinely_unknown_fields_still_fail():
    repo, fake, env = await run([submit({**BASE, "zzz": 1, "n": 7, "rows": []}), submit({**BASE, "rows": []})], **COMPUTED)
    assert env["status"] == "succeeded" and len(steps(repo, env, "repair")) == 1
    fed = json.loads(fake.requests[1].messages[-1]["content"])
    assert "zzz" in fed["errors"][0]["message"] and fed["errors"][0]["id"] == "schema"


async def test_a_computed_field_that_reads_itself_is_still_model_input():
    schema = {"type": "object", "required": ["summary", "decision", "note"], "properties": {
        "summary": {"type": "string"}, "decision": {"type": "string"}, "note": {"type": "string", "computed": "clip(note, 8)"}}}
    repo, fake, env = await run([submit({**BASE, "note": "a very long note"})], output={"json_schema": schema}, validators=[{"id": "V", "expect": "true"}])
    assert env["status"] == "succeeded" and env["output"]["note"] == "a ver..." and '"note"' in fake.requests[0].messages[0]["content"]


# ------------------------------------------- from_tool: a tool's results as an output field
TOOLED = {"type": "object", "required": ["summary", "decision"], "properties": {
    "summary": {"type": "string"}, "decision": {"type": "string"},
    "calcs": {"type": "array", "items": {"type": "object"}, "from_tool": "calculate"},
    "n_calcs": {"type": "integer", "computed": "size(calcs)"}}}


def test_from_tool_definition_rules():
    d = definition_from_dict(definition(tools=["submit_output", "calculate"], output={"json_schema": TOOLED}))
    assert d.output.json_schema["properties"]["calcs"]["from_tool"] == "calculate"
    for tool, text in (("lookup", "not one of this agent's tools"), ("submit_output", "not one of this agent's tools")):
        bad = {**TOOLED, "properties": {**TOOLED["properties"], "calcs": {"type": "array", "from_tool": tool}}}
        with pytest.raises(Exception, match=text):
            definition_from_dict(definition(tools=["submit_output", "calculate"], output={"json_schema": bad}))
    both = {**TOOLED, "properties": {**TOOLED["properties"], "calcs": {"type": "array", "from_tool": "calculate", "computed": "[]"}}}
    with pytest.raises(Exception, match="computed"):
        definition_from_dict(definition(tools=["submit_output", "calculate"], output={"json_schema": both}))


async def test_from_tool_field_holds_the_calls_is_not_asked_for_and_overrides_what_the_model_sent():
    calc2 = ("calculate", {"expression": "2 + 3"})
    repo, fake, env = await run([tool_turn(CALC), tool_turn(calc2), submit({**BASE, "calcs": [{"fake": True}]})],
                                tools=["submit_output", "calculate"], output={"json_schema": TOOLED},
                                validators=[{"id": "V", "expect": "size(calcs) == 2", "message": "validators see the calls"}])
    assert env["status"] == "succeeded" and env["output"]["n_calcs"] == 2
    calls = env["output"]["calcs"]
    assert [c["arguments"] for c in calls] == [{"expression": "1 + 1"}, {"expression": "2 + 3"}] and all(c["result"] for c in calls)
    assert '"calcs"' not in fake.requests[0].messages[0]["content"]  # the model is not asked for it


async def test_from_tool_field_is_an_empty_list_when_the_tool_was_not_called():
    repo, fake, env = await run([submit(BASE)], tools=["submit_output", "calculate"], output={"json_schema": TOOLED}, validators=[{"id": "V", "expect": "true"}])
    assert env["status"] == "succeeded" and env["output"]["calcs"] == [] and env["output"]["n_calcs"] == 0


# ------------------------------------------- generic derive_variant: an insurance quote
RULES = [
    {"key": "upgrade", "variant": "2", "order": "1", "title": "Upgrade the cover tier", "rule_ids": "POL-7", "action": "replace", "requires_categories": "cover",
     "source_category": "cover", "source_code_regex": r"^COVER-BASIC-(?P<term>\d+Y)$", "target_codes": "COVER-PLUS-{term}", "target_category": "cover",
     "remove_category": "cover", "place": "after_source", "line_note": "upgrade per POL-7", "no_option_reason": "No upgrade is available."},
    {"key": "roadside", "variant": "2", "order": "2", "title": "Add roadside assistance", "rule_ids": "POL-9", "action": "add", "requires_facts": "wants_roadside",
     "forbids_categories": "addon", "source_category": "cover", "target_codes": "ROADSIDE", "target_category": "addon", "no_option_reason": "No upgrade is available."},
    {"key": "volume", "variant": "3", "order": "1", "title": "Fleet volume tier", "rule_ids": "POL-11", "action": "replace", "requires_facts": "fleet_over_50",
     "source_category": "seat", "source_code_regex": r"^SEAT-STD$", "target_codes": "SEAT-VOL", "target_category": "seat", "remove_category": "seat",
     "qty_multiplier": "1", "no_option_reason": "No fleet tier."},
]
PRICES = [
    {"code": "COVER-PLUS-2Y", "kind": "cover", "state": "ACTIVE", "premium_cents": 69000, "description": "Plus cover, 2 years"},
    {"code": "COVER-PLUS-3Y", "kind": "cover", "state": "SUSPENDED", "premium_cents": 99000, "description": "Plus cover, 3 years"},
    {"code": "ROADSIDE", "kind": "addon", "state": "ACTIVE", "premium_cents": 4500, "description": "Roadside assistance"},
    {"code": "SEAT-VOL", "kind": "seat", "state": "ACTIVE", "premium_cents": 900, "description": "Seat, fleet rate"},
]
ARGS = {"table": "policy-rules", "price_table": "premiums", "price_field": "premium_cents", "status_field": "state", "category_field": "kind", "blocked_status": ["SUSPENDED"]}


async def derive_call(**over):
    repo = MemoryRepo()
    repo.add_table("agent-1", "policy-rules", ["key"], RULES)
    repo.add_table("agent-1", "premiums", ["code"], PRICES)
    d = definition_from_dict(definition(tools=["submit_output", "derive_variant"], resources=[{"name": "policy-rules", "kind": "table"}, {"name": "premiums", "kind": "table"}]))
    ctx = ToolContext(repo=repo, agent_id="agent-1", definition=d, output_schema=d.output.json_schema, tables={"policy-rules": None, "premiums": None},
                      inputs={"request": "The customer wants roadside assistance with the cover."})
    res = await registry_for(["submit_output", "derive_variant"]).execute("derive_variant", json.dumps({**ARGS, **over}), ctx)
    assert res.ok, res.content
    return res.content


def cover(term="2Y", price=480.0):
    return {"code": f"COVER-BASIC-{term}", "category": "cover", "qty": 1, "unit_price": price, "description": "Basic cover"}


async def test_derive_variant_is_table_driven_on_an_insurance_quote():
    r = await derive_call(variant=2, lines=[cover()], facts={"wants_roadside": True}, evidence={"wants_roadside": {"doc_id": "request", "page": None, "quote": "wants roadside assistance"}})
    assert r["status"] == "generated" and r["evidence"]["wants_roadside"]["doc_id"] == "request" and r["rule_ids"] == ["POL-7", "POL-9"]
    assert [(l["code"], l["unit_price"]) for l in r["lines"]] == [("COVER-PLUS-2Y", 690.0), ("ROADSIDE", 45.0)]
    assert [a["code"] for a in r["removed"]] == ["COVER-BASIC-2Y"] and r["subtotal_delta"] == 255.0  # 690 + 45 - 480
    r = await derive_call(variant=2, lines=[cover()], facts={})  # the add-on needs the fact
    assert [l["code"] for l in r["lines"]] == ["COVER-PLUS-2Y"] and any("wants_roadside" in s["why"] for s in r["skipped"])
    r = await derive_call(variant=2, lines=[cover("3Y")], facts={})  # a suspended product is never offered
    assert r["status"] == "no_valid_option" and r["reason"] == "No upgrade is available." and "SUSPENDED" in r["skipped"][0]["why"]
    r = await derive_call(variant=3, lines=[{"code": "SEAT-STD", "category": "seat", "qty": 60, "unit_price": 10.0}], facts={"fleet_over_50": True}, evidence={"fleet_over_50": {"doc_id": "request", "quote": "customer wants roadside assistance"}})
    assert r["status"] == "generated" and r["lines"][0]["code"] == "SEAT-VOL" and r["lines"][0]["qty"] == 60 and r["subtotal_delta"] == -60.0  # 60 x 9 - 60 x 10


# ------------------------------------------------ the engine names no company or product
ENGINE = Path(__file__).resolve().parents[2] / "app" / "agent_builder"
# FTL-specific glue that is allowed to name its customer: starter-agent install, staff setup, benchmark harvesting/splitting
GLUE = {"staff_setup.py", "catalog_api.py", "evaluation/harvest.py", "evaluation/split.py"}
FORBIDDEN = re.compile(r"ftl|sgv|wittur|door[ _-]?operator|clutch|governor|elevator|restrictor|roller[ _-]?guide|inflow|hurontario", re.I)


def test_engine_and_tools_source_has_no_company_or_product_names():
    hits = []
    for path in sorted(ENGINE.rglob("*.py")):
        rel = path.relative_to(ENGINE).as_posix()
        if rel.startswith("builtin/") or rel in GLUE:
            continue
        for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            if FORBIDDEN.search(line):
                hits.append(f"{rel}:{n}: {line.strip()[:100]}")
    assert not hits, "engine code must stay generic; move to data (builtin/) or reword:\n" + "\n".join(hits)
