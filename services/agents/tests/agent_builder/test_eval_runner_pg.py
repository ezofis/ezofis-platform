"""The evaluation runner on real PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL): test sets, eval runs and results go
through the tenant-scoped repository; the scripted model replaces the LLM."""
import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.evaluation.cases import case_from_record  # noqa: E402
from app.agent_builder.evaluation.runner import EvalRunner, EvalSettings, HoldoutProtectionError, report_from_store  # noqa: E402
from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver, error_turn  # noqa: E402
from app.agent_builder.store.repo import NotFoundError  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory, publish_check  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.eval_data import qualifier_case, raw_run  # noqa: E402
from tests.agent_builder.eval_support import TOY_QUALIFIER, CaseClient, decide  # noqa: E402

pytestmark = needs_db


def qcase(case_id, label, **kw):
    return case_from_record(qualifier_case(case_id, label, **kw), "qualifier")


async def setup(repo, plans):
    v = await repo.import_definition(TOY_QUALIFIER)
    v = await repo.publish_version(v["id"], check=publish_check)
    client = CaseClient(plans)
    resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="SECRET-KEY-123456"))
    runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: client, validator_factory=cel_validator_factory())
    return v, client, EvalRunner(repo, runner)


async def test_eval_rows_runs_and_report_round_trip_through_postgres(repo):
    v, client, ev = await setup(repo, {"alpha": [decide("qualify"), decide("qualify")], "bravo": [decide("qualify"), decide("disqualify")],
                                       "charlie": [error_turn("model down"), error_turn("model down")]})
    cases = [qcase("alpha", "qualify", tags=["qualify"], raw=[raw_run("qualify")]), qcase("bravo", "disqualify", tags=["disqualify"]), qcase("charlie", "qualify", tags=["qualify"])]
    out = await ev.run(v["id"], cases, EvalSettings(repeats=2, concurrency=2, seed=3))
    assert out.status == "completed" and len(out.rows) == 6

    er = await repo.get_eval_run(out.eval_run_id)
    assert er["status"] == "completed" and er["repeat_n"] == 2 and er["finished_at"] is not None
    assert er["summary"]["summary"]["qualifier"]["runs"] == 6 and er["summary"]["settings"]["seed"] == 3
    results = await repo.list_eval_results(out.eval_run_id)
    assert len(results) == 6 and all(r["run_id"] for r in results)
    assert sorted(r["passed"] for r in results) == [False, False, False, True, True, True]
    for r in results:  # the full run reference resolves to a stored run with steps
        run = await repo.get_run(r["run_id"])
        assert run["status"] in ("succeeded", "failed") and run["input_refs"]["model_params"]["seed"] == 3
    failed = [r for r in results if r["scores"]["status"] == "failed"]
    assert len(failed) == 2 and all(r["scores"]["failures"] == ["runner_failure"] for r in failed)

    rebuilt = await report_from_store(repo, out.eval_run_id)
    for key in ("summary", "by_tag", "failure_classes", "cost"):
        assert rebuilt[key] == out.report[key]
    ts = await repo.get_test_set(er["test_set_id"])
    assert [c["name"] for c in await repo.list_test_cases(ts["id"])] == ["alpha", "bravo", "charlie"]
    assert (await repo.list_test_cases(ts["id"]))[0]["expected_raw"][0]["decision"] == "qualify"


async def test_same_cases_reuse_the_stored_test_set(repo):
    v, client, ev = await setup(repo, {"alpha": [decide("qualify")] * 2})
    await ev.run(v["id"], [qcase("alpha", "qualify")], EvalSettings())
    await ev.run(v["id"], [qcase("alpha", "qualify")], EvalSettings())
    sets = await repo._pool.fetch("SELECT id::text AS id FROM agents.test_set WHERE agent_id = $1::uuid", v["agent_id"])
    assert len(sets) == 1 and len(await repo.list_eval_runs(sets[0]["id"])) == 2


async def test_holdout_opens_are_recorded_in_the_database_and_enforced(repo):
    v, client, ev = await setup(repo, {"alpha": [decide("qualify")] * 3})
    cases = [qcase("alpha", "qualify", split="holdout")]
    with pytest.raises(HoldoutProtectionError):
        await ev.run(v["id"], cases, EvalSettings(split="holdout"))
    assert not await repo._pool.fetchval("SELECT count(*) FROM agents.eval_run")
    first = await ev.run(v["id"], cases, EvalSettings(split="holdout", allow_holdout=True))
    er = await repo.get_eval_run(first.eval_run_id)
    assert er["summary"]["holdout_open"] is True and er["summary"]["holdout_open_number"] == 1
    with pytest.raises(HoldoutProtectionError, match="already opened"):
        await ev.run(v["id"], cases, EvalSettings(split="holdout", allow_holdout=True))
    second = await ev.run(v["id"], cases, EvalSettings(split="holdout", allow_holdout=True, reopen_holdout=True))
    assert (await repo.get_eval_run(second.eval_run_id))["summary"]["holdout_open_number"] == 2


async def test_eval_runs_are_tenant_scoped(repo, other_repo):
    v, client, ev = await setup(repo, {"alpha": [decide("qualify")]})
    out = await ev.run(v["id"], [qcase("alpha", "qualify")], EvalSettings())
    with pytest.raises(NotFoundError):
        await other_repo.get_eval_run(out.eval_run_id)
    assert await other_repo.find_test_set(v["agent_id"], "anything") is None
    assert await other_repo.list_eval_results(out.eval_run_id) == []


async def test_create_eval_run_accepts_an_initial_summary(repo):
    v = await repo.import_definition(TOY_QUALIFIER)
    ts = await repo.create_test_set(v["agent_id"], name="t")
    er = await repo.create_eval_run(v["id"], ts["id"], summary={"holdout_open": True})
    assert er["summary"] == {"holdout_open": True} and (await repo.create_eval_run(v["id"], ts["id"]))["summary"] == {}
