"""Cached-token weighting of token_budget, the raw ceiling, the review message and duplicate pure tool calls (scripted model, no real calls)."""
import json

from app.agent_builder.definition.schema import ModelParams
from app.agent_builder.runner import text_turn, tool_turn
from app.agent_builder.runner.engine import LIMIT_NOTE, PURE_TOOLS, REPEAT_NOTE, _budget_exceeded, _dup_key, _near_token_limit, weighted_tokens
from app.agent_builder.step_sentences import narrate
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit

INPUTS = {"ticket": {"subject": "Hello", "body": "Please quote 3 doors."}}
CALC = ("calculate", {"expression": "1"})


async def run(script, **params):
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(params=params, tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, script)
    return await runner.run_version(vid, INPUTS), fake, repo


def test_weighted_tokens_math():
    assert weighted_tokens(1000, 100, 800, None) == 1100  # old behaviour: full weight
    assert weighted_tokens(1000, 100, 800, 0.25) == 200 + 200 + 100
    assert weighted_tokens(1000, 100, 800, 0.0) == 300
    assert weighted_tokens(1000, 0, 5000, 0.25) == 250  # cached cannot exceed input


def test_params_defaults_keep_old_behaviour():
    p = ModelParams()
    assert p.cached_token_weight is None and p.token_ceiling is None
    assert _budget_exceeded(p, {"in": 10**9, "out": 0, "cached": 0}) is None  # no budget, no limit


def test_old_behaviour_counts_cached_in_full():
    p = ModelParams(token_budget=1000)
    assert _budget_exceeded(p, {"in": 900, "out": 100, "cached": 800}) is not None


def test_weighted_budget_lets_a_cached_heavy_run_continue_but_raw_ceiling_stops_it():
    p = ModelParams(token_budget=1000, cached_token_weight=0.25)
    assert _budget_exceeded(p, {"in": 1800, "out": 100, "cached": 1700}) is None  # raw 1900, weighted 100+425+100... under budget
    msg = _budget_exceeded(p, {"in": 2000, "out": 100, "cached": 1900})  # raw 2100 >= ceiling 2000
    assert "raw token ceiling 2000" in msg and "raw 2100" in msg and "cached input 1900" in msg and "weighted" in msg
    assert "ceiling 5000" in _budget_exceeded(ModelParams(token_budget=1000, cached_token_weight=0.25, token_ceiling=5000), {"in": 5000, "out": 0, "cached": 4900})


def test_weighted_budget_still_stops_when_weighted_total_is_over():
    p = ModelParams(token_budget=1000, cached_token_weight=0.25)
    msg = _budget_exceeded(p, {"in": 1200, "out": 100, "cached": 100})
    assert "token budget 1000 used up" in msg and "raw 1300" in msg and "weighted 1225" in msg


async def test_run_survives_cached_tokens_and_reports_both_totals():
    # raw 3 x 200 = 600 > budget 350, but 150 of each call is cached: weighted stays below.
    script = [tool_turn(CALC, tokens=(180, 20, 150)), tool_turn(("calculate", {"expression": "2"}), tokens=(180, 20, 150)), submit(GOOD, tokens=(180, 20, 150))]
    env, _, _ = await run(script, token_budget=350, cached_token_weight=0.25)
    assert env["status"] == "succeeded"
    u = env["usage"]
    assert u["tokens_raw"] == 600 and u["cached_tokens_in"] == 450 and u["tokens_weighted"] == 262  # 540 in - 450 cached + 112.5 + 60 out = 262.5 -> 262
    assert env["model_params"]["cached_token_weight"] == 0.25


async def test_without_opt_in_the_same_run_hits_the_budget():
    script = [tool_turn(CALC, tokens=(180, 20, 150)), tool_turn(("calculate", {"expression": "2"}), tokens=(180, 20, 150)), submit(GOOD, tokens=(180, 20, 150))]
    env, fake, _ = await run(script, token_budget=350)
    assert env["status"] == "review" and env["review"]["reason"] == "token_budget_exceeded" and env["output"] is None
    assert "weighted 400" in env["review"]["errors"][0]["message"] and fake.calls == 2


