"""Runner tests with a scripted model and an in-memory repository (no DB, no real model)."""
import asyncio
import json

import pytest

from app.agent_builder.runner import error_turn, text_turn, tool_turn
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit

INPUTS = {"ticket": {"subject": "Hello", "body": "Please quote 3 doors."}}


def kinds(repo, env):
    return [s["kind"] for s in repo.steps[env["run_id"]]]


async def setup(defn=None, **kw):
    repo = MemoryRepo()
    vid = repo.add_agent_version(defn or definition(**kw))
    return repo, vid


# ----------------------------------------------------------------- happy path
async def test_happy_path_golden_trace():
    repo, vid = await setup(tools=["submit_output", "calculate"])
    runner, fake = make_runner(repo, [
        tool_turn(("calculate", {"expression": "3 * 19.99", "rounding": {"places": 2}}), tokens=(500, 40)),
        submit(GOOD, tokens=(600, 60)),
    ])
    env = await runner.run_version(vid, INPUTS, correlation_id="corr-1")
    assert env["status"] == "succeeded" and env["outcome"] == "DONE" and env["output"] == GOOD
    assert env["summary"] == "All fine." and env["correlation_id"] == "corr-1" and env["agent_version"] == 1
    assert env["usage"] == {"tokens_in": 1100, "tokens_out": 100, "latency_ms": env["usage"]["latency_ms"], "tool_calls": 2, "cached_tokens_in": 0,
                            "tokens_raw": 1200, "tokens_weighted": 1200, "duplicate_tool_calls": 0}
    # golden trace: model call, tool, model call, tool, validator record
    assert kinds(repo, env) == ["model_call", "tool_call", "model_call", "tool_call", "validator"]
    calc = repo.steps[env["run_id"]][1]
    assert calc["request"]["name"] == "calculate" and calc["response"]["result"] == "59.97"
    # second model call saw the tool result
    assert fake.requests[1].messages[-1]["role"] == "tool" and "59.97" in fake.requests[1].messages[-1]["content"]
    assert repo.runs[env["run_id"]]["status"] == "succeeded"


async def test_prompt_contains_contract_and_catalogue():
    d = definition(
        tools=["submit_output", "load_skill", "load_rule"],
        skills=[{"name": "always-skill", "mode": "always", "body": "ALWAYS-BODY"}, {"name": "od-skill", "mode": "on_demand", "description": "DESC-SKILL", "body": "SECRET-BODY-OD"}],
        rules=[{"name": "r-always", "mode": "always", "body": "RULE-ALWAYS"}, {"name": "ex", "mode": "example", "description": "DESC-EX", "body": "EX-BODY"}],
    )
    repo, vid = await setup(d)
    runner, fake = make_runner(repo, [submit(GOOD)])
    await runner.run_version(vid, INPUTS)
    system = fake.requests[0].messages[0]["content"]
    assert "You qualify requests." in system and "ALWAYS-BODY" in system and "RULE-ALWAYS" in system
    assert "DESC-SKILL" in system and "DESC-EX" in system
    assert "SECRET-BODY-OD" not in system and "EX-BODY" not in system  # on-demand bodies are fetched by tools
    assert "submit_output" in system and '"required"' in system  # output contract
    assert "Please quote 3 doors." in fake.requests[0].messages[1]["content"]
    assert fake.requests[0].temperature == 0


# -------------------------------------------------------------- repair loop
async def test_repair_loop_success():
    repo, vid = await setup()
    runner, fake = make_runner(repo, [
        submit({"summary": "x"}),  # schema error: decision missing
        submit({"summary": "x", "decision": "maybe"}),  # schema error: enum
        submit(GOOD),
    ])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["output"] == GOOD
    assert kinds(repo, env).count("repair") == 2 and fake.calls == 3
    fed_back = json.loads(fake.requests[1].messages[-1]["content"])
    assert fed_back["accepted"] is False and fed_back["errors"][0]["id"] == "schema"


