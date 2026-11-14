"""The evaluation runner end to end: EvalRunner + AgentRunner + the REAL CEL engine + a scripted model on the in-memory repository
(``test_eval_runner_pg.py`` repeats the store-facing scenarios on PostgreSQL). No real model, no customer data."""
import asyncio

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.definition import definition_from_dict  # noqa: E402
from app.agent_builder.evaluation.cases import EvalCase, case_from_record  # noqa: E402
from app.agent_builder.evaluation.runner import (  # noqa: E402
    EvalRunner, EvalSettings, EvalSetupError, HoldoutProtectionError, estimate_eval, render_estimate, report_from_store,
)
from app.agent_builder.runner import error_turn  # noqa: E402
from tests.agent_builder.eval_data import estimate, qualifier_case, quote_case, raw_run  # noqa: E402
from tests.agent_builder.eval_support import TOY_QUALIFIER, TOY_QUOTE, decide, quote_turn, world  # noqa: E402


def qcase(case_id, label, **kw) -> EvalCase:
    return case_from_record(qualifier_case(case_id, label, **kw), "qualifier")


def zcase(case_id, estimates, **kw) -> EvalCase:
    return case_from_record(quote_case(case_id, estimates, **kw), "quote")


async def run_eval(repo, vid, runner, cases, **settings):
    return await EvalRunner(repo, runner, now=lambda: "2026-01-01T00:00:00Z").run(vid, cases, EvalSettings(**settings))


# ------------------------------------------------------------------ basic flow
async def test_qualifier_eval_scores_stores_and_reports_with_repeats():
    repo, vid, client, runner = world(TOY_QUALIFIER, {
        "alpha": [decide("qualify"), decide("qualify")],
        "bravo": [decide("qualify"), decide("disqualify")],  # first run is a hard reversal
        "charlie": [decide("needs_review"), decide("needs_review")]})
    cases = [qcase("alpha", "qualify", tags=["qualify", "eml"]), qcase("bravo", "disqualify", tags=["disqualify", "eml"]), qcase("charlie", "qualify", tags=["qualify", "pdf"])]
    out = await run_eval(repo, vid, runner, cases, repeats=2, concurrency=3)

    assert out.status == "completed" and len(out.rows) == 6 and not out.skipped
    q = out.report["summary"]["qualifier"]
    assert q["runs"] == 6 and q["cases"] == 3
    assert q["metrics"]["decision_match"]["mean"] == round(3 / 6, 4)  # alpha x2 + bravo's second run
    assert q["metrics"]["hard_reversal"]["mean"] == round(1 / 6, 4) and q["metrics"]["review_outcome"]["mean"] == round(2 / 6, 4)
    assert q["critical_pass_rate"] == q["metrics"]["decision_match"]["mean"]
    assert out.report["failure_classes"] == {"hard_reversal": 1, "review_outcome": 2}
    assert out.report["by_tag"]["qualifier"]["eml"]["runs"] == 4 and out.report["by_tag"]["qualifier"]["pdf"]["critical_pass_rate"] == 0.0
    # bravo changed its mind between repeats: that is the noise floor
    assert out.report["stability"]["qualifier"]["decision_unstable_case_rate"] == round(1 / 3, 3)
    assert out.report["cost"]["tokens_total"] == 6 * 120 and out.report["cost"]["mean_tokens_per_run"] == 120

    # stored: test set + cases, the eval run, one eval_result per (case, repeat) with the full run reference
    (ts,) = repo.test_sets.values()
    assert {c["name"] for c in repo.test_cases.values()} == {"alpha", "bravo", "charlie"} and ts["name"].startswith("toy-qualifier@")
    (er,) = repo.eval_runs.values()
    assert er["status"] == "completed" and er["repeat_n"] == 2 and er["summary"]["summary"]["qualifier"]["runs"] == 6 and er["summary"]["holdout_open"] is False
    assert len(repo.eval_results) == 6 and all(r["run_id"] in repo.runs for r in repo.eval_results)
    assert {(r["repeat_index"]) for r in repo.eval_results} == {0, 1}
    assert sorted(r["passed"] for r in repo.eval_results) == [False, False, False, True, True, True]
    assert all(row.run_id and row.eval_result_id for row in out.rows)
    assert all(repo.runs[r["run_id"]]["correlation_id"] == f"eval-{er['id']}" for r in repo.eval_results)


