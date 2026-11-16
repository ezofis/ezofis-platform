"""The validator end-to-end scenarios on real PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL).

Same toy agent as ``test_validators_e2e.py``; here the lookup rows come from ``agents.lookup_row`` through the
tenant-scoped repository (prefetched), publishing goes through ``publish_version(check=publish_check)`` and the
run, steps and stored output are read back from the database."""
import asyncio
import copy

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import DefinitionError  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.runner_support import make_runner  # noqa: E402
from tests.agent_builder.test_validators_e2e import BROKEN, tool_message  # noqa: E402
from tests.agent_builder.toy_quote import (  # noqa: E402
    GOOD_OUTPUT, INPUTS, PRICE_BOOK_A, PRICE_BOOK_B, WRONG_PRICE_OUTPUT, submit_fn, toy_definition,
)

pytestmark = needs_db


async def seed(repo, prices=PRICE_BOOK_A, defn=None, publish=True):
    v = await repo.import_definition(defn or toy_definition())
    await repo.create_lookup_table(v["agent_id"], name="price_book", key_columns=["code"], rows=prices)
    if publish:
        v = await repo.publish_version(v["id"], check=publish_check)
    return v


async def test_repair_loop_with_real_lookups_and_computed_field(repo):
    v = await seed(repo)

    def second(request):
        (err,) = tool_message(request)["errors"]
        assert (err["id"], err["path"]) == ("V-PRICE", "lines") and "price book" in err["message"]
        return submit_fn({**GOOD_OUTPUT, "total_cents": 1})

    runner, fake = make_runner(repo, [submit_fn(WRONG_PRICE_OUTPUT), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "DONE" and fake.calls == 2
    assert env["output"]["total_cents"] == 37000 + (37000 * 13 + 50) // 100
    run = await repo.get_run(env["run_id"])
    assert run["status"] == "succeeded" and run["output"]["total_cents"] == env["output"]["total_cents"]
    steps = await repo.list_run_steps(env["run_id"])
    assert [s["kind"] for s in steps].count("repair") == 1
    assert [s["response"]["accepted"] for s in steps if s["kind"] == "validator"] == [False, True]


async def test_repair_exhausted_ends_in_review_without_output(repo):
    v = await seed(repo, defn=toy_definition(max_repairs=1))
    runner, _ = make_runner(repo, [submit_fn(WRONG_PRICE_OUTPUT)] * 2, validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "review" and env["output"] is None
    run = await repo.get_run(env["run_id"])
    assert run["status"] == "review" and run["output"] is None and "V-PRICE" in run["error"]
    assert env["review"]["errors"][0]["path"] == "lines"


async def test_publish_refuses_an_errored_validator_and_publishes_nothing(repo):
    v1 = await seed(repo)  # a good version 1 is live
    d2 = toy_definition(extra_validators=[BROKEN])
    saved = await repo.import_definition(d2, note="v2 with a typo")
    with pytest.raises(DefinitionError) as exc:
        await repo.publish_version(saved["id"], check=publish_check)
    assert "line_cnt" in str(exc.value) and "validators[3].expect" in str(exc.value)
    assert (await repo.get_version(saved["id"]))["state"] == "draft"  # nothing published
    assert (await repo.get_version(v1["id"]))["state"] == "published"  # version 1 still live
    assert (await repo.get_agent(v1["agent_id"]))["current_version_id"] == v1["id"]
    # import_definition(publish=True, check=...) behaves the same: the draft is saved, never published
    with pytest.raises(DefinitionError):
        await repo.import_definition(d2, publish=True, check=publish_check)
    assert (await repo.get_agent(v1["agent_id"]))["current_version_id"] == v1["id"]


async def test_publish_without_the_hook_is_unchanged_and_forced_run_is_refused(repo):
    d = toy_definition(extra_validators=[BROKEN])
    v = await repo.import_definition(d)
    await repo.create_lookup_table(v["agent_id"], name="price_book", key_columns=["code"], rows=PRICE_BOOK_A)
    forced = await repo.publish_version(v["id"])  # opt-in hook not used: the old behaviour
    assert forced["state"] == "published"
    runner, fake = make_runner(repo, [submit_fn(GOOD_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(forced["id"], INPUTS)
    assert env["status"] == "failed" and env["error"].startswith("validators_unavailable") and env["output"] is None and fake.calls == 0


async def test_unknown_product_errors_the_validator_and_blocks(repo):
    v = await seed(repo)
    unknown = copy.deepcopy(GOOD_OUTPUT)
    unknown["lines"][0]["code"] = "ZZ-9"
    runner, _ = make_runner(repo, [submit_fn(unknown), submit_fn(GOOD_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(v["id"], INPUTS)
    assert env["status"] == "succeeded"
    steps = await repo.list_run_steps(env["run_id"])
    first = next(s for s in steps if s["kind"] == "validator")
    assert first["response"]["issues"][0]["id"] == "V-PRICE" and "ZZ-9" in first["response"]["issues"][0]["message"]


async def test_lookup_is_tenant_scoped_on_a_shared_pool(repo, other_repo):
    va = await seed(repo, PRICE_BOOK_A)
    vb = await seed(other_repo, PRICE_BOOK_B)  # same agent slug and table name, another tenant, other prices
    factory = cel_validator_factory()
    ra, _ = make_runner(repo, [submit_fn(GOOD_OUTPUT)], validator_factory=factory)
    rb, _ = make_runner(other_repo, [submit_fn(GOOD_OUTPUT)] * 3, validator_factory=factory)
    env_a, env_b = await asyncio.gather(ra.run_version(va["id"], INPUTS), rb.run_version(vb["id"], INPUTS))
    assert env_a["status"] == "succeeded"
    assert env_b["status"] == "review" and env_b["review"]["errors"][0]["id"] == "V-PRICE"
    # tenant B's price for C1 is 110.00: the same output passes once the model uses it
    good_b = copy.deepcopy(GOOD_OUTPUT)
    good_b["lines"][0]["unit_price"] = 110.0
    good_b["subtotal_cents"] = 2 * 11000 + 3 * 4000
    rb2, _ = make_runner(other_repo, [submit_fn(good_b)], validator_factory=factory)
    assert (await rb2.run_version(vb["id"], INPUTS, instance_id="i2", activity_id="a2"))["status"] == "succeeded"
    # tenant A cannot run tenant B's version at all
    with pytest.raises(Exception):
        await ra.run_version(vb["id"], INPUTS)
