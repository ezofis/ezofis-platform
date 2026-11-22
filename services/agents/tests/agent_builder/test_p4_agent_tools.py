"""P4-6c agent-as-tool, offline: definition rules, the call (input mapping, output as the tool result), depth cap, cycle detection, token and budget
roll-up into the parent, the child's own gates, trace links, tenant isolation, per-run caps, save-time checks. Scripted models only."""
import json

import pytest
from pydantic import ValidationError

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.definition.connectors import AgentTool
from app.agent_builder.runner import tool_turn
from app.agent_builder.step_sentences import narrate
from app.agent_builder.tools.agent import check_chain, child_inputs
from app.agent_builder.tools.base import ToolError
from app.agent_builder.tools.connector_checks import check_connector_tools
from app.agent_builder.tools.services import Lineage
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit

INPUTS = {"ticket": {"subject": "x"}}
ASK = {"name": "ask_approvals", "label": "Approvals", "description": "Ask the approvals agent whether an amount needs sign-off.", "agent": "approvals",
       "inputs": [{"name": "amount", "type": "number"}], "input_map": {"amount": "{{amount}}"}}


def agent_def(slug: str, *asks, **over):
    return definition(agent=slug, agent_tools=[a for a in asks] or None, **over)


def ask(name: str, agent: str, **over):
    return {**ASK, "name": name, "label": agent.title(), "agent": agent, **over}


def world(*defs):
    repo = MemoryRepo()
    ids = {d["agent"]: repo.add_agent_version(d) for d in defs}
    return repo, ids


def steps_of(repo, slug):
    version = next(v for v in repo.versions.values() if v["definition"]["agent"] == slug)
    run = next(r for r in repo.runs.values() if r["agent_version_id"] == version["id"])
    return run, repo.steps[run["id"]]


# ------------------------------------------------------------------------------------------------------------------------ definition
def test_definition_shape_and_rules():
    d = definition_from_dict(agent_def("boss", ASK))
    assert d.agent_tools[0].max_depth == 2 and d.agent_tools[0].max_calls == 3 and d.agent_tools[0].timeout_s == 120
    assert "agent_tools" not in definition_from_dict(definition()).to_dict()
    with pytest.raises(Exception, match="cannot ask itself"):
        definition_from_dict(agent_def("approvals", ASK))
    with pytest.raises(ValidationError):
        AgentTool.model_validate({**ASK, "max_depth": 4})
    with pytest.raises(ValidationError):
        AgentTool.model_validate({**ASK, "agent": "Bad Slug"})
    with pytest.raises(ValidationError, match="not one of the tool's inputs"):
        AgentTool.model_validate({**ASK, "input_map": {"amount": "{{nope}}"}})
    with pytest.raises(ValidationError):
        AgentTool.model_validate({**ASK, "input_map": {"documents": "x"}})
    with pytest.raises(ValidationError):
        AgentTool.model_validate({**ASK, "code": "1"})
    with pytest.raises(Exception, match="same name as an agent tool"):
        definition_from_dict(agent_def("boss", ASK, http_tools=[{"name": "ask_approvals", "description": "d", "url": "https://a.example.com/x", "allowed_hosts": ["a.example.com"],
                                                                 "result": [{"name": "r", "path": "a"}]}]))
    assert definition_from_dict(agent_def("boss", ASK, required_tools=["ask_approvals"])).required_tools == ["ask_approvals"]


def test_input_mapping():
    at = AgentTool.model_validate({**ASK, "inputs": [{"name": "amount", "type": "number"}, {"name": "who"}],
                                   "input_map": {"request.amount": "{{amount}}", "note": "from {{who}}", "flag": "yes"}, "pass_documents": True})
    assert child_inputs(at, {"amount": 5.0, "who": "ann"}, {"d1": {"text": "t"}}) == {"request": {"amount": 5.0}, "note": "from ann", "flag": "yes", "documents": {"d1": {"text": "t"}}}
    plain = AgentTool.model_validate({**ASK, "input_map": None})
    assert child_inputs(plain, {"amount": 5.0}, {"d": 1}) == {"amount": 5.0}
    clash = AgentTool.model_validate({**ASK, "input_map": {"a": "1", "a.b": "2"}})
    with pytest.raises(ToolError, match="clashes"):
        child_inputs(clash, {"amount": 1.0}, {})


