"""Offline tests for scripts/agent-builder-dev-run.py: a fake API drives one ticket; no network, no login, no model."""
import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("devrun", ROOT / "scripts" / "agent-builder-dev-run.py")
dr = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dr)


class FakeSession:
    """Scripted nonprod API: start -> Enquiry; Submit -> agents run; human Qualify -> Send to Quote -> Quote run."""

    def __init__(self, quote_status="succeeded"):
        self.calls, self.stage, self.quote_status = [], None, quote_status
        self.agent_runs = []

    def call(self, method, path, body=None, *, data=None, ctype="", timeout=0):
        self.calls.append((method, path, body))
        if method == "POST" and path.endswith("/start"):
            assert data and b"message/rfc822" in data
            self.stage = "Enquiry"
            return 201, {"instanceId": "inst-1"}
        if path.endswith("/locate"):
            return 200, {"stage": self.stage, "activityId": "act-" + str(self.stage), "userId": "u1", "formId": "f1", "formEntryId": "7", "formData": "{}"}
        if "move-next" in path:
            if body["review"] == "Submit":
                self.stage = "Qualify"
                self.agent_runs = [{"nodeName": "Document Preparation", "attempt": 1, "run": {"status": "succeeded", "usage": {"tokens_in": 10, "tokens_out": 1}}},
                                   {"nodeName": "FTL Qualify", "attempt": 1, "run": {"status": "succeeded", "outcome": "QUALIFY", "usage": {"tokens_in": 20, "tokens_out": 2}}}]
            elif body["review"] == "Send to Quote":
                self.agent_runs.append({"nodeName": "FTL Quote", "attempt": 1, "versionId": "v5", "run": {"status": self.quote_status, "outcome": "QUOTED", "output": {"outcome": "QUOTED"},
                                                                                                       "run_id": "r1", "usage": {"tokens_in": 100, "tokens_out": 9, "latency_ms": 5}}})
                self.stage = "FTL Quote"
            return 200, {}
        if path.endswith("/agent-runs"):
            return 200, {"runs": self.agent_runs}
        return 404, None


def _driver(s):
    t = [0.0]
    d = dr.Driver(s, "wf-1", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0])
    return d


def test_drive_submits_sends_to_quote_and_collects(tmp_path):
    eml = tmp_path / "a.eml"
    eml.write_bytes(b"From: x\r\n\r\nbody")
    s = FakeSession()
    res = _driver(s).drive(eml)
    assert res["instance_id"] == "inst-1" and res["stages_sent"] == ["Enquiry", "Qualify"]
    assert res["status"] == "succeeded" and res["tokens_in"] == 100 and res["other_tokens"] == 33 and res["agent_version"] == "v5" and res["output"] == {"outcome": "QUOTED"}
    sent = [c for c in s.calls if "move-next" in c[1]]
    assert [c[2]["review"] for c in sent] == ["Submit", "Send to Quote"] and sent[1][2]["activityid"] == "act-Qualify" and sent[1][2]["formEntryId"] == 7


def test_drive_fails_clearly_when_the_ticket_never_reaches_the_quote_step(tmp_path):
    eml = tmp_path / "a.eml"
    eml.write_bytes(b"x")
    s = FakeSession()
    s.call = lambda method, path, body=None, **kw: (201, {"instanceId": "i"}) if path.endswith("/start") else (200, {"runs": []}) if path.endswith("/agent-runs") else (404, None)
    with pytest.raises(dr.Failure, match="did not reach the Quote step"):
        _driver(s).drive(eml)


def test_plan_counts_resume_and_token_estimate(tmp_path, monkeypatch):
    cases = [{"case_id": "c1", "eml": "x"}, {"case_id": "c2", "eml": "y"}]
    runs = tmp_path / "runs"
    (runs / "c1").mkdir(parents=True)
    (runs / "c1" / "run-1.json").write_text(json.dumps({"tokens_in": 150000, "tokens_out": 10000, "other_tokens": 20000}))
    monkeypatch.setenv("EST_PER_CASE", "200000")
    text, todo = dr.plan_text(cases, 2, runs)
    assert todo == 3 and "600,000" in text and "whole pass 800,000" in text and "180,000" in text


def test_out_dir_inside_the_repository_is_refused(monkeypatch):
    monkeypatch.setenv("OUT_DIR", str(ROOT / "scratch-results"))
    with pytest.raises(SystemExit):
        dr.out_dir()


def test_dry_run_never_logs_in(monkeypatch, tmp_path, capsys):
    monkeypatch.delenv("APPLY", raising=False)
    monkeypatch.setattr(dr, "runnable_cases", lambda only=None: [{"case_id": "c1", "eml": "x"}])
    monkeypatch.setenv("OUT_DIR", str(tmp_path / "out"))
    monkeypatch.setattr(dr.part2, "Session", lambda: (_ for _ in ()).throw(AssertionError("login attempted")))
    assert dr.cmd_run() == 0
    assert "dry run" in capsys.readouterr().out