async def test_raw_ceiling_ends_a_run_that_is_mostly_cached():
    script = [tool_turn(("calculate", {"expression": str(i)}), tokens=(990, 10, 980)) for i in range(5)] + [submit(GOOD)]
    env, fake, _ = await run(script, token_budget=1000, cached_token_weight=0.01)  # weighted stays tiny; ceiling 2000 raw
    assert env["status"] == "review" and env["review"]["reason"] == "token_budget_exceeded" and env["output"] is None
    msg = env["review"]["errors"][0]["message"]
    assert "raw token ceiling 2000" in msg and "raw 2000" in msg and "cached input 1960" in msg
    assert fake.calls == 2


def searches(n, tokens):
    return [tool_turn(("calculate", {"expression": str(i)}), tokens=tokens) for i in range(n)]


async def test_a_searching_model_must_submit_before_the_raw_ceiling():
    script = searches(8, (90, 10, 80)) + [submit(GOOD, tokens=(90, 10, 80))]  # ceiling 1000 raw, 100 per call: two calls are kept free
    env, fake, repo = await run(script, token_budget=500, cached_token_weight=0.01, max_tool_rounds=20)
    assert env["status"] == "succeeded" and env["output"] == GOOD and fake.calls == 9
    assert LIMIT_NOTE not in [m["content"] for m in fake.requests[7].messages]
    last = fake.requests[8]
    assert [t["function"]["name"] for t in last.tools] == ["submit_output"] and last.tool_choice.name == "submit_output"
    assert last.messages[-1] == {"role": "user", "content": LIMIT_NOTE}
    texts = [r["text"] for r in narrate(repo.steps[env["run_id"]])]
    assert "Token limit almost reached: the agent had to submit what it had" in texts


async def test_there_is_room_for_one_correction_and_the_note_is_sent_once():
    script = searches(8, (90, 10, 80)) + [submit({"wrong": 1}, tokens=(90, 10, 80)), submit(GOOD, tokens=(90, 10, 80))]
    env, fake, _ = await run(script, token_budget=500, cached_token_weight=0.01, max_tool_rounds=20)
    assert env["status"] == "succeeded" and fake.calls == 10
    assert [m["content"] for m in fake.requests[9].messages].count(LIMIT_NOTE) == 1


async def test_near_the_limit_an_answer_in_text_still_ends_as_a_review_not_a_failure():
    script = searches(8, (90, 10, 80)) + [text_turn("still thinking", tokens=(90, 10, 80))] * 2
    env, fake, _ = await run(script, token_budget=500, cached_token_weight=0.01, max_tool_rounds=20)
    assert env["status"] == "review" and env["review"]["reason"] == "token_budget_exceeded" and fake.calls == 10


def test_near_limit_rule():
    call = {"in": 90, "out": 10, "cached": 0}
    p = ModelParams(token_budget=1000)
    assert not _near_token_limit(p, {"in": 790, "out": 0, "cached": 0}, call) and _near_token_limit(p, {"in": 800, "out": 0, "cached": 0}, call)
    small = ModelParams(token_budget=400)  # no 20 % for a correction: only the answer itself is kept free
    assert not _near_token_limit(small, {"in": 299, "out": 0, "cached": 0}, call) and _near_token_limit(small, {"in": 300, "out": 0, "cached": 0}, call)
    assert not _near_token_limit(ModelParams(), {"in": 10**9, "out": 0, "cached": 0}, call)  # no budget, no limit
    # the real case: 900k raw ceiling, about 70k per call. It used to end after 18 calls without an answer.
    ftl = ModelParams(token_budget=450_000, cached_token_weight=0.25)
    big = {"in": 69_065, "out": 126, "cached": 64_448}
    assert _near_token_limit(ftl, {"in": 787_808, "out": 10_530, "cached": 711_360}, big)