async def test_validator_repair_and_new_construction_review_are_visible_in_the_scores():
    repo, vid, client, runner = world(TOY_QUALIFIER, {
        "alpha": [decide("qualify", project_type="new_construction"), decide("disqualify", project_type="new_construction")],  # repaired by the validator
        "bravo": [decide("qualify", project_type="new_construction"), decide("qualify", project_type="new_construction")]})  # never fixed -> review
    out = await run_eval(repo, vid, runner, [qcase("alpha", "disqualify"), qcase("bravo", "disqualify")], concurrency=1)
    rows = {r.case_id: r for r in out.rows}
    assert rows["alpha"].status == "succeeded" and rows["alpha"].critical is True
    assert rows["bravo"].status == "review" and rows["bravo"].critical is False and rows["bravo"].failures == ["review_outcome"]
    assert rows["bravo"].signature["decision"] == "needs_review"


async def test_quote_eval_with_exact_lines_arithmetic_and_variants():
    good = [("WG_TEST_LH", 2.0, 100.0), ("WG_TEST_RH", 2.0, 100.0)]
    repo, vid, client, runner = world(TOY_QUOTE, {
        "alpha": [quote_turn(good)],
        "bravo": [quote_turn([("WG_TEST_LH", 3.0, 100.0)])],           # wrong quantity, missing line
        "charlie": [quote_turn(good, total=1.0)]}, validators=False)  # arithmetic broken
    exp = [estimate([("WG_TEST_LH", 2, 100.0), ("WG_TEST_RH", 2, 100.0)])]
    out = await run_eval(repo, vid, runner, [zcase("alpha", exp, tags=["multi"]), zcase("bravo", exp), zcase("charlie", exp)])
    rows = {r.case_id: r for r in out.rows}
    assert rows["alpha"].critical is True and rows["bravo"].critical is False and rows["charlie"].critical is False
    assert {"missing_item", "wrong_quantity"} <= set(rows["bravo"].failures) and rows["charlie"].failures == ["arithmetic"]
    assert out.report["summary"]["quote"]["critical_pass_rate"] == round(1 / 3, 4)


async def test_price_agnostic_quote_scoring_ignores_prices():
    repo, vid, client, runner = world(TOY_QUOTE, {"alpha": [quote_turn([("A", 1.0, 999.0)])]}, validators=False)
    exp = [estimate([("A", 1, 10.0)])]
    strict = await run_eval(repo, vid, runner, [zcase("alpha", exp)])
    assert strict.rows[0].metrics["price_match_rate"] == 0.0
    repo2, vid2, _c, runner2 = world(TOY_QUOTE, {"alpha": [quote_turn([("A", 1.0, 999.0)])]}, validators=False)
    agn = await run_eval(repo2, vid2, runner2, [zcase("alpha", exp)], price_agnostic=True)
    assert "price_match_rate" not in agn.rows[0].metrics and agn.rows[0].critical is True


async def test_raw_reference_scores_are_reported_alongside_accepted():
    items = [{"item": "Governor", "category": "governors", "catalog_ref": "WG_OL35_*"}]
    repo, vid, _c, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify", items=items)]})
    c = qcase("alpha", "qualify", raw=[raw_run("needs_review"), raw_run("qualify", items=items)])
    out = await run_eval(repo, vid, runner, [c])
    r = out.rows[0]
    assert r.raw_metrics["decision_match"] is True and r.raw_metrics["matched_items_f1"] == 1.0  # against the LATEST raw run
    assert out.report["summary"]["qualifier"]["vs_raw"]["matched_items_f1"]["mean"] == 1.0