async def test_validator_errors_fed_back_and_repaired():
    repo, vid = await setup(definition(validators=[{"id": "V-1", "expect": "true"}]))
    val = RuleValidator(lambda o, c: [err("needs_review is required here", "V-NEW")] if o["decision"] == "ok" else [])
    runner, fake = make_runner(repo, [submit(GOOD), submit({"summary": "s", "decision": "needs_review"})], validator_factory=lambda d: val)
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "NEEDS_REVIEW" and val.calls == 2
    assert "V-NEW" in fake.requests[1].messages[-1]["content"]
    vsteps = [s for s in repo.steps[env["run_id"]] if s["kind"] == "validator"]
    assert [v["response"]["accepted"] for v in vsteps] == [False, True]


async def test_warn_issues_are_recorded_not_blocking():
    from app.agent_builder.contracts import ValidationIssue

    repo, vid = await setup(definition(validators=[{"id": "W", "expect": "true", "severity": "warn"}]))
    val = RuleValidator(lambda o, c: [ValidationIssue("RT-014", "check the carrier", "warn")])
    runner, _ = make_runner(repo, [submit(GOOD)], validator_factory=lambda d: val)
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["warnings"] == [{"rule": "RT-014", "level": "warn", "msg": "check the carrier", "path": ""}]


async def test_repair_exhaustion_ends_in_review_never_a_guess():
    bad = {"summary": "x", "decision": "ok"}
    val = RuleValidator(lambda o, c: [err("always wrong", "V-ALWAYS")])
    d = definition(validators=[{"id": "V-ALWAYS", "expect": "false"}], on_failure={"max_repairs": 1, "outcome": "needs_review", "reason": "validator_errors"})
    repo, vid = await setup(d)
    runner, fake = make_runner(repo, [submit(bad), submit(bad), submit(bad)], validator_factory=lambda dd: val)
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and env["outcome"] == "NEEDS_REVIEW"
    assert env["output"] is None  # no accepted output
    assert repo.runs[env["run_id"]]["output"] is None
    assert env["review"]["reason"] == "validator_errors" and env["review"]["errors"][0]["id"] == "V-ALWAYS"
    assert env["review"]["rejected_output"] == bad and env["warnings"][0]["level"] == "block"
    assert fake.calls == 2  # initial attempt + 1 allowed repair


async def test_zero_repairs_goes_straight_to_review():
    repo, vid = await setup(definition(on_failure={"max_repairs": 0, "outcome": "needs_review", "reason": "schema"}))
    runner, fake = make_runner(repo, [submit({"summary": "x"})])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and fake.calls == 1 and env["output"] is None


# --------------------------------------------------------------------- limits
async def test_max_tool_rounds_then_forced_submit():
    repo, vid = await setup(definition(params={"max_tool_rounds": 2}, tools=["submit_output", "calculate"]))
    calc = tool_turn(("calculate", {"expression": "1+1"}))
    runner, fake = make_runner(repo, [calc, calc, submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and fake.calls == 3
    assert [t["function"]["name"] for t in fake.requests[0].tools] == ["submit_output", "calculate"]
    assert fake.requests[0].tool_choice.mode == "auto"
    last = fake.requests[2]  # round budget used up: only submit_output, and it is forced
    assert [t["function"]["name"] for t in last.tools] == ["submit_output"]
    assert (last.tool_choice.mode, last.tool_choice.name) == ("tool", "submit_output")
    assert any(s["request"] and s["request"].get("forced_final") for s in repo.steps[env["run_id"]] if s["kind"] == "model_call")
    note = last.messages[-1]  # and the model is told that searching is over, only then
    assert note["role"] == "user" and "cannot search any more" in note["content"] and "Call submit_output now" in note["content"]
    assert not any("cannot search any more" in str(m["content"]) for m in fake.requests[1].messages)


async def test_pages_refused_as_unread_can_still_be_read_after_the_last_round():
    repo, vid = await setup(definition(params={"max_tool_rounds": 1}, tools=["submit_output", "calculate", "read_document"], validators=[{"id": "V-1", "expect": "true"}]))
    refusals = [[err("Pages have not been read. Read them with read_document and submit again.")], []]
    validator = RuleValidator(lambda output, context: refusals.pop(0))
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"expression": "1+1"})), submit(GOOD),
                                      tool_turn(("read_document", {"doc_id": "x", "pages": "1"})), submit(GOOD)],
                               validator_factory=lambda _d: validator)
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    offered = [[t["function"]["name"] for t in r.tools] for r in fake.requests]
    assert offered[1] == ["submit_output"]  # the rounds are used up
    assert offered[2] == ["submit_output", "read_document"]  # refused for unread pages: one more turn to read them
    assert offered[3] == ["submit_output"]