def test_dup_key_is_canonical_and_only_for_pure_tools():
    assert _dup_key("calculate", '{"b": 1, "a": 2}') == _dup_key("calculate", '{"a":2,"b":1}')
    assert _dup_key("submit_output", "{}") is None and _dup_key("search_memory", "{}") is None
    assert _dup_key("calculate", "not json") is None and _dup_key("calculate", "[1]") is None
    assert "submit_output" not in PURE_TOOLS


async def test_identical_pure_call_is_answered_from_memory_with_the_same_result():
    script = [tool_turn(("calculate", {"expression": "3 * 2"})), tool_turn(("calculate", {"expression": "3 * 2"})), submit(GOOD)]
    env, fake, repo = await run(script)
    assert env["status"] == "succeeded" and env["usage"]["duplicate_tool_calls"] == 1
    calc = [s for s in repo.steps[env["run_id"]] if s["kind"] == "tool_call" and s["request"].get("name") == "calculate"]
    assert len(calc) == 2 and calc[0]["response"]["result"] == calc[1]["response"]["result"] == "6"
    assert not calc[0]["response"].get("duplicate_of_earlier_call") and calc[1]["response"]["duplicate_of_earlier_call"] is True
    first, again = (json.loads(fake.requests[i].messages[-1]["content"]) for i in (1, 2))
    assert "repeated_call" not in first and again == {"repeated_call": REPEAT_NOTE, **first}  # the same answer, and told it is a repeat
    assert "repeated_call" not in calc[1]["response"]  # the stored result stays the tool's own


def offered(fake):
    return [[t["function"]["name"] for t in r.tools] for r in fake.requests]


async def test_three_rounds_of_only_repeats_make_the_agent_submit():
    script = [tool_turn(CALC)] * 4 + [submit(GOOD)]
    env, fake, repo = await run(script, max_tool_rounds=20)
    assert env["status"] == "succeeded" and env["usage"]["duplicate_tool_calls"] == 3
    assert offered(fake) == [["submit_output", "calculate"]] * 4 + [["submit_output"]]
    assert "only repeated earlier ones" in fake.requests[4].messages[-1]["content"]
    calls = [s for s in repo.steps[env["run_id"]] if s["kind"] == "model_call"]
    assert [s["request"].get("forced_by") for s in calls] == [None] * 4 + ["repeated_calls"]


async def test_a_new_call_between_or_beside_repeats_starts_the_count_again():
    new = ("calculate", {"expression": "2"})
    beside = ("calculate", {"expression": "3"})
    script = [tool_turn(CALC)] * 3 + [tool_turn(new)] + [tool_turn(CALC)] * 2 + [tool_turn(CALC, beside), tool_turn(CALC), submit(GOOD)]
    env, fake, _ = await run(script, max_tool_rounds=20)
    assert env["status"] == "succeeded" and all("calculate" in o for o in offered(fake))


async def test_a_refused_answer_gives_the_tools_back_for_the_correction():
    script = [tool_turn(CALC)] * 4 + [submit({}), tool_turn(("calculate", {"expression": "2"})), submit(GOOD)]
    env, fake, _ = await run(script, max_tool_rounds=20)
    assert env["status"] == "succeeded"
    assert offered(fake)[4:] == [["submit_output"], ["submit_output", "calculate"], ["submit_output", "calculate"]]


async def test_text_instead_of_submitting_after_repeats_does_not_fail_the_run():
    env, _, _ = await run([tool_turn(CALC)] * 4 + [text_turn("hm"), text_turn("hm"), submit(GOOD)], max_tool_rounds=20)
    assert env["status"] == "succeeded"


async def test_a_required_tool_is_still_offered_after_repeats():
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(params={"max_tool_rounds": 20}, tools=["submit_output", "calculate", "load_skill"],
                                            required_tools=["calculate"], skills=[{"name": "tone", "description": "d", "body": "Be polite."}]))
    runner, fake = make_runner(repo, [tool_turn(("load_skill", {"name": "tone"}))] * 4 + [tool_turn(CALC), submit(GOOD)])
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and offered(fake)[4] == ["submit_output", "calculate"] and offered(fake)[5] == ["submit_output"]
