"""Offline tests for scripts/agent-builder-ab-compare.py."""
import copy
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("abcompare", ROOT / "scripts" / "agent-builder-ab-compare.py")
ab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ab)

RUN = {"status": "succeeded", "outcome": "NEEDS_REVIEW", "tokens_in": 1000, "tokens_out": 100, "other_tokens": 50,
       "output": {"release_status": "REVIEW", "quote_1_total": 300.0, "hold_items": [{"item": "Governor", "level": "review", "needed": "words"}],
                  "quotes": [{"variant": 1, "subtotal": 270.0, "freight": 0, "discount": 0, "hst": 30.0, "total": 300.0, "lines": [
                      {"code": "A-1", "qty": 2, "unit_price": 100, "line_total": 200, "note": "x"}, {"code": "B", "qty": 1, "unit_price": 70, "line_total": 70}]}]}}


def put(folder, case, run, n=1):
    (folder / case).mkdir(parents=True)
    (folder / case / f"run-{n}.json").write_text(json.dumps(run))


def test_identical_ignores_order_wording_and_rounding_noise():
    b = copy.deepcopy(RUN)
    a = copy.deepcopy(RUN)
    a["output"]["quotes"][0]["lines"].reverse()
    a["output"]["quotes"][0]["lines"][0]["note"] = "different words"
    a["output"]["hold_items"][0]["needed"] = "other words"
    a["output"]["quotes"][0]["total"] = 300.001
    a["tokens_in"] = 600
    text, differs = ab.compare({"c#1": b}, {"c#1": a})
    assert not differs and "IDENTICAL" in text and "all compared cases identical" in text and "-" in text.split("TOTAL")[1]


def test_every_substantive_difference_is_reported():
    a = copy.deepcopy(RUN)
    q = a["output"]["quotes"][0]
    q["lines"][0]["qty"] = 3
    q["lines"].append({"code": "NEW", "qty": 1, "unit_price": 5, "line_total": 5})
    q["total"] = 301.0
    a["output"]["hold_items"] = []
    a["outcome"] = "QUOTED"
    text, differs = ab.compare({"c#1": RUN}, {"c#1": a})
    assert differs
    for needle in ("outcome:", "quote 1 total:", "line only BEFORE", "line only AFTER", "NEW", "hold only BEFORE", "do not ship"):
        assert needle in text


def test_missing_case_and_cli(tmp_path, capsys):
    b, a = tmp_path / "b", tmp_path / "a"
    put(b, "x", RUN)
    put(b, "y", RUN)
    put(a, "x", RUN)
    assert ab.main([str(b), str(a)]) == 1 and "y#1: only in BEFORE" in capsys.readouterr().out
    put(a, "y", RUN)
    assert ab.main([str(b), str(a)]) == 0
    assert ab.main([str(b)]) == 2