# ------------------------------------------------------- repeats, settings, caps
async def test_temperature_and_seed_overrides_are_applied_recorded_and_leave_the_stored_version_alone():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")] * 3})
    stored_before = repo.versions[vid]["definition"]["model"]["params"].copy()
    await run_eval(repo, vid, runner, [qcase("alpha", "qualify")], repeats=3, temperature=0.0, seed=100, vary_seed=True, concurrency=1)
    assert sorted((r.temperature, r.seed) for _k, r in client.requests) == [(0.0, 100), (0.0, 101), (0.0, 102)]
    assert sorted(run["input_refs"]["model_params"]["seed"] for run in repo.runs.values()) == [100, 101, 102]
    assert all(run["input_refs"]["model_params"]["temperature"] == 0.0 for run in repo.runs.values())
    assert repo.versions[vid]["definition"]["model"]["params"] == stored_before and stored_before["temperature"] == 0.7


async def test_fixed_seed_is_the_same_for_all_repeats_and_no_override_keeps_the_definition():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")] * 2})
    await run_eval(repo, vid, runner, [qcase("alpha", "qualify")], repeats=2, seed=5, concurrency=1)
    assert {(r.temperature, r.seed) for _k, r in client.requests} == {(0.7, 5)}
    repo2, vid2, client2, runner2 = world(TOY_QUALIFIER, {"alpha": [decide("qualify")]})
    await run_eval(repo2, vid2, runner2, [qcase("alpha", "qualify")])
    assert [(r.temperature, r.seed) for _k, r in client2.requests] == [(0.7, None)]


async def test_per_run_token_cap_ends_a_run_as_review():
    bad = decide("qualify", project_type="new_construction")  # fails the validator, so the loop wants another call
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [bad, decide("disqualify", project_type="new_construction")]})
    out = await run_eval(repo, vid, runner, [qcase("alpha", "disqualify")], max_tokens_per_run=50)
    r = out.rows[0]
    assert r.status == "review" and r.critical is False and "review_outcome" in r.failures and client.calls_by_case["alpha"] == 1
    assert repo.runs[r.run_id]["input_refs"]["model_params"]["token_budget"] == 50


async def test_per_run_cap_never_raises_a_smaller_definition_budget():
    d = {**TOY_QUALIFIER, "model": {"source": "tenant_default", "params": {"temperature": 0, "token_budget": 30, "max_tool_rounds": 3, "timeout_s": 5}}}
    repo, vid, client, runner = world(d, {"alpha": [decide("qualify", project_type="new_construction"), decide("disqualify", project_type="new_construction")]})
    out = await run_eval(repo, vid, runner, [qcase("alpha", "disqualify")], max_tokens_per_run=500)
    assert repo.runs[out.rows[0].run_id]["input_refs"]["model_params"]["token_budget"] == 30 and out.rows[0].status == "review"


async def test_evaluation_token_cap_stops_new_runs_and_reports_the_skipped():
    plans = {k: [decide("qualify")] for k in ("alpha", "bravo", "charlie", "delta")}
    repo, vid, client, runner = world(TOY_QUALIFIER, plans)
    cases = [qcase(k, "qualify") for k in plans]
    out = await run_eval(repo, vid, runner, cases, max_tokens_total=200, concurrency=1)
    assert out.cap_reached and len(out.rows) == 2 and len(out.skipped) == 2 and out.tokens_used == 240
    assert {s["case_id"] for s in out.skipped} == {"charlie", "delta"} and all("cap" in s["reason"] for s in out.skipped)
    assert any("cap reached" in n for n in out.report["meta"]["notes"])
    (er,) = repo.eval_runs.values()
    assert er["summary"]["cap_reached"] is True and er["summary"]["skipped"] == 2 and len(repo.eval_results) == 2


