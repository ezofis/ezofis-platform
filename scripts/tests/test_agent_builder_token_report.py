"""Offline tests for scripts/agent-builder-token-report.py: fixture files in a temp folder, no network."""
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("tokreport", ROOT / "scripts" / "agent-builder-token-report.py")
tr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tr)


def call(tin, cached, fixed, hist, tools_sha="t1"):
    return {"tokens_in": tin, "cached_tokens": cached, "status": None, "stats": {"breakdown": {"fixed_chars": fixed, "history_chars": hist, "system_sha": "s", "tools_sha": tools_sha}}}


def record(calls, tool_calls=3):
    return {"run": {"agent": "ftl-quote", "agent_version": 7, "status": "succeeded", "outcome": "X", "usage": {}},
            "record": {"tokens_in": sum(c["tokens_in"] for c in calls), "tokens_out": 50},
            "trace": {"model_calls": calls, "tool_calls": [{}] * tool_calls}}


def test_record_shares_cached_rounds_and_tools():
    r = tr.analyse_record(record([call(1000, 0, 80, 20), call(2000, 1500, 80, 120)]))
    assert r["tokens_in"] == 3000 and r["cached_tokens_in"] == 1500 and r["rounds"] == 2 and r["tool_calls"] == 3
    assert abs(r["fixed_share"] - (1000 * .8 + 2000 * .4) / 3000) < 1e-9 and abs(r["fixed_share"] + r["history_share"] - 1) < 1e-9
    assert r["system_stable"] is True and r["cached_recorded"] is True


def test_record_without_breakdown_or_cached_says_na():
    r = tr.analyse_record(record([{"tokens_in": 500, "stats": {}}]))
    assert r["fixed_share"] is None and r["cached_recorded"] is False and r["system_stable"] is None


def test_devrun_file_rows_and_render(tmp_path):
    (tmp_path / "c1").mkdir()
    (tmp_path / "c1" / "run-1.json").write_text(json.dumps({"tokens_in": 10, "agent_version": "v", "steps": {
        "FTL Quote": {"status": "succeeded", "outcome": "X", "tokens": 400, "tokens_in": 380, "cached_tokens_in": 100, "tool_calls": 5},
        "FTL Qualify": {"status": "succeeded", "outcome": "Y", "tokens": 90}}}))
    (tmp_path / "rec.json").write_text(json.dumps(record([call(1000, 0, 50, 50)])))
    (tmp_path / "junk.json").write_text("not json")
    rows = tr.rows_for(tr.load([str(tmp_path)]))
    assert len(rows) == 3
    text = tr.render(rows)
    assert "FTL Quote" in text and "not recorded" in text and "100 (26%)" in text and "~50%" in text and "ESTIMATED" in text


def test_main_runs_and_json(tmp_path, capsys):
    (tmp_path / "r.json").write_text(json.dumps(record([call(10, 0, 1, 1)])))
    assert tr.main([str(tmp_path), "--json"]) == 0
    assert json.loads(capsys.readouterr().out)[0]["tokens_in"] == 10
    assert tr.main([]) == 2
