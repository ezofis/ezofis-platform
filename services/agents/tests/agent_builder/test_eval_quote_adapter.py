"""Scorer adapter for the generic ftl-quote output (SCORING.md v2), synthetic fixtures only (no customer data, no model, no network)."""
import json

import pytest

from app.agent_builder.evaluation import quote_adapter as qa
from app.agent_builder.evaluation import split as sp

BOOK = "code,description,category,price_cad,aliases\nA_OP,operator,door_operator,5000.00,\nA_CL,clutch,clutch,1000.00,\"OLD_CL, CL_ALT\"\nGOV,governor,governor,2000.00,\nNOPRICE,x,other,,\n"
FREIGHT = "place,kind,zone,rate_cad,note\ngta,zone,gta,375.00,\nwithin_150km,zone,within_150km,450.00,\n"


def _line(code, qty, price, cat):
    return {"code": code, "qty": qty, "unit_price": price, "category": cat}


def _quote(variant, lines, freight=375.0, status="generated", **over):
    sub = round(sum(l["qty"] * l["unit_price"] for l in lines), 2)
    hst = round((sub + freight) * 0.13 + 1e-9, 2)
    q = {"variant": variant, "status": status, "lines": lines, "freight": freight, "subtotal": sub, "hst": hst, "total": round(sub + freight + hst, 2), "discount": 0}
    q.update(over)
    return q


def _output(quotes, holds=(), ship="gta", outcome="QUOTED"):
    return {"outcome": outcome, "quotes": quotes, "ship_to_place": ship, "hold_items": [{"item": h, "reason": "r", "level": "HOLD"} for h in holds]}


GOOD1 = [_line("A_OP", 1, 5000.0, "door_operator"), _line("A_CL", 1, 1000.0, "clutch")]


def _cfg():
    from pathlib import Path

    return qa.ScoringConfig.load(str(Path(qa.__file__).parent / "benchmarks" / "ftl-quote" / "quote-scoring.json"))


def _ft(tmp_path):
    cfg = _cfg()
    ft = qa.FreightTable.load(str(tmp_path / "freight.csv"))
    ft.package_category, ft.blocking = cfg.package_category, cfg.blocking
    return ft


@pytest.fixture()
def env(tmp_path):
    cases = tmp_path / "cases"
    (cases / "quote").mkdir(parents=True)
    man = {"quote": [{"case_id": f"c{i:02d}", "estimate_pdfs": 1, "needs_ocr": 0, "parsed_estimates": 1} for i in range(1, 10)]}
    (cases / "manifest.json").write_text(json.dumps(man))
    doc = sp.freeze(str(cases))
    dev = [c for c, v in doc["cases"].items() if v["split"] == "dev"]
    hold = [c for c, v in doc["cases"].items() if v["split"] == "holdout"]
    doc["excluded"] = {dev[-1]: "synthetic exclusion"}
    scored = dev[:-1]
    est = lambda n, lines, frt=None: {"estimate_number": n, "lines": lines, "freight": frt, "total": 7000.0, "discounted": False}  # noqa: E731
    labels = [{"product_code": "A_OP", "qty": 1.0, "unit_price": 5000.0}, {"product_code": "OLD_CL", "qty": 1.0, "unit_price": 900.0}]
    for cid in scored:
        rec = {"case_id": cid, "expected_accepted": {"estimates": [est("EST-1", labels), est("EST-2", labels + [{"product_code": "GOV", "qty": 1.0, "unit_price": 2000.0}])]}, "tags": []}
        (cases / "quote" / f"{cid}.json").write_text(json.dumps(rec))
    (cases / "quote" / f"{dev[-1]}.json").write_text(json.dumps({"case_id": dev[-1]}))
    for cid in hold:
        (cases / "quote" / f"{cid}.json").write_text("HOLDOUT: must never be opened")
    (cases / "split.json").write_text(json.dumps(doc))
    (tmp_path / "book.csv").write_text(BOOK)
    (tmp_path / "freight.csv").write_text(FREIGHT)
    return {"dir": tmp_path, "cases": str(cases), "scored": scored, "hold": hold, "excluded": dev[-1], "book": qa.PriceBook.load(str(tmp_path / "book.csv")), "ft": _ft(tmp_path), "case": lambda cid: json.loads((cases / "quote" / f"{cid}.json").read_text())}


def run_of(output, **kw):
    return {"output": output, "status": "succeeded", "outcome": "QUOTED", "tokens_in": 100, "tokens_out": 20, "repeat": 1, **kw}


def score(env, out, case=None, parity=None):
    return qa.score_run(env["case"](case or env["scored"][0]), run_of(out), env["book"], env["ft"], parity)


def test_perfect_run_passes_and_alias_label_matches(env):
    r = score(env, _output([_quote(1, GOOD1)]))
    assert r["gating"] == {"quote_1_present": True, "line_set_exact": True, "price_v11": True, "freight_vs_rule": True, "arithmetic": True, "critical_pass": True}
    # the label priced the clutch at 900 under an alias; the book says 1000: reported as stale, not an agent failure
    assert r["reported"]["label_stale"] == [{"code": "OLD_CL", "label": 90000, "book": 100000}]
    assert r["failure_classes"][0]["class"] == "instruction"  # Quote 2 expected by the label (variant rule) but not produced: reported, classed
    assert r["reported"]["variants"]["presence_match"] is False


def test_wrong_price_is_a_validator_gap_even_if_it_equals_the_old_label(env):
    r = score(env, _output([_quote(1, [GOOD1[0], _line("A_CL", 1, 900.0, "clutch")])]))
    assert r["gating"]["price_v11"] is False and r["gating"]["critical_pass"] is False
    assert any(f["class"] == "validator_gap" and "A_CL" in f["why"] for f in r["failure_classes"])