async def test_repeat_major_order_keeps_coverage_when_the_cap_hits():
    plans = {k: [decide("qualify")] * 2 for k in ("alpha", "bravo")}
    repo, vid, client, runner = world(TOY_QUALIFIER, plans)
    out = await run_eval(repo, vid, runner, [qcase("alpha", "qualify"), qcase("bravo", "qualify")], repeats=2, max_tokens_total=200, concurrency=1)
    assert sorted((r.case_id, r.repeat) for r in out.rows) == [("alpha", 0), ("bravo", 0)]  # both cases once, no case twice


async def test_concurrency_is_bounded():
    state = {"now": 0, "peak": 0}

    def slow(request):
        state["now"] += 1
        state["peak"] = max(state["peak"], state["now"])
        entry = decide("qualify")
        entry["delay_s"] = 0.02
        return entry

    class Counting:
        def __init__(self, inner):
            self.inner = inner

        async def complete(self, request):
            try:
                return await self.inner.complete(request)
            finally:
                state["now"] -= 1

    plans = {k: [slow] for k in ("alpha", "bravo", "charlie", "delta", "echo")}
    repo, vid, client, runner = world(TOY_QUALIFIER, plans)
    runner._client_factory = lambda _r: Counting(client)
    out = await run_eval(repo, vid, runner, [qcase(k, "qualify") for k in plans], concurrency=2)
    assert len(out.rows) == 5 and state["peak"] == 2


# ---------------------------------------------------------- failure isolation
async def test_a_failing_case_never_aborts_the_evaluation():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")], "bravo": [error_turn("model down")], "charlie": [decide("disqualify")]})
    out = await run_eval(repo, vid, runner, [qcase("alpha", "qualify"), qcase("bravo", "qualify"), qcase("charlie", "disqualify")])
    rows = {r.case_id: r for r in out.rows}
    assert out.status == "completed" and rows["alpha"].critical is True and rows["charlie"].critical is True
    b = rows["bravo"]
    assert b.status == "failed" and b.critical is False and b.failures == ["runner_failure"] and "model down" in b.error and b.run_id
    assert out.report["summary"]["qualifier"]["failed_rate"] == round(1 / 3, 4) and out.report["failure_classes"] == {"runner_failure": 1}
    assert len(repo.eval_results) == 3  # the failure is a stored result too


async def test_input_preparation_error_and_runner_crash_are_isolated():
    def prepare(inputs):
        if "bravo" in str(inputs):
            raise OSError("disk gone")
        from app.agent_builder.evaluation.dev_inputs import prepare_inputs

        return prepare_inputs(inputs)

    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")], "bravo": [decide("qualify")]})
    out = await EvalRunner(repo, runner, prepare=prepare).run(vid, [qcase("alpha", "qualify"), qcase("bravo", "qualify")], EvalSettings())
    rows = {r.case_id: r for r in out.rows}
    assert rows["alpha"].critical is True and rows["bravo"].status == "failed" and "OSError: disk gone" in rows["bravo"].error and rows["bravo"].run_id is None
    assert client.calls_by_case["bravo"] == 0


async def test_unparseable_agent_wiring_is_a_failed_run_not_a_crash():
    bad = {**TOY_QUALIFIER, "tools": ["submit_output", "http_connector"]}  # not implemented by the runner
    repo, vid, client, runner = world(bad, {"alpha": [decide("qualify")]})
    out = await run_eval(repo, vid, runner, [qcase("alpha", "qualify")])
    assert out.rows[0].status == "failed" and "unsupported_tool" in out.rows[0].error and client.calls_by_case["alpha"] == 0


