"""Hard-coded vs generic comparison on synthetic fixtures (no customer data, no model, no network). Holdout is never opened."""
import json

import pytest

from app.agent_builder.evaluation import quote_adapter as qa
from app.agent_builder.evaluation import run_compare as rc
from tests.agent_builder.test_eval_quote_adapter import GOOD1, _cfg, _line, _output, _quote, env  # noqa: F401  (env is a fixture)


def _save(root, cid, output, n=1):
    d = root / cid
    d.mkdir(parents=True, exist_ok=True)
    (d / f"run-{n}.json").write_text(json.dumps({"output": output, "status": "succeeded", "tokens_in": 100, "tokens_out": 0}))


def _legacy(lines, freight=375.0):
    q = _quote(1, lines, freight=freight)
    return {"quote_1": {"line_items": [{"product_code": l["code"], "quantity": l["qty"], "unit_price": l["unit_price"]} for l in lines], "freight": freight,
                        "subtotal": q["subtotal"], "hst": q["hst"], "total": q["total"]}, "ship_to_place": "gta"}


def _cfg_with_fixture_book(env):
    cfg = _cfg()
    cfg.data["price_book"], cfg.data["freight_table"] = str(env["dir"] / "book.csv"), str(env["dir"] / "freight.csv")
    cfg.data.pop("reference_table", None)
    cfg.base = "/"
    return cfg


def test_compare_flags_where_they_differ_and_names_the_match(env, tmp_path):
    c1, c2, c3 = env["scored"][:3]
    hc, gen = tmp_path / "hc", tmp_path / "gen"
    # c1: both exact, same total. c2: hard-coded exact, generic misses the clutch. c3: only the generic ran.
    _save(hc, c1, _legacy(GOOD1)); _save(gen, c1, _output([_quote(1, GOOD1)]))
    _save(hc, c2, _legacy(GOOD1)); _save(gen, c2, _output([_quote(1, GOOD1[:1])], holds=["clutch A_CL"]))
    _save(gen, c3, _output([_quote(1, GOOD1)]))
    rep = rc.compare(env["cases"], str(hc), str(gen), config=_cfg_with_fixture_book(env), only=[c1, c2, c3])
    rows = {r["case_id"]: r for r in rep["cases"]}
    assert rows[c1]["matches_issued"] == "both" and "total differs" not in rows[c1]["flags"]
    assert rows[c2]["matches_issued"] == "hard-coded" and "line set differs in correctness" in rows[c2]["flags"] and "total differs" in rows[c2]["flags"] and "holds differ" in rows[c2]["flags"]
    assert rows[c3]["hard_coded"] is None
    s = rep["summary"]
    assert s["compared"] == 2 and s["waiting_hard_coded"] == [c3] and s["line_set_exact"] == {"hard_coded": 2, "generic": 1} and s["match_issued"]["hard-coded"] == 1
    md = rc.render_markdown(rep)
    assert c2 in md and "waiting (hard-coded not run)" in md and "only hard-coded 1" in md


def test_compare_refuses_holdout_ids(env, tmp_path):
    with pytest.raises(qa.AdapterError):
        rc.compare(env["cases"], str(tmp_path), str(tmp_path), config=_cfg_with_fixture_book(env), only=[env["hold"][0]])


def test_baseline_run_files_score_with_the_same_adapter(env, tmp_path):
    hc = tmp_path / "hc"
    _save(hc, env["scored"][0], _legacy(GOOD1))
    rep = qa.evaluate(env["cases"], str(hc), config=_cfg_with_fixture_book(env), only=[env["scored"][0]], price_book=str(env["dir"] / "book.csv"), freight_csv=str(env["dir"] / "freight.csv"))
    assert rep["summary"]["runs"] == 1 and rep["summary"]["line_set_exact_rate"] == 1.0
