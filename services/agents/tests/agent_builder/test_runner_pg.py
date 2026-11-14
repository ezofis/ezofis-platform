"""Runner against a real PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL; see README)."""
import json

import pytest

from app.agent_builder.runner import tool_turn
from app.agent_builder.store import AgentBuilderRepository, NotFoundError
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import GOOD, definition, make_runner, submit

INPUTS = {"ticket": {"subject": "S", "body": "Please quote."}}

FULL = definition(
    tools=["submit_output", "lookup", "search_rules", "get_rule", "search_memory", "calculate"],
    rulebooks=[{"name": "qual"}],
    resources=[{"name": "price-book", "kind": "catalog"}, {"name": "manuals", "kind": "document"}],
)


async def seeded(repo, defn=FULL):
    v = await repo.import_definition(defn, publish=True)
    agent = await repo.get_agent(v["agent_id"])
    aid = agent["id"]
    await repo.create_rulebook(aid, name="qual", rows=[
        {"rule_key": "QUAL-5", "category": "project", "when_text": "new construction", "then_text": "disqualify", "severity": "block"},
        {"rule_key": "RT-014", "category": "routing", "when_text": "unknown carrier", "then_text": "review", "severity": "review"}])
    await repo.create_lookup_table(aid, name="price-book", key_columns=["sku"], rows=[{"sku": "DR-1", "price": "10.00"}])
    await repo.create_lookup_table(aid, name="price-book", key_columns=["sku"], rows=[{"sku": "DR-1", "price": "12.50"}])  # rev 2 active
    res = await repo.create_resource(aid, name="manuals")
    await repo.add_chunks(res["id"], [{"text": "Fire rated doors need three hinges per leaf.", "page": 4}, {"text": "Paint colours are listed in appendix C.", "page": 9}])
    await repo.set_resource_parsed(res["id"], ok=True)
    await repo.activate_resource(res["id"])
    return v, aid


async def test_end_to_end_with_real_tools_persists_trace(repo):
    v, aid = await seeded(repo)
    runner, fake = make_runner(repo, [
        tool_turn(("lookup", {"table": "price-book", "key": "dr-1"}), ("search_rules", {"query": "new construction"}),
                  ("search_memory", {"query": "hinges fire doors"}), ("get_rule", {"rule_key": "RT-014"})),
        submit(GOOD),
    ])
    env = await runner.run_version(v["id"], INPUTS, instance_id="i1", activity_id="a1")
    assert env["status"] == "succeeded" and env["outcome"] == "DONE"
    tool_msgs = [json.loads(m["content"]) for m in fake.requests[1].messages if m["role"] == "tool"]
    assert tool_msgs[0]["revision"] == 2 and tool_msgs[0]["row"]["price"] == "12.50"
    assert tool_msgs[1]["rules"][0]["rule_key"] == "QUAL-5" and tool_msgs[1]["rules"][0]["revision"] == 1
    assert tool_msgs[2]["results"][0]["page"] == 4 and tool_msgs[2]["low_confidence"] is False
    assert tool_msgs[3]["severity"] == "review"
    run = await repo.get_run(env["run_id"])
    assert run["status"] == "succeeded" and run["resource_revisions"] == {"rulebooks": {"qual": 1}, "resources": {"price-book": 2, "manuals": 1}}
    assert run["tokens_in"] == 200 and run["input_refs"]["model_params"]["temperature"] == 0
    steps = await repo.list_run_steps(env["run_id"])
    assert [s["kind"] for s in steps] == ["model_call", "tool_call", "tool_call", "tool_call", "tool_call", "model_call", "tool_call", "validator"]
    assert [s["seq"] for s in steps] == list(range(1, 9))
    assert "qual" in fake.requests[0].messages[0]["content"] and "QUAL-5" in fake.requests[0].messages[0]["content"]  # rule-book summary in the prompt


async def test_idempotency_with_database_unique_key(repo):
    v, _ = await seeded(repo, definition())
    runner, fake = make_runner(repo, [submit(GOOD)])
    first = await runner.run_version(v["id"], INPUTS, instance_id="inst", activity_id="act", attempt=1)
    again = await runner.run_version(v["id"], INPUTS, instance_id="inst", activity_id="act", attempt=1)
    assert again == first and fake.calls == 1
    assert len(await repo._pool.fetch("SELECT 1 FROM agents.run")) == 1


async def test_pinned_revisions_are_used(repo):
    d = definition(tools=["submit_output", "lookup"], resources=[{"name": "price-book", "kind": "catalog", "revision": 1}])
    v, aid = await seeded(repo, d)
    runner, fake = make_runner(repo, [tool_turn(("lookup", {"table": "price-book", "key": "DR-1"})), submit(GOOD)])
    env = await runner.run_version(v["id"], INPUTS)
    row = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert row["revision"] == 1 and row["row"]["price"] == "10.00"
    assert (await repo.get_run(env["run_id"]))["resource_revisions"]["resources"]["price-book"] == 1