async def test_a_store_failure_for_one_result_is_counted_and_the_rest_survive():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")], "bravo": [decide("qualify")]})
    repo.fail_store_for = {"bravo"}
    out = await run_eval(repo, vid, runner, [qcase("alpha", "qualify"), qcase("bravo", "qualify")])
    assert len(out.rows) == 2 and len(repo.eval_results) == 1
    assert next(r for r in out.rows if r.case_id == "bravo").eval_result_id is None
    (er,) = repo.eval_runs.values()
    assert er["status"] == "completed" and er["summary"]["store_errors"] == 1 and any("could not be stored" in n for n in out.report["meta"]["notes"])


async def test_unreadable_inputs_are_recorded_on_the_row(tmp_path):
    from tests.agent_builder.test_eval_cases_harvest import make_eml, make_pdf

    p = tmp_path / "rfq.eml"
    p.write_bytes(make_eml(attachments=[("scan.pdf", "application/pdf", make_pdf([""]))]))
    rec = qualifier_case("alpha", "qualify")
    rec["inputs"] = {"files": [str(p)], "text": "alpha enquiry"}
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")]})
    out = await run_eval(repo, vid, runner, [case_from_record(rec, "qualifier")])
    assert out.rows[0].unreadable_inputs == [{"doc_id": "email-att1", "name": "scan.pdf", "reason": "needs_ocr"}]
    assert "Unreadable attachments" in str(client.requests[0][1].messages[1]["content"])
    assert out.report["cases"][0]["unreadable_inputs"] == out.rows[0].unreadable_inputs


# ------------------------------------------------------------ holdout protection
async def test_dev_split_never_touches_the_holdout_even_when_cases_include_it():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")], "bravo": [decide("qualify")]})
    out = await run_eval(repo, vid, runner, [qcase("alpha", "qualify"), qcase("bravo", "qualify", split="holdout")], split="dev")
    assert [r.case_id for r in out.rows] == ["alpha"] and client.calls_by_case["bravo"] == 0
    assert repo.eval_runs and not list(repo.eval_runs.values())[0]["summary"]["holdout_open"]


async def test_holdout_needs_allow_holdout_and_nothing_is_stored_or_run_without_it():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")]})
    with pytest.raises(HoldoutProtectionError, match="allow_holdout"):
        await run_eval(repo, vid, runner, [qcase("alpha", "qualify", split="holdout")], split="holdout")
    with pytest.raises(HoldoutProtectionError):  # split=None would include holdout cases too
        await run_eval(repo, vid, runner, [qcase("alpha", "qualify", split="holdout")], split=None)
    assert not repo.eval_runs and client.calls_by_case["alpha"] == 0 and not repo.runs


async def test_holdout_is_opened_once_and_every_open_is_recorded():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")] * 3})
    cases = [qcase("alpha", "qualify", split="holdout")]
    first = await run_eval(repo, vid, runner, cases, split="holdout", allow_holdout=True)
    assert first.status == "completed" and first.eval_run_id
    er = repo.eval_runs[first.eval_run_id]
    assert er["summary"]["holdout_open"] is True and er["summary"]["holdout_open_number"] == 1 and er["summary"]["settings"]["split"] == "holdout"
    with pytest.raises(HoldoutProtectionError, match="already opened 1 time"):
        await run_eval(repo, vid, runner, cases, split="holdout", allow_holdout=True)
    again = await run_eval(repo, vid, runner, cases, split="holdout", allow_holdout=True, reopen_holdout=True)
    assert repo.eval_runs[again.eval_run_id]["summary"]["holdout_open_number"] == 2
    # a dev run of the same case set is not an open
    dev = await run_eval(repo, vid, runner, [qcase("alpha", "qualify")], split="dev")
    assert repo.eval_runs[dev.eval_run_id]["summary"]["holdout_open"] is False


# --------------------------------------------------------------------- setup
async def test_setup_errors():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")]})
    with pytest.raises(EvalSetupError, match="not built yet"):
        await run_eval(repo, vid, runner, [qcase("alpha", "qualify")], mode="chain")
    with pytest.raises(EvalSetupError, match="repeats"):
        await run_eval(repo, vid, runner, [qcase("alpha", "qualify")], repeats=0)
    with pytest.raises(EvalSetupError, match="no cases"):
        await run_eval(repo, vid, runner, [qcase("alpha", "qualify", split="holdout")], split="dev")