def test_missing_held_extra_and_quantity_classes(env):
    out = _output([_quote(1, [_line("A_OP", 2, 5000.0, "door_operator"), _line("GOV", 1, 2000.0, "governor"), _line("MADEUP", 1, 10.0, "other")])], holds=["clutch A_CL held"])
    r = score(env, out)
    cls = {f["class"] for f in r["failure_classes"]}
    assert {"instruction", "extraction", "model"} <= cls and r["gating"]["line_set_exact"] is False


def test_arithmetic_is_checked_on_every_variant(env):
    bad = _quote(2, GOOD1 + [_line("GOV", 1, 2000.0, "governor")])
    bad["hst"] = 1.0
    r = score(env, _output([_quote(1, GOOD1), bad]))
    assert r["gating"]["arithmetic"] is False and "quote_2" in r["details"]["arithmetic"]
    assert r["gating"]["critical_pass"] is False


def test_freight_is_scored_as_a_derived_value(env):
    # one operator, no governor, place in the table: the rule gives 375; a stated 450 is a failure; no place gives 0
    r = score(env, _output([_quote(1, GOOD1, freight=450.0)]))
    assert r["gating"]["freight_vs_rule"] is False
    r2 = score(env, _output([_quote(1, GOOD1, freight=0.0)], ship=""))
    assert r2["gating"]["freight_vs_rule"] is True
    r3 = score(env, _output([_quote(1, GOOD1 + [_line("GOV", 1, 2000.0, "governor")], freight=0.0)]))
    assert r3["reported"]["freight"]["rule"] == 0 and r3["gating"]["freight_vs_rule"] is True


def test_variants_follow_the_rule_and_separate_cases_keep_only_the_first_estimate(env):
    both = _output([_quote(1, GOOD1), _quote(2, GOOD1 + [_line("GOV", 1, 2000.0, "governor")])])
    r = score(env, both)
    assert r["reported"]["variants"]["presence_match"] is True and r["reported"]["variants"]["q2_line_set_exact"] is True
    sep = env["case"](env["scored"][0])
    sep["variant_rule"] = "separate"
    r2 = qa.score_run(sep, run_of(_output([_quote(1, GOOD1)])), env["book"], env["ft"], None)
    assert r2["reported"]["variants"]["expected"] == [] and r2["reported"]["variants"]["presence_match"] is True


def test_no_quote_is_a_failed_run_never_skipped(env):
    r = qa.score_run(env["case"](env["scored"][0]), {"status": "review", "output": {"outcome": "NO_QUOTE", "quotes": [_quote(1, [], status="no_valid_option")]}}, env["book"], env["ft"], None)
    assert r["gating"]["critical_pass"] is False and r["failure_classes"][0]["class"] == "model"


def test_parity_reference_majority_holds_and_repeatability(env):
    legacy = lambda lines, holds=(): {"quote_result": {"quote_1": {"line_items": [{"product_code": c, "qty": q, "unit_price": p} for c, q, p in lines], "freight": 375, "total": 7203.75}, "hold_items": list(holds)}}  # noqa: E731
    runs = [legacy([("A_OP", 1, 5000), ("A_CL", 1, 1000)], ["car safeties set"]), legacy([("A_OP", 1, 5000), ("A_CL", 1, 1000)], ["car safeties set"]), legacy([("A_OP", 1, 5000)])]
    ref = qa.build_parity_reference(runs, env["book"])
    assert ref["runs"] == 3 and [l["key"] for l in ref["variants"][1]["lines"]] == ["ACL", "AOP"] and ref["holds"] == ["car safeties set"]
    assert ref["legacy_repeatability"] == round(1 / 3, 3)
    r = score(env, _output([_quote(1, GOOD1)], holds=["car safeties"]), parity=ref)
    p = r["reported"]["parity"]
    assert p["line_set_exact"] is True and p["total_delta_cents"] == 0 and r["reported"]["holds"]["jaccard"] > 0


def test_holdout_and_excluded_cases_are_never_opened(env):
    with pytest.raises(qa.AdapterError, match="never opened"):
        qa.load_dev_cases(env["cases"], [env["hold"][0]])
    with pytest.raises(qa.AdapterError, match="never opened"):
        qa.load_dev_cases(env["cases"], [env["excluded"]])
    got = qa.load_dev_cases(env["cases"])
    assert [c["case_id"] for c in got] == sorted(env["scored"])  # the holdout files hold garbage text and were not parsed


def test_evaluate_writes_a_per_case_report_and_table(env):
    runs = env["dir"] / "runs"
    for cid in env["scored"][:2]:
        d = runs / cid
        d.mkdir(parents=True)
        (d / "run-1.json").write_text(json.dumps(run_of(_output([_quote(1, GOOD1), _quote(2, GOOD1 + [_line("GOV", 1, 2000.0, "governor")])]))))
    rep = qa.evaluate(env["cases"], str(runs), price_book=str(env["dir"] / "book.csv"), freight_csv=str(env["dir"] / "freight.csv"), config=_cfg())
    assert rep["summary"]["runs"] == 2 and rep["summary"]["critical_pass_rate"] == 1.0
    assert rep["excluded_not_scored"] == [env["excluded"]] and len(rep["summary"]["cases_waiting"]) == len(env["scored"]) - 2
    md = qa.render_markdown(rep)
    assert "| case |" in md and env["scored"][0] in md


def test_config_points_at_real_files():
    import os

    cfg = _cfg()
    assert all(os.path.isfile(cfg.path(k)) for k in ("price_book", "freight_table", "reference_table"))