async def test_missing_rulebook_fails_run_before_model(repo):
    v = await repo.import_definition(definition(tools=["submit_output", "search_rules"], rulebooks=[{"name": "qual"}]), publish=True)
    runner, fake = make_runner(repo, [])
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "failed" and "resource_missing" in env["error"] and fake.calls == 0
    assert (await repo.get_run(env["run_id"]))["status"] == "failed"


async def test_tenant_scoping(pool, repo, other_repo):
    v, aid = await seeded(repo)
    # the other tenant cannot run (or even see) tenant-a's version
    other_runner, other_fake = make_runner(other_repo, [submit(GOOD)])
    with pytest.raises(NotFoundError):
        await other_runner.run_version(v["id"], INPUTS)
    assert other_fake.calls == 0
    # tools read through the run's tenant scope: an agent of the same slug in tenant-b sees none of tenant-a's data
    vb = await other_repo.import_definition(definition(tools=["submit_output", "lookup", "search_memory"], resources=[{"name": "price-book", "kind": "catalog"}]), publish=True)
    ab = vb["agent_id"]
    await other_repo.create_lookup_table(ab, name="price-book", key_columns=["sku"], rows=[{"sku": "DR-1", "price": "99.00"}])
    runner_b, fake_b = make_runner(other_repo, [tool_turn(("lookup", {"table": "price-book", "key": "DR-1"}), ("search_memory", {"query": "hinges"})), submit(GOOD)])
    env = await runner_b.run_version(vb["id"], INPUTS)
    msgs = [json.loads(m["content"]) for m in fake_b.requests[1].messages if m["role"] == "tool"]
    assert msgs[0]["row"]["price"] == "99.00" and msgs[0]["revision"] == 1
    assert msgs[1]["results"] == [] and msgs[1]["low_confidence"] is True
    # runs of tenant-a are invisible to tenant-b
    with pytest.raises(NotFoundError):
        await other_repo.get_run((await runner_b_run_ids(pool, "tenant-a"))[0])
    assert env["status"] == "succeeded"


async def runner_b_run_ids(pool, tenant):
    return [str(r["id"]) for r in await pool.fetch("SELECT id FROM agents.run WHERE tenant_id = $1", tenant)] or ["00000000-0000-0000-0000-000000000000"]


async def test_run_agent_uses_published_version_and_review_persists(repo):
    d = definition(on_failure={"max_repairs": 0, "outcome": "needs_review", "reason": "schema"})
    v, _ = await seeded(repo, d)
    runner, _ = make_runner(repo, [submit({"summary": "no decision"})])
    env = await runner.run_agent("toy", INPUTS)
    assert env["status"] == "review" and env["agent_version"] == v["number"]
    run = await repo.get_run(env["run_id"])
    assert run["status"] == "review" and run["output"] is None and run["outcome"] == "NEEDS_REVIEW"
    with pytest.raises(LookupError):
        await runner.run_agent("no-such-agent", INPUTS)


async def test_search_memory_ranking_and_low_confidence(repo):
    v, aid = await seeded(repo)
    from app.agent_builder.tools import ToolContext, registry_for
    from app.agent_builder.definition import definition_from_dict

    ctx = ToolContext(repo=repo, agent_id=aid, definition=definition_from_dict(FULL))
    reg = registry_for(["search_memory"])
    hit = (await reg.execute("search_memory", json.dumps({"query": "how many hinges for a fire door"}), ctx)).content
    assert hit["results"][0]["page"] == 4 and hit["low_confidence"] is False and 0 < hit["results"][0]["score"] <= 1
    miss = (await reg.execute("search_memory", json.dumps({"query": "quarterly revenue forecast"}), ctx)).content
    assert miss["results"] == [] and miss["low_confidence"] is True
    stop = (await reg.execute("search_memory", json.dumps({"query": "the of and"}), ctx)).content
    assert stop["results"] == [] and stop["low_confidence"] is True


@needs_db
def test_cli_with_fake_script(tmp_path, capsys):
    from app.agent_builder.runner.__main__ import main
    import os, yaml

    (tmp_path / "def.yaml").write_text(yaml.safe_dump(definition()))
    (tmp_path / "in.json").write_text(json.dumps(INPUTS))
    (tmp_path / "script.json").write_text(json.dumps([{"tool_calls": [{"name": "submit_output", "arguments": {"output": GOOD}}]}]))
    rc = main([str(tmp_path / "def.yaml"), str(tmp_path / "in.json"), "--database-url", os.environ["AGENT_BUILDER_TEST_DATABASE_URL"],
               "--tenant", "tenant-a", "--fake-script", str(tmp_path / "script.json")])
    out = capsys.readouterr()
    assert rc == 0 and json.loads(out.out)["status"] == "succeeded" and "trace: succeeded" in out.err
