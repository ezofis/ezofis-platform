"""Report snapshots (golden files), compare, baseline mode on synthetic cases, harvest splits and the CLI."""
import json
import os
import subprocess
import sys

import pytest

from app.agent_builder.evaluation import harvest as H
from app.agent_builder.evaluation.baseline import run_baseline
from app.agent_builder.evaluation.cases import case_from_record, load_cases
from app.agent_builder.evaluation.cli import main
from app.agent_builder.evaluation.report import build_report, compare_reports, render_compare_markdown, render_markdown
from app.agent_builder.evaluation.rows import ResultRow
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.eval_data import estimate, qualifier_case, quote_case, raw_run, write_cases
from tests.agent_builder.eval_support import TOY_QUALIFIER

GOLDEN = os.path.join(os.path.dirname(__file__), "golden")
AT = "2026-01-01T00:00:00Z"


def golden(name: str, text: str) -> None:
    path = os.path.join(GOLDEN, name)
    if os.environ.get("UPDATE_GOLDEN"):
        os.makedirs(GOLDEN, exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
    with open(path, encoding="utf-8") as fh:
        assert fh.read() == text, f"{name} differs from the golden file (UPDATE_GOLDEN=1 to refresh after review)"


def qrow(case, repeat, decision, expected, tags, tokens=1000, status="succeeded"):
    c = case_from_record(qualifier_case(case, expected, tags=tags), "qualifier")
    from app.agent_builder.evaluation.rows import score_outcome

    r = score_outcome(c, status=status, output={"decision": decision, "project_type": "modernization"} if status == "succeeded" else None)
    r.repeat, r.tokens_in, r.tokens_out, r.latency_ms, r.run_id = repeat, tokens, 100, 2000 + repeat, f"run-{case}-{repeat}"
    return r


def zrow(case, lines, expected_lines, tags=(), total=None):
    from app.agent_builder.evaluation.rows import score_outcome

    c = case_from_record(quote_case(case, [estimate(expected_lines)], tags=list(tags)), "quote")
    sub = sum(q * p for _c, q, p in lines)
    out = {"line_items": [{"product_code": k, "qty": q, "unit_price": p} for k, q, p in lines], "subtotal": sub, "hst": round(sub * 0.13, 2),
           "total": round(sub * 1.13, 2) if total is None else total}
    r = score_outcome(c, status="succeeded", output=out)
    r.tokens_in, r.tokens_out, r.latency_ms = 5000, 500, 9000
    return r


def qual_report(good: bool = True):
    rows = [qrow("a", 0, "qualify", "qualify", ["qualify", "eml"]), qrow("a", 1, "qualify" if good else "needs_review", "qualify", ["qualify", "eml"]),
            qrow("b", 0, "qualify" if not good else "disqualify", "disqualify", ["disqualify", "pdf"]), qrow("c", 0, "disqualify", "qualify", ["qualify", "pdf"])]
    return build_report(rows, meta={"agent": "toy", "version": 1, "case_set": "synthetic", "split": "dev", "repeats": 2, "mode": "candidate"}, generated_at=AT)


def test_qualifier_report_snapshot():
    r = qual_report()
    assert r["summary"]["qualifier"]["critical_pass_rate"] == 0.75 and r["failure_classes"] == {"hard_reversal": 1}
    golden("eval_report_qualifier.md", render_markdown(r))


def test_quote_report_snapshot():
    rows = [zrow("z1", [("A", 2, 10.0)], [("A", 2, 10.0)], ["multi"]), zrow("z2", [("A", 3, 10.0), ("X", 1, 5.0)], [("A", 2, 10.0)]),
            zrow("z3", [("A", 2, 10.0)], [("A", 2, 10.0)], total=1.0)]
    r = build_report(rows, meta={"agent": "toy-quote", "version": 3, "case_set": "synthetic", "split": "dev", "repeats": 1}, generated_at=AT)
    assert r["summary"]["quote"]["critical_pass_rate"] == round(1 / 3, 4)
    assert set(r["failure_classes"]) == {"arithmetic", "extra_item", "wrong_quantity"}
    golden("eval_report_quote.md", render_markdown(r))


def test_compare_two_reports_with_deltas_and_snapshot():
    base, cand = qual_report(good=False), qual_report(good=True)
    cmp = compare_reports(base, cand, base_label="old", cand_label="new")
    k = cmp["kinds"]["qualifier"]
    assert k["critical_pass_rate"]["baseline"] == 0.25 and k["critical_pass_rate"]["candidate"] == 0.75 and k["critical_pass_rate"]["delta"] == 0.5
    assert [c["case_id"] for c in k["cases"]["improved"]] == ["a", "b"] and k["cases"]["regressed"] == []
    assert k["metrics"]["review_outcome"]["delta"] < 0 and cmp["cost"]["mean_tokens_per_run"]["ratio"] == 1.0
    assert cmp["failure_classes"]["hard_reversal"] == {"baseline": 2, "candidate": 1}
    md = render_compare_markdown(cmp)
    assert "better" in md
    golden("eval_compare.md", md)


def test_compare_notes_a_kind_missing_on_one_side():
    z = build_report([zrow("z1", [("A", 1, 1.0)], [("A", 1, 1.0)])], meta={})
    cmp = compare_reports(qual_report(), z)
    assert cmp["kinds"]["quote"]["missing_in"] == "baseline" and cmp["kinds"]["qualifier"]["missing_in"] == "candidate"


# ------------------------------------------------------------------ baseline
def baseline_cases():
    cs = [qualifier_case("a", "qualify", raw=[raw_run("qualify", started="t1"), raw_run("qualify", started="t2"), raw_run("needs_review", started="t3")]),
          qualifier_case("b", "disqualify", raw=[raw_run("disqualify", started="t1"), raw_run("qualify", started="t2")]),
          qualifier_case("c", "qualify", raw=[raw_run("needs_review")]),
          qualifier_case("d", None, raw=[raw_run("qualify")]), qualifier_case("e", "qualify")]
    return [case_from_record(c, "qualifier") for c in cs]


def test_baseline_scores_raw_runs_against_labels_with_noise_floor():
    r = run_baseline(baseline_cases(), generated_at=AT)
    q = r["summary"]["qualifier"]
    assert q["runs"] == 6 and q["cases"] == 3 and q["metrics"]["decision_match"]["mean"] == 0.5
    assert q["metrics"]["hard_reversal"]["mean"] == round(1 / 6, 4) and q["metrics"]["review_outcome"]["mean"] == round(2 / 6, 4)
    ex = r["extra"]
    assert ex["skipped_cases"] == {"no_accepted_label": 1, "no_raw_runs": 1}
    assert ex["qualifier_exact_runs"] == {"matched": 3, "of": 6} and ex["qualifier_latest_run_per_case"]["decision_match"] == 0
    assert r["stability"]["qualifier"]["cases_with_repeats"] == 2 and r["stability"]["qualifier"]["decision_unstable_case_rate"] == 1.0
    assert r["meta"]["mode"] == "baseline" and r["cost"]["tokens_total"] == 0


def test_baseline_scores_recorded_quote_runs_price_agnostic():
    raw = [{"started_at": "t", "result": {"line_items": [{"product_code": "A_LH", "qty": 2, "unit_price": 1.0}], "freight_estimate": 0}}]
    c = case_from_record(quote_case("z", [estimate([("A_L", 2, 99.0)])], raw=raw), "quote")
    r = run_baseline([c], price_agnostic=True)
    assert r["summary"]["quote"]["critical_pass_rate"] == 1.0 and "price_match_rate" not in r["summary"]["quote"]["metrics"]


# ------------------------------------------------------------------ harvest splits
def test_stratified_splits_are_deterministic_cover_every_stratum_and_stay_put():
    strata = {f"a{i}": "qualify|eml" for i in range(10)} | {f"b{i}": "disqualify|pdf" for i in range(10)} | {"solo": "x"}
    s1 = H.assign_splits(strata, 0.3, seed=42)
    assert s1 == H.assign_splits(strata, 0.3, seed=42) and s1 != H.assign_splits(strata, 0.3, seed=43)
    assert sum(1 for k, v in s1.items() if k.startswith("a") and v == "holdout") == 3 and sum(1 for k, v in s1.items() if k.startswith("b") and v == "holdout") == 3
    assert s1["solo"] == "dev"
    grown = H.assign_splits({**strata, "new": "qualify|eml"}, 0.3, seed=42, existing=s1)
    assert all(grown[k] == v for k, v in s1.items()) and "new" in grown
    flipped = {k: ("dev" if v == "holdout" else "holdout") for k, v in s1.items()}
    assert H.assign_splits(strata, 0.3, 42, existing=flipped) == flipped
    assert H.assign_splits(strata, 0.3, 42, existing=flipped, reassign=True) == s1


def test_harvest_records_splits_in_the_manifest_and_keeps_them(tmp_path):
    root = tmp_path / "src"
    enq = root / "FTL DISTRIBUTION SAMPLES" / "INCOMING ENQUIRY (RFP EMAIL)" / "QUALIFY"
    enq.mkdir(parents=True)
    for i in range(10):
        (enq / f"f{i}.eml").write_text("x")
    out = str(tmp_path / "cases")
    m = H.harvest(str(root), out, holdout_fraction=0.3, seed=42)
    assert list(m["splits"].values()).count("holdout") == 3 and m["split_settings"]["seed"] == 42
    assert {c.case_id: c.split for c in load_cases(out)} == m["splits"]
    again = H.harvest(str(root), out, holdout_fraction=0.9, seed=1)  # settings changed, assignment kept
    assert again["splits"] == m["splits"]
    assert H.harvest(str(root), out, holdout_fraction=0.9, seed=1, reassign=True)["splits"] != m["splits"]


# ------------------------------------------------------------------------ CLI
@pytest.fixture
def cases_dir(tmp_path):
    d = write_cases(str(tmp_path / "cases"), baseline_cases()[:3] and [json.loads(json.dumps(c)) for c in [
        qualifier_case("alpha", "qualify", raw=[raw_run("qualify"), raw_run("needs_review")]), qualifier_case("bravo", "disqualify", raw=[raw_run("qualify")]),
        qualifier_case("hold", "qualify", split="holdout")]])
    return d


@pytest.fixture
def definition_file(tmp_path):
    p = tmp_path / "def.json"
    p.write_text(json.dumps(TOY_QUALIFIER))
    return str(p)


def test_cli_baseline_writes_reports(cases_dir, tmp_path, capsys):
    out = str(tmp_path / "out")
    assert main(["baseline", "--cases", cases_dir, "--split", "dev", "--out", out]) == 0
    text = capsys.readouterr().out
    assert "qualifier exact match with the label: 1 of 3" in text and os.path.exists(os.path.join(out, "report.json")) and os.path.exists(os.path.join(out, "report.md"))
    assert json.load(open(os.path.join(out, "report.json")))["meta"]["mode"] == "baseline"


def test_cli_compare_and_report(tmp_path, capsys):
    paths = {}
    for name, rep in (("base", qual_report(False)), ("cand", qual_report(True))):
        paths[name] = str(tmp_path / f"{name}.json")
        json.dump(rep, open(paths[name], "w"))
    out = str(tmp_path / "cmp")
    assert main(["compare", paths["base"], paths["cand"], "--candidate-label", "new", "--out", out]) == 0
    assert "Comparison: new vs baseline" in capsys.readouterr().out and os.path.exists(os.path.join(out, "compare.json"))
    assert main(["report", "--from", paths["cand"]]) == 0 and "# Evaluation report" in capsys.readouterr().out
    assert main(["report"]) == 2


def test_cli_estimate_and_dry_run_need_no_database(cases_dir, definition_file, capsys):
    assert main(["estimate", "--cases", cases_dir, "--definition", definition_file, "--repeats", "3"]) == 0
    assert "2 cases x 3 repeats = 6 runs" in capsys.readouterr().out
    assert main(["run", "--cases", cases_dir, "--definition", definition_file, "--tenant", "t", "--dry-run"]) == 0
    assert "Estimate" in capsys.readouterr().out


def test_cli_run_refuses_without_yes_and_guards_the_holdout(cases_dir, definition_file, capsys):
    assert main(["run", "--cases", cases_dir, "--definition", definition_file, "--tenant", "t"]) == 2
    assert "--yes" in capsys.readouterr().err
    for split in ("holdout", "all"):
        assert main(["run", "--cases", cases_dir, "--definition", definition_file, "--tenant", "t", "--split", split, "--yes"]) == 3
        assert "--allow-holdout" in capsys.readouterr().err
    assert main(["run", "--cases", cases_dir, "--tenant", "t"]) == 2


def test_cli_missing_cases_dir_is_an_error(tmp_path, capsys):
    assert main(["baseline", "--cases", str(tmp_path / "nope")]) == 2
    assert "not found" in capsys.readouterr().err


def test_module_entry_point(cases_dir):
    cwd = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    r = subprocess.run([sys.executable, "-m", "app.agent_builder.evaluation", "baseline", "--cases", cases_dir, "--split", "dev"], cwd=cwd, capture_output=True, text=True)
    assert r.returncode == 0 and "qualifier" in r.stdout


@needs_db
def test_cli_run_with_fake_script_stores_rows_and_opens_holdout_once(cases_dir, definition_file, tmp_path, capsys):
    url = os.environ["AGENT_BUILDER_TEST_DATABASE_URL"]
    import asyncio

    import asyncpg

    async def reset():
        c = await asyncpg.connect(url)
        await c.execute("DROP SCHEMA IF EXISTS agents CASCADE")
        await c.close()

    asyncio.run(reset())
    turn = lambda d: {"tool_calls": [{"name": "submit_output", "arguments": {"output": {"decision": d, "project_type": "modernization"}}}]}  # noqa: E731
    script = tmp_path / "script.json"
    script.write_text(json.dumps({"alpha": [turn("qualify")] * 2, "bravo": [turn("qualify")] * 2, "hold": [turn("qualify")] * 4}))
    base = ["run", "--cases", cases_dir, "--definition", definition_file, "--tenant", "cli", "--database-url", url, "--fake-script", str(script), "--yes", "--repeats", "2"]
    out = str(tmp_path / "out")
    assert main(base + ["--out", out]) == 0
    text = capsys.readouterr().out
    assert "qualifier: 4 runs over 2 cases" in text
    rep = json.load(open(os.path.join(out, "report.json")))
    assert rep["summary"]["qualifier"]["metrics"]["hard_reversal"]["mean"] == 0.5 and rep["meta"]["settings"]["max_tokens_total"] == 30_000_000
    hb = base + ["--split", "holdout", "--allow-holdout", "--out", str(tmp_path / "h")]
    assert main(hb) == 0
    capsys.readouterr()
    assert main(hb) == 3 and "already opened" in capsys.readouterr().err
    assert main(hb + ["--reopen-holdout"]) == 0