async def test_forced_round_without_submit_is_reminded_once_then_fails_without_output():
    calc, text = tool_turn(("calculate", {"expression": "1+1"})), text_turn("I think it is fine")
    repo, vid = await setup(definition(params={"max_tool_rounds": 1}, tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [calc, text, submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and "did not call a tool" in fake.requests[2].messages[-1]["content"]
    assert sum("cannot search any more" in str(m["content"]) for m in fake.requests[2].messages) == 1
    repo, vid = await setup(definition(params={"max_tool_rounds": 1}, tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [calc, text, text])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and env["output"] is None and "no_output" in env["error"] and fake.calls == 3


async def test_text_reply_is_nudged_and_counts_as_a_round():
    repo, vid = await setup(definition(params={"max_tool_rounds": 2}))
    runner, fake = make_runner(repo, [text_turn("let me think"), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    assert "submit_output" in fake.requests[1].messages[-1]["content"] and fake.requests[1].messages[-1]["role"] == "user"


async def test_model_call_timeout_fails_run():
    repo, vid = await setup(definition(params={"timeout_s": 1}))
    runner, _ = make_runner(repo, [tool_turn(("submit_output", {"output": GOOD}), delay_s=1.6)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and "model_timeout" in env["error"] and env["output"] is None


async def test_tool_timeout_is_reported_to_the_model(monkeypatch):
    from app.agent_builder.tools import ALL_TOOLS

    async def slow(args, ctx):
        await asyncio.sleep(5)
        return {}

    tool = next(t for t in ALL_TOOLS if t.name == "calculate")
    monkeypatch.setattr(tool, "handler", slow)
    repo, vid = await setup(definition(tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"expression": "1"})), submit(GOOD)], tool_timeout_s=0.05)
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    step = next(s for s in repo.steps[env["run_id"]] if s["kind"] == "tool_call" and s["request"]["name"] == "calculate")
    assert step["response"]["ok"] is False and "timed out" in step["response"]["error"]
    assert "timed out" in fake.requests[1].messages[-1]["content"]


async def test_token_budget_overrun_goes_to_review():
    repo, vid = await setup(definition(params={"token_budget": 150}, tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"expression": "1"}), tokens=(100, 60)), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and env["outcome"] == "NEEDS_REVIEW" and env["review"]["reason"] == "token_budget_exceeded" and env["output"] is None
    assert fake.calls == 1 and env["usage"]["tokens_in"] == 100


# ---------------------------------------------------------------- idempotency
async def test_idempotent_rerun_returns_stored_run():
    repo, vid = await setup()
    runner, fake = make_runner(repo, [submit(GOOD)])
    kw = dict(instance_id="inst-1", activity_id="act-1", attempt=1)
    first = await runner.run_version(vid, INPUTS, **kw)
    second = await runner.run_version(vid, INPUTS, **kw)  # no script left: a real second run would raise
    assert second == first and fake.calls == 1 and len(repo.runs) == 1
    assert repo.runs[first["run_id"]]["idempotency_key"] == "inst-1:act-1:1"
    runner2, fake2 = make_runner(repo, [submit(GOOD)])
    third = await runner2.run_version(vid, INPUTS, instance_id="inst-1", activity_id="act-1", attempt=2)
    assert third["run_id"] != first["run_id"] and fake2.calls == 1


async def test_idempotent_return_of_review_and_failed_runs():
    repo, vid = await setup(definition(on_failure={"max_repairs": 0, "outcome": "needs_review", "reason": "schema"}))
    runner, fake = make_runner(repo, [submit({"x": 1})])
    kw = dict(instance_id="i", activity_id="a")
    first = await runner.run_version(vid, INPUTS, **kw)
    again = await runner.run_version(vid, INPUTS, **kw)
    assert first["status"] == "review" and again == first


# -------------------------------------------------------------- tool errors
async def test_tool_errors_go_back_to_the_model_and_run_continues():
    repo, vid = await setup(definition(tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [
        tool_turn(("calculate", {"expression": "1 / 0"}), ("nope", {}), ("calculate", "{not json")),
        submit(GOOD),
    ])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    results = [json.loads(m["content"]) for m in fake.requests[1].messages if m["role"] == "tool"]
    assert len(results) == 3 and all("error" in r for r in results)
    assert "unknown tool" in results[1]["error"] and "not valid JSON" in results[2]["error"]


async def test_tool_exception_does_not_crash_the_run(monkeypatch):
    from app.agent_builder.tools import ALL_TOOLS

    async def boom(args, ctx):
        raise RuntimeError("db exploded")

    monkeypatch.setattr(next(t for t in ALL_TOOLS if t.name == "calculate"), "handler", boom)
    repo, vid = await setup(definition(tools=["submit_output", "calculate"]))
    runner, _ = make_runner(repo, [tool_turn(("calculate", {"expression": "1"})), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"


async def test_invalid_tool_arguments_rejected_by_schema():
    repo, vid = await setup(definition(tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"formula": "1"})), submit(GOOD)])
    await runner.run_version(vid, INPUTS)
    res = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert "invalid arguments" in res["error"]


async def test_output_sent_as_json_text_is_accepted_without_a_repair():
    # Small self-hosted models sometimes send the output object as JSON text: it is read as the object, not a failed answer.
    repo, vid = await setup()
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": json.dumps(GOOD)}))])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["output"] == GOOD
    assert "repair" not in kinds(repo, env) and fake.calls == 1
    notes = [s for s in repo.steps[env["run_id"]] if (s.get("request") or {}).get("event") == "json_text_arguments"]
    assert len(notes) == 1 and notes[0]["response"]["unwrapped"] == {"output": "object"}


@pytest.mark.parametrize("text", ["{not json", "[1, 2]", "\"just text\""])
async def test_output_text_that_is_not_a_json_object_is_still_rejected(text):
    repo, vid = await setup()
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": text})), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and kinds(repo, env).count("repair") == 1
    res = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert "invalid arguments" in res["error"]


async def test_output_json_text_with_raw_line_breaks_is_accepted():
    # A real line break or tab inside a text value is not strict JSON, but small models write it: still read as the object.
    repo, vid = await setup()
    text = '{"summary": "All fine.\n\tChecked twice.", "decision": "ok"}'  # a real line break and tab inside a value
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": text}))])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["output"] == {"summary": "All fine.\n\tChecked twice.", "decision": "ok"}
    assert "repair" not in kinds(repo, env) and fake.calls == 1


async def test_output_json_text_that_breaks_tells_the_model_where():
    repo, vid = await setup()
    broken = json.dumps(GOOD)[:-1] + ' "extra" 1}'  # a missing comma near the end
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": broken})), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and kinds(repo, env).count("repair") == 1
    err = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])["error"]
    assert "output: was sent as text that is not valid JSON (Expecting ',' delimiter at character" in err
    assert '"extra' in err and "Send output as a JSON object, not as a string." in err
    notes = [s for s in repo.steps[env["run_id"]] if (s.get("request") or {}).get("event") == "json_text_not_parsed"]
    info = notes[0]["response"]["not_json"]["output"]
    assert len(notes) == 1 and info["error"] == "Expecting ',' delimiter" and info["position"] == len(json.dumps(GOOD))


def test_unwrap_json_text_args_reports_only_json_looking_text():
    from app.agent_builder.tools.base import unwrap_json_text_args

    params = {"type": "object", "properties": {"output": {"type": "object"}, "rows": {"type": "array"}}}
    not_json: dict = {}
    assert unwrap_json_text_args(params, {"output": "just text", "rows": "  [1, 2"}, not_json) == {}
    assert list(not_json) == ["rows"] and not_json["rows"]["position"] == 7 and not_json["rows"]["near"] == "[1, 2"


async def test_output_json_text_with_an_extra_closing_bracket_is_accepted():
    # The GPU box wrote a complete answer with one '}' too many at the end: read the answer, drop the stray bracket.
    repo, vid = await setup()
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": json.dumps(GOOD) + "}"}))])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["output"] == GOOD
    assert "repair" not in kinds(repo, env) and fake.calls == 1
    notes = [s for s in repo.steps[env["run_id"]] if (s.get("request") or {}).get("event") == "json_text_arguments"]
    assert len(notes) == 1 and notes[0]["response"]["trimmed"] == {"output": "}"}
    assert "extra closing brackets removed: output (})" in notes[0]["response"]["note"]


@pytest.mark.parametrize("text, extra", [('{"a": 1}}', "}"), ('{"a": 1} } ]\n', "} ]"), ('  {"a": 1}\n}', "}")])
def test_unwrap_drops_only_extra_closing_brackets(text, extra):
    from app.agent_builder.tools.base import unwrap_json_text_args

    params = {"type": "object", "properties": {"output": {"type": "object"}}}
    args, trimmed = {"output": text}, {}
    assert unwrap_json_text_args(params, args, {}, trimmed) == {"output": "object"}
    assert args == {"output": {"a": 1}} and trimmed == {"output": extra}


@pytest.mark.parametrize("text", ['{"a": 1} Done.', '{"a": 1}{"b": 2}', '{"a": 1}}x', '[1]}'])
def test_unwrap_keeps_other_extra_text_as_an_error(text):
    from app.agent_builder.tools.base import unwrap_json_text_args

    params = {"type": "object", "properties": {"output": {"type": "object"}}}
    args, not_json, trimmed = {"output": text}, {}, {}
    assert unwrap_json_text_args(params, args, not_json, trimmed) == {}
    assert args == {"output": text} and trimmed == {}
    assert text == "[1]}" or not_json["output"]["error"] == "Extra data"


def test_unwrap_json_text_args_only_where_the_schema_asks_for_json():
    from app.agent_builder.tools.base import unwrap_json_text_args

    params = {"type": "object", "properties": {
        "output": {"type": "object"}, "rows": {"type": "array"}, "query": {"type": "string"},
        "either": {"type": ["string", "object"]}, "count": {"type": "integer"}}}
    args = {"output": "{\"a\": 1}", "rows": "[1, 2]", "query": "{\"a\": 1}", "either": "{\"a\": 1}", "count": "7"}
    assert unwrap_json_text_args(params, args) == {"output": "object", "rows": "array"}
    assert args == {"output": {"a": 1}, "rows": [1, 2], "query": "{\"a\": 1}", "either": "{\"a\": 1}", "count": "7"}
    # the other kind, not JSON, or no schema for the argument: left for the schema check
    wrong = {"output": "[1]", "rows": "{\"a\": 1}", "extra": "{\"a\": 1}"}
    assert unwrap_json_text_args(params, wrong) == {} and wrong == {"output": "[1]", "rows": "{\"a\": 1}", "extra": "{\"a\": 1}"}
    assert unwrap_json_text_args({"type": "object"}, {"output": "{}"}) == {}


async def test_tool_not_enabled_in_definition_is_unknown():
    repo, vid = await setup()  # only submit_output enabled
    runner, fake = make_runner(repo, [tool_turn(("calculate", {"expression": "1"})), submit(GOOD)])
    await runner.run_version(vid, INPUTS)
    res = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert "unknown tool" in res["error"]


# ---------------------------------------------------------------- failures
async def test_model_failure_is_failed_with_no_output_and_no_secret():
    repo, vid = await setup()
    runner, _ = make_runner(repo, [error_turn("upstream 500 for key SECRET-KEY-123456")])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and env["output"] is None and env["outcome"] is None
    assert "SECRET-KEY-123456" not in json.dumps(env) and "SECRET-KEY-123456" not in json.dumps(repo.steps[env["run_id"]])


async def test_model_resolution_failure_is_a_failed_run():
    from app.agent_builder.runner import AgentRunner, ModelResolutionError

    class Bad:
        async def resolve(self, *a):
            raise ModelResolutionError("tenant has no usable default model")

    repo, vid = await setup()
    env = await AgentRunner(repo, Bad()).run_version(vid, INPUTS)
    assert env["status"] == "failed" and "model_resolution" in env["error"] and env["model_ref"] is None


async def test_validators_without_engine_refuse_to_run():
    repo, vid = await setup(definition(validators=[{"id": "V", "expect": "true"}]))
    runner, fake = make_runner(repo, [submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and "validators_unavailable" in env["error"] and fake.calls == 0


async def test_unsupported_tool_and_missing_rulebook_fail_before_any_model_call():
    repo, vid = await setup(definition(tools=["submit_output", "call_agent"]))
    runner, fake = make_runner(repo, [])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and "unsupported_tool" in env["error"] and fake.calls == 0
    repo2, vid2 = await setup(definition(tools=["submit_output", "search_rules"], rulebooks=[{"name": "rb"}]))
    runner2, fake2 = make_runner(repo2, [])
    env2 = await runner2.run_version(vid2, INPUTS)
    assert env2["status"] == "failed" and "resource_missing" in env2["error"] and fake2.calls == 0


async def test_schema_ref_only_is_refused():
    repo, vid = await setup(definition(output={"schema_ref": "something"}))
    runner, fake = make_runner(repo, [])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and "output_schema" in env["error"] and fake.calls == 0


# ----------------------------------------------------------------- recording
async def test_temperature_seed_and_dropped_params_recorded():
    repo, vid = await setup(definition(params={"temperature": 0.2, "seed": 7}))
    runner, fake = make_runner(repo, [tool_turn(("submit_output", {"output": GOOD}) , )])
    env = await runner.run_version(vid, INPUTS)
    assert (fake.requests[0].temperature, fake.requests[0].seed) == (0.2, 7)
    assert env["model_params"]["temperature"] == 0.2 and env["model_params"]["seed"] == 7
    mc = repo.steps[env["run_id"]][0]
    assert mc["request"]["params"]["seed"] == 7
    assert repo.runs[env["run_id"]]["input_refs"]["model_params"]["seed"] == 7


async def test_dropped_params_are_surfaced():
    repo, vid = await setup(definition(params={"temperature": 0.2}))
    runner, _ = make_runner(repo, [{"tool_calls": [{"name": "submit_output", "arguments": {"output": GOOD}}], "drop_temperature": True}])
    env = await runner.run_version(vid, INPUTS)
    assert env["model_params"]["dropped"] == ["temperature"]


async def test_documents_inline_unreadable_and_by_reference():
    docs = {"a": {"name": "a.pdf", "pages": [{"page": 1, "text": "PAGE-ONE-TEXT"}]}, "b": {"name": "scan.pdf", "unreadable": True}}
    repo, vid = await setup(definition(tools=["submit_output", "read_document"]))
    runner, fake = make_runner(repo, [submit(GOOD)])
    await runner.run_version(vid, {**INPUTS, "documents": docs})
    user = fake.requests[0].messages[1]["content"]
    assert "PAGE-ONE-TEXT" in user and "Unreadable attachments" in user and "- b" in user
    big = {"a": {"name": "big.pdf", "pages": [{"page": i, "text": "x" * 5000} for i in range(1, 9)]}}
    repo2, vid2 = await setup(definition(tools=["submit_output", "read_document"]))
    runner2, fake2 = make_runner(repo2, [submit(GOOD)])
    await runner2.run_version(vid2, {**INPUTS, "documents": big})
    assert "read_document" in fake2.requests[0].messages[1]["content"] and "xxxx" not in fake2.requests[0].messages[1]["content"]


def test_models_used_tells_who_answered_and_why_others_were_skipped():
    from app.agent_builder.runner.engine import models_used

    skip = [{"model": "first", "error": "NotFoundError(404)", "attempts": 1}]
    steps = [{"response": {"model": "azure/second", "fell_back": True, "skipped": skip}}] * 2 + [{"response": {"model": "openai/first", "fell_back": False}}]
    assert models_used(steps) == {
        "models_used": [{"model": "azure/second", "fallback": True, "calls": 2}, {"model": "openai/first", "fallback": False, "calls": 1}],
        "models_skipped": [{"model": "first", "error": "NotFoundError(404)", "calls": 2}]}
    old = [{"response": {"model": "azure/second", "fell_back": True}}]  # stored before the reason was kept
    assert models_used(old)["models_skipped"] == [] and models_used(old)["models_used"][0]["fallback"] is True
    assert models_used([{"response": None}]) == {"models_used": [], "models_skipped": []}