def test_depth_and_cycle_rules():
    at = AgentTool.model_validate(ASK)
    assert check_chain(at, Lineage(), "boss") == (1, 2, ("boss", "approvals"))
    assert check_chain(at, Lineage(1, ("boss", "mid"), 2), "mid")[0] == 2
    with pytest.raises(ToolError, match="2 levels deep"):
        check_chain(at, Lineage(2, ("boss", "mid", "low"), 2), "low")
    with pytest.raises(ToolError, match="circle"):
        check_chain(at, Lineage(1, ("approvals", "mid"), 2), "mid")
    with pytest.raises(ToolError, match="1 level deep"):  # the smallest cap along the chain wins
        check_chain(AgentTool.model_validate({**ASK, "max_depth": 3}), Lineage(1, ("boss", "mid"), 1), "mid")


# ------------------------------------------------------------------------------------------------------------------------ the call
async def test_a_parent_asks_a_child_and_everything_rolls_up():
    repo, ids = world(agent_def("approvals"), agent_def("boss", ASK, required_tools=["ask_approvals"]))
    runner, fake = make_runner(repo, [
        tool_turn(("ask_approvals", {"amount": 500}), tokens=(100, 20)),
        submit({"summary": "needs sign-off", "decision": "needs_review"}, tokens=(50, 10)),  # the child
        submit(GOOD, tokens=(100, 20, 40)),
    ])
    env = await runner.run_version(ids["boss"], INPUTS)
    assert env["status"] == "succeeded"
    parent, steps = steps_of(repo, "boss")
    child, _ = steps_of(repo, "approvals")
    assert (parent["tokens_in"], parent["tokens_out"]) == (250, 50) and (child["tokens_in"], child["tokens_out"]) == (50, 10)  # the whole tree counts in the parent
    assert child["input_refs"]["parent_run_id"] == parent["id"] and child["input_refs"]["depth"] == 1 and child["input_refs"]["tool"] == "ask_approvals"
    assert child["correlation_id"] == parent["correlation_id"]
    # the parent's trace links the child run
    event = next(s for s in steps if (s["request"] or {}).get("event") == "agent_tool")
    assert event["response"]["child_run_id"] == child["id"] and event["response"]["child_status"] == "succeeded" and event["response"]["depth"] == 1
    # the model got the child's accepted output as the tool result
    got = next(m["content"] for m in fake.requests[2].messages if m["role"] == "tool" and "needs sign-off" in m["content"])
    assert "needs_review" in got
    call = next(s for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == "ask_approvals")
    assert call["request"]["tool_kind"] == "agent" and "Asked the Approvals agent" in [r["text"] for r in narrate(steps)]
    assert env["usage"]["tokens_raw"] == 300 and env["usage"]["tool_calls"] == 2


async def test_the_childs_cached_tokens_and_weight_count_in_the_parents_budget():
    repo, ids = world(agent_def("approvals"), agent_def("boss", ASK, params={"token_budget": 1000, "cached_token_weight": 0.25}))
    runner, _ = make_runner(repo, [tool_turn(("ask_approvals", {"amount": 1}), tokens=(100, 20)), submit(GOOD, tokens=(400, 10, 300)), submit(GOOD, tokens=(100, 20))])
    env = await runner.run_version(ids["boss"], INPUTS)
    u = env["usage"]
    assert env["status"] == "succeeded" and u["tokens_in"] == 600 and u["cached_tokens_in"] == 300 and u["tokens_weighted"] == 600 - 300 + 75 + 50


async def test_a_child_cannot_outspend_what_is_left_of_the_parents_budget():
    child = agent_def("approvals", tools=["submit_output", "calculate"], params={"token_budget": 100_000})
    repo, ids = world(child, agent_def("boss", ASK, params={"token_budget": 400}))
    runner, _ = make_runner(repo, [
        tool_turn(("ask_approvals", {"amount": 1}), tokens=(100, 20)),
        tool_turn(("calculate", {"expression": "1"}), tokens=(200, 100)),  # the child uses 300 of the 280 it was given...
        submit(GOOD), submit(GOOD)])  # (never reached: the child stops before its next model call)
    env = await runner.run_version(ids["boss"], INPUTS)
    child_run, _ = steps_of(repo, "approvals")
    assert child_run["status"] == "review" and "token_budget_exceeded" in child_run["error"] and "token budget 280 used up" in child_run["error"]
    parent, steps = steps_of(repo, "boss")
    assert parent["tokens_in"] == 300 and parent["tokens_out"] == 120  # the child's 300 are in the parent's numbers
    assert env["status"] == "review" and "token_budget_exceeded" in (parent["error"] or "")  # 420 >= 400: the parent stops at its own next check


