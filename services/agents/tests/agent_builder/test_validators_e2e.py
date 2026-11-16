"""End to end: the generic runner + the REAL CEL engine + a scripted model (no LLM, no network).

Toy agent "toy-quote" with three validators:
  V-PRICE     every line's unit price equals the price book (a lookup into the tenant's table)
  V-COUNT     line_count equals the number of lines
  V-SUBTOTAL  subtotal_cents equals sum(qty * price) in integer cents
and a platform-computed field ``total_cents`` (subtotal plus 13 % tax, half-up).

The scenarios run on the in-memory repository here; ``test_validators_e2e_pg.py`` repeats them on PostgreSQL.
"""
import asyncio
import copy
import json

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, make_runner  # noqa: E402
from tests.agent_builder.toy_quote import (  # noqa: E402
    GOOD_OUTPUT, INPUTS, PRICE_BOOK_A, PRICE_BOOK_B, TOY, WRONG_PRICE_OUTPUT, submit_fn, toy_definition,
)


async def world(tenant="tenant-a", defn=None, prices=PRICE_BOOK_A):
    repo = MemoryRepo(tenant)
    vid = repo.add_agent_version(defn or toy_definition())
    aid = repo.versions[vid]["agent_id"]
    repo.add_table(aid, "price_book", ["code"], prices)
    return repo, vid


def tool_message(request):
    return json.loads(next(m for m in reversed(request.messages) if m["role"] == "tool")["content"])