async def test_the_same_cases_reuse_their_stored_test_set_and_changed_cases_get_a_new_one():
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")] * 2, "bravo": [decide("qualify")]})
    await run_eval(repo, vid, runner, [qcase("alpha", "qualify")])
    await run_eval(repo, vid, runner, [qcase("alpha", "qualify")])
    assert len(repo.test_sets) == 1 and len(repo.eval_runs) == 2
    await run_eval(repo, vid, runner, [qcase("alpha", "qualify"), qcase("bravo", "qualify")])
    assert len(repo.test_sets) == 2


async def test_progress_callback_and_rebuild_report_from_the_store():
    seen = []
    repo, vid, client, runner = world(TOY_QUALIFIER, {"alpha": [decide("qualify")], "bravo": [decide("disqualify")]})
    ev = EvalRunner(repo, runner, progress=lambda done, total, row: seen.append((done, total, row.case_id)))
    out = await ev.run(vid, [qcase("alpha", "qualify", tags=["t1"]), qcase("bravo", "qualify", tags=["t2"])], EvalSettings(concurrency=1))
    assert [s[:2] for s in seen] == [(1, 2), (2, 2)]
    rebuilt = await report_from_store(repo, out.eval_run_id, generated_at="x")
    for key in ("summary", "by_tag", "failure_classes", "cost"):
        assert rebuilt[key] == out.report[key]
    assert rebuilt["meta"]["eval_run_id"] == out.eval_run_id and rebuilt["meta"]["agent"] == "toy-qualifier"
    assert [c["case_id"] for c in rebuilt["cases"]] == ["alpha", "bravo"]


# ------------------------------------------------------------------ estimate
def test_estimate_is_a_dry_run_with_low_typical_high_and_cap_warning():
    d = definition_from_dict(TOY_QUALIFIER)
    cases = [qcase(f"c{i}", "qualify") for i in range(4)]
    est = estimate_eval(d, cases, EvalSettings(repeats=3, max_tokens_total=10_000_000), input_chars={"c0": 100_000})
    assert est["runs"] == 12 and est["tokens_total"]["low"] < est["tokens_total"]["typical"] < est["tokens_total"]["high"]
    assert est["calls_per_run"] == {"low": 2, "typical": 5, "high": 3 + 1 + 2} and est["within_cap"] == {"low": True, "typical": True, "high": True}
    assert est["tokens_per_run"]["typical"] * est["runs"] <= est["tokens_total"]["typical"] + est["runs"]
    big = estimate_eval(d, cases, EvalSettings(repeats=3, max_tokens_total=1000))
    assert big["within_cap"]["low"] is False and big["warnings"] and "WARNING" in render_estimate(big)
    flat = estimate_eval(d, cases, EvalSettings(repeats=2), tokens_per_run=32_000)
    assert flat["tokens_total"] == {"low": 256_000, "typical": 256_000, "high": 256_000} and "flat figure" in flat["basis"]
    obs = estimate_eval(d, cases, EvalSettings(repeats=1), observed_per_run=10_000.0)
    assert obs["tokens_total"]["typical"] == 40_000 and "observed" in obs["basis"]


def test_estimate_respects_the_definition_token_budget_and_prints():
    raw = {**TOY_QUALIFIER, "model": {"source": "tenant_default", "params": {"temperature": 0, "token_budget": 5000, "max_tool_rounds": 6, "timeout_s": 5}}}
    est = estimate_eval(definition_from_dict(raw), [qcase("c", "qualify")], EvalSettings())
    assert est["tokens_per_run"]["high"] <= 5000 + 450
    text = render_estimate(est)
    assert "per run" in text and "total" in text and "1 cases x 1 repeats" in text