async def test_no_child_starts_once_the_parents_budget_is_used_up():
    repo, ids = world(agent_def("approvals"), agent_def("boss", ASK, params={"token_budget": 100}))
    runner, fake = make_runner(repo, [tool_turn(("ask_approvals", {"amount": 1}), tokens=(80, 30))])
    env = await runner.run_version(ids["boss"], INPUTS)
    assert env["status"] == "review" and not any(r["agent_version_id"] for r in repo.runs.values() if r["input_refs"].get("parent_run_id"))


async def test_depth_cap_stops_a_chain_and_the_deeper_agent_never_runs():
    repo, ids = world(agent_def("level3"), agent_def("level2", ask("ask_l3", "level3")), agent_def("level1", ask("ask_l2", "level2")), agent_def("root", ask("ask_l1", "level1")))
    runner, fake = make_runner(repo, [
        tool_turn(("ask_l1", {"amount": 1})), tool_turn(("ask_l2", {"amount": 1})), tool_turn(("ask_l3", {"amount": 1})),  # root -> level1 -> level2 -> level3 (depth 3)
        submit(GOOD), submit(GOOD), submit(GOOD)])
    env = await runner.run_version(ids["root"], INPUTS)
    assert env["status"] == "succeeded"
    assert sorted(v["definition"]["agent"] for v in repo.versions.values() if any(r["agent_version_id"] == v["id"] for r in repo.runs.values())) == ["level1", "level2", "root"]
    _, steps = steps_of(repo, "level2")
    refusal = next(s for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == "ask_l3")
    assert refusal["response"]["ok"] is False and "2 levels deep" in refusal["response"]["error"]


async def test_a_tool_can_lower_the_depth_for_the_whole_chain():
    repo, ids = world(agent_def("level2"), agent_def("level1", ask("ask_l2", "level2")), agent_def("root", ask("ask_l1", "level1", max_depth=1)))
    runner, _ = make_runner(repo, [tool_turn(("ask_l1", {"amount": 1})), tool_turn(("ask_l2", {"amount": 1})), submit(GOOD), submit(GOOD)])
    await runner.run_version(ids["root"], INPUTS)
    _, steps = steps_of(repo, "level1")
    assert "1 level deep" in next(s for s in steps if (s["request"] or {}).get("name") == "ask_l2")["response"]["error"]


async def test_a_circle_is_refused_at_run_time():
    repo, ids = world(agent_def("alpha", ask("ask_beta", "beta")), agent_def("beta", ask("ask_alpha", "alpha")))
    runner, _ = make_runner(repo, [tool_turn(("ask_beta", {"amount": 1})), tool_turn(("ask_alpha", {"amount": 1})), submit(GOOD), submit(GOOD)])
    env = await runner.run_version(ids["alpha"], INPUTS)
    assert env["status"] == "succeeded" and len(repo.runs) == 2  # alpha, beta: the second alpha was never started
    _, steps = steps_of(repo, "beta")
    assert "circle" in next(s for s in steps if (s["request"] or {}).get("name") == "ask_alpha")["response"]["error"]


async def test_the_childs_own_required_tools_and_checks_still_apply():
    child = agent_def("approvals", tools=["submit_output", "calculate"], required_tools=["calculate"], validators=[{"id": "V-1", "expect": "true", "message": "m"}])
    repo, ids = world(child, agent_def("boss", ask("ask_approvals", "approvals", return_fields=["decision"])))
    val = RuleValidator(lambda o, c: [err("summary too short", "V-1")] if len(o["summary"]) < 5 else [])
    runner, _ = make_runner(repo, [
        tool_turn(("ask_approvals", {"amount": 1})),
        submit(GOOD),  # refused: calculate has not been called
        tool_turn(("calculate", {"expression": "1"})),
        submit({"summary": "no", "decision": "ok"}),  # refused by the check
        submit({"summary": "long enough", "decision": "needs_review"}),
        submit(GOOD)], validator_factory=lambda d: val if d.validators else None)
    env = await runner.run_version(ids["boss"], INPUTS)
    assert env["status"] == "succeeded"
    _, child_steps = steps_of(repo, "approvals")
    assert any(s["response"].get("gate") == "required_tools" for s in child_steps if s["kind"] == "tool_call") and any(s["kind"] == "repair" for s in child_steps)
    _, steps = steps_of(repo, "boss")
    result = next(s for s in steps if (s["request"] or {}).get("name") == "ask_approvals")["response"]
    assert result["result"] == {"decision": "needs_review"}  # return_fields: only that field