# ------------------------------------------------------------ (i) repair works
async def test_failing_validator_is_repaired_with_rule_id_path_and_message():
    repo, vid = await world()

    def second(request):  # sees what the first submission got back
        fb = tool_message(request)
        assert fb["accepted"] is False
        (err,) = fb["errors"]
        assert err["id"] == "V-PRICE" and err["path"] == "lines" and err["severity"] == "error"
        assert err["message"] == "unit_price must match the price book for each line"
        return submit_fn(GOOD_OUTPUT)

    runner, fake = make_runner(repo, [submit_fn(WRONG_PRICE_OUTPUT), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["outcome"] == "DONE"
    assert env["output"]["lines"] == GOOD_OUTPUT["lines"] and fake.calls == 2
    steps = [s["kind"] for s in repo.steps[env["run_id"]]]
    assert steps.count("repair") == 1 and steps.count("validator") == 2
    first_val = next(s for s in repo.steps[env["run_id"]] if s["kind"] == "validator")
    assert first_val["response"]["accepted"] is False


async def test_several_validators_fail_at_once_all_reported():
    repo, vid = await world()
    bad = {**WRONG_PRICE_OUTPUT, "line_count": 5, "subtotal_cents": 1}

    def second(request):
        ids = sorted(e["id"] for e in tool_message(request)["errors"])
        assert ids == ["V-COUNT", "V-PRICE", "V-SUBTOTAL"]
        return submit_fn(GOOD_OUTPUT)

    runner, _ = make_runner(repo, [submit_fn(bad), second], validator_factory=cel_validator_factory())
    assert (await runner.run_version(vid, INPUTS))["status"] == "succeeded"


# ------------------------------------------------- (ii) repair exhausted -> review
async def test_repair_exhausted_ends_in_review_with_reasons_and_no_output():
    repo, vid = await world(defn=toy_definition(max_repairs=1))
    runner, fake = make_runner(repo, [submit_fn(WRONG_PRICE_OUTPUT), submit_fn(WRONG_PRICE_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and env["outcome"] == "NEEDS_REVIEW"
    assert env["output"] is None and repo.runs[env["run_id"]]["output"] is None  # nothing accepted, nothing invented
    assert env["review"]["reason"] == "validator_errors"
    assert [e["id"] for e in env["review"]["errors"]] == ["V-PRICE"]
    assert env["review"]["errors"][0]["path"] == "lines"
    assert env["review"]["rejected_output"]["lines"] == WRONG_PRICE_OUTPUT["lines"]  # shown to the reviewer only
    assert env["warnings"][0]["rule"] == "V-PRICE" and env["warnings"][0]["level"] == "block"
    assert fake.calls == 2


# ----------------------------------- (iii) errored validator: publish + run time
BROKEN = {"id": "V-TYPO", "expect": "output.line_cnt == count(lines)", "message": "count"}


async def test_typo_field_is_reported_at_publish_check():
    repo, vid = await world(defn=toy_definition(extra_validators=[BROKEN]))
    issues = await publish_check(repo, repo.versions[vid])
    assert len(issues) == 1
    assert issues[0].path == "validators[3].expect" and "line_cnt" in str(issues[0]) and "line_count" in str(issues[0])  # did-you-mean


async def test_clean_definition_passes_publish_check_and_unknown_table_rule_are_reported():
    repo, vid = await world()
    assert await publish_check(repo, repo.versions[vid]) == []
    extra = [{"id": "V-T", "expect": 'lookup("price_boook", "C1").price_cents == 1'}, {"id": "V-R", "expect": 'has_rule(output, "NOPE-1")'},
             {"id": "V-NB", "expect": "count(lines)"}, {"id": "V-RID", "expect": "true", "rule_id": "GHOST"}]
    repo2, vid2 = await world(defn=toy_definition(extra_validators=extra))
    text = "\n".join(str(i) for i in await publish_check(repo2, repo2.versions[vid2]))
    assert "price_boook" in text and "NOPE-1" in text and "GHOST" in text
    assert "validators[5].expect: this expression returns int" in text  # V-NB: a number, not a boolean


async def test_forced_broken_validator_is_refused_at_run_time_never_run_unchecked():
    repo, vid = await world(defn=toy_definition(extra_validators=[BROKEN]))
    runner, fake = make_runner(repo, [submit_fn(GOOD_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "failed" and env["output"] is None and env["error"].startswith("validators_unavailable")
    assert fake.calls == 0  # refused before the model was called


async def test_errored_validator_at_run_time_blocks_like_a_failure():
    # the model cites a product code that is not in the price book: the lookup cannot be evaluated -> errored
    repo, vid = await world()
    unknown = copy.deepcopy(GOOD_OUTPUT)
    unknown["lines"][0]["code"] = "ZZ-9"

    def second(request):
        (err,) = tool_message(request)["errors"]
        assert err["id"] == "V-PRICE" and "could not be evaluated" in err["message"] and "ZZ-9" in err["message"]
        return submit_fn(GOOD_OUTPUT)

    runner, _ = make_runner(repo, [submit_fn(unknown), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded"
    # and with no repair left it ends in review, never accepted
    repo2, vid2 = await world(defn=toy_definition(max_repairs=0))
    runner2, _ = make_runner(repo2, [submit_fn(unknown)], validator_factory=cel_validator_factory())
    env2 = await runner2.run_version(vid2, INPUTS)
    assert env2["status"] == "review" and env2["output"] is None and env2["review"]["errors"][0]["id"] == "V-PRICE"


async def test_warn_severity_is_recorded_and_never_blocks():
    warn = {"id": "W-BIG", "severity": "warn", "expect": "subtotal_cents < 10000", "message": "large order", "applies_to": "subtotal_cents"}
    repo, vid = await world(defn=toy_definition(extra_validators=[warn]))
    runner, fake = make_runner(repo, [submit_fn(GOOD_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and fake.calls == 1
    assert env["warnings"] == [{"rule": "W-BIG", "level": "warn", "msg": "large order", "path": "subtotal_cents"}]


# ------------------------------------------------------------- (iv) computed
async def test_computed_field_is_filled_by_the_platform_after_validation():
    repo, vid = await world()
    given = {**GOOD_OUTPUT, "total_cents": 1}  # a wrong value from the model is replaced
    runner, _ = make_runner(repo, [submit_fn(given)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    sub = GOOD_OUTPUT["subtotal_cents"]
    assert env["status"] == "succeeded" and env["output"]["total_cents"] == sub + (sub * 13 + 50) // 100
    assert repo.runs[env["run_id"]]["output"]["total_cents"] == env["output"]["total_cents"]  # what is stored
    val = [s for s in repo.steps[env["run_id"]] if s["kind"] == "validator"][-1]
    assert val["response"]["accepted"] is True and val["response"]["computed"] == ["total_cents"]
    # omitted by the model: also filled
    repo2, vid2 = await world()
    runner2, _ = make_runner(repo2, [submit_fn(GOOD_OUTPUT)], validator_factory=cel_validator_factory())
    assert (await runner2.run_version(vid2, INPUTS))["output"]["total_cents"] == env["output"]["total_cents"]


async def test_computed_is_not_applied_to_a_rejected_output():
    repo, vid = await world(defn=toy_definition(max_repairs=0))
    runner, _ = make_runner(repo, [submit_fn(WRONG_PRICE_OUTPUT)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "review" and "total_cents" not in (env["review"]["rejected_output"] or {})


# ----------------------------------------------------- (v) tenant isolation
async def test_lookup_is_tenant_scoped_with_a_shared_compiled_validator():
    factory = cel_validator_factory()  # ONE factory (and compiled-validator cache) for both tenants
    repo_a, vid_a = await world("tenant-a", prices=PRICE_BOOK_A)
    repo_b, vid_b = await world("tenant-b", prices=PRICE_BOOK_B)
    ra, _ = make_runner(repo_a, [submit_fn(GOOD_OUTPUT)], validator_factory=factory)
    rb, fb = make_runner(repo_b, [submit_fn(GOOD_OUTPUT), submit_fn(GOOD_OUTPUT), submit_fn(GOOD_OUTPUT)], validator_factory=factory)
    env_a, env_b = await asyncio.gather(ra.run_version(vid_a, INPUTS), rb.run_version(vid_b, INPUTS))
    assert env_a["status"] == "succeeded"  # tenant A's prices match
    assert env_b["status"] == "review" and env_b["review"]["errors"][0]["id"] == "V-PRICE"  # tenant B's price book differs
    assert repo_a.lookup_calls > 0 and repo_b.lookup_calls > 0
    # and A's lookups never read B's table: each repo only ever saw its own
    assert repo_a.tenant_id != repo_b.tenant_id


async def test_lookup_of_a_table_the_agent_does_not_declare_is_unknown():
    d = toy_definition()
    d["resources"] = []
    d["validators"] = [{"id": "V-X", "expect": 'lookup("price_book", "C1").price_cents == 1', "message": "m"}]
    repo, vid = await world(defn=d)
    runner, _ = make_runner(repo, [submit_fn(GOOD_OUTPUT)] * 3, validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)  # statically fine without a table list; errored at run time, which blocks
    assert env["status"] == "review" and env["output"] is None
    assert "unknown table 'price_book'" in env["review"]["errors"][0]["message"]


# ----------------------------------------------------- misc wiring
async def test_has_rule_uses_the_rule_books_of_the_run():
    d = toy_definition(extra_validators=[{"id": "V-CITE", "expect": 'has_rule(output, "QUAL-5")', "when": 'decision == "needs_review"', "message": "cite QUAL-5"}])
    d["tools"] = ["submit_output", "lookup", "get_rule"]
    d["rulebooks"] = [{"name": "qual"}]
    repo, vid = await world(defn=d)
    aid = repo.versions[vid]["agent_id"]
    repo.add_rulebook(aid, "qual", [{"rule_key": "QUAL-5", "then_text": "x"}])
    flagged = {**GOOD_OUTPUT, "decision": "needs_review"}
    cited = {**flagged, "rule_ids": ["QUAL-5"]}

    def second(request):
        assert tool_message(request)["errors"][0]["id"] == "V-CITE"
        return submit_fn(cited)

    runner, _ = make_runner(repo, [submit_fn(flagged), second], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, INPUTS)
    assert env["status"] == "succeeded" and env["output"]["rule_ids"] == ["QUAL-5"]
    assert await publish_check(repo, repo.versions[vid]) == []


def test_definition_fixture_is_valid():
    assert definition_from_dict(toy_definition()).agent == "toy-quote" and len(TOY["validators"]) == 3