async def test_a_child_that_cannot_answer_gives_a_plain_error_and_never_its_rejected_output():
    val = RuleValidator(lambda o, c: [err("not acceptable", "V-1")])
    repo, ids = world(agent_def("approvals", validators=[{"id": "V-1", "expect": "true", "message": "m"}], on_failure={"max_repairs": 0, "outcome": "needs_review", "reason": "validator_errors"}),
                      agent_def("boss", ask("ask_approvals", "approvals")))
    runner, fake = make_runner(repo, [tool_turn(("ask_approvals", {"amount": 1})), submit({"summary": "REJECTED-TEXT", "decision": "ok"}), submit(GOOD)],
                               validator_factory=lambda d: val if d.validators else None)
    env = await runner.run_version(ids["boss"], INPUTS)
    _, steps = steps_of(repo, "boss")
    res = next(s for s in steps if (s["request"] or {}).get("name") == "ask_approvals")["response"]
    assert res["ok"] is False and "could not give an answer (review)" in res["error"] and "not acceptable" in res["error"]
    assert "REJECTED-TEXT" not in json.dumps(res) and env["status"] == "succeeded"
    assert "(did not work:" in next(r["text"] for r in narrate(steps) if r["text"].startswith("Asked the Approvals agent"))


async def test_tenant_isolation_the_child_is_looked_up_in_the_parents_own_tenant_only():
    other = MemoryRepo("tenant-b")
    other.add_agent_version(agent_def("approvals"))
    repo, ids = world(agent_def("boss", ask("ask_approvals", "approvals")))  # tenant-a has no "approvals"
    runner, _ = make_runner(repo, [tool_turn(("ask_approvals", {"amount": 1})), submit(GOOD)])
    env = await runner.run_version(ids["boss"], INPUTS)
    _, steps = steps_of(repo, "boss")
    assert "is not published" in next(s for s in steps if (s["request"] or {}).get("name") == "ask_approvals")["response"]["error"]
    assert env["status"] == "succeeded" and other.runs == {} and len(repo.runs) == 1
    # an agent with no published version cannot be asked either
    repo2, ids2 = world(agent_def("approvals"), agent_def("boss", ask("ask_approvals", "approvals")))
    next(a for a in repo2.agents.values() if a["slug"] == "approvals")["current_version_id"] = None
    runner2, _ = make_runner(repo2, [tool_turn(("ask_approvals", {"amount": 1})), submit(GOOD)])
    await runner2.run_version(ids2["boss"], INPUTS)
    assert len(repo2.runs) == 1


async def test_calls_per_run_are_capped():
    repo, ids = world(agent_def("approvals"), agent_def("boss", ask("ask_approvals", "approvals", max_calls=1), params={"max_tool_rounds": 5}))
    runner, _ = make_runner(repo, [tool_turn(("ask_approvals", {"amount": 1})), submit(GOOD), tool_turn(("ask_approvals", {"amount": 2})), submit(GOOD)])
    await runner.run_version(ids["boss"], INPUTS)
    _, steps = steps_of(repo, "boss")
    calls = [s for s in steps if (s["request"] or {}).get("name") == "ask_approvals"]
    assert calls[0]["response"]["ok"] and "limit is reached" in calls[1]["response"]["error"] and len(repo.runs) == 2


# ----------------------------------------------------------------------------------------------------------- save-time checks
async def test_save_checks_exist_published_cycle_and_depth():
    repo, ids = world(agent_def("approvals"), agent_def("boss"))
    ok = definition_from_dict(agent_def("boss", ask("ask_approvals", "approvals")))
    assert await check_connector_tools(repo, ok) == []
    missing = definition_from_dict(agent_def("boss", ask("ask_x", "nowhere")))
    assert "no agent 'nowhere'" in (await check_connector_tools(repo, missing))[0].message
    next(a for a in repo.agents.values() if a["slug"] == "approvals")["current_version_id"] = None
    assert "not published yet" in (await check_connector_tools(repo, ok))[0].message
    # a circle through published agents, and a chain that is too deep
    repo, _ = world(agent_def("beta", ask("ask_boss", "boss")), agent_def("boss"))
    circle = await check_connector_tools(repo, definition_from_dict(agent_def("boss", ask("ask_beta", "beta"))))
    assert circle and "circle: boss -> beta -> boss" in circle[0].message
    repo, _ = world(agent_def("d4"), agent_def("d3", ask("a4", "d4")), agent_def("d2", ask("a3", "d3")), agent_def("d1", ask("a2", "d2")))
    deep = await check_connector_tools(repo, definition_from_dict(agent_def("root", ask("a1", "d1"))))
    assert deep and "4 levels deep; the limit is 3" in deep[0].message
    assert await check_connector_tools(repo, definition_from_dict(definition())) == []  # nothing to check: no work
