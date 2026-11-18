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
            return 200, {"stage": self.stage, "activityId": "act-" + str(self.stage), "userId": "u1", "formId": "f1", "formEntryId": getattr(self, "entry", "cb166a41-f962-4b84-a696-a806c3f9a8ba"), "formData": "{}", "referenceNumber": "RFQ-42"}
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
    assert [c[2]["review"] for c in sent] == ["Submit", "Send to Quote"] and sent[1][2]["activityid"] == "act-Qualify" and sent[1][2]["formEntryId"] == "cb166a41-f962-4b84-a696-a806c3f9a8ba"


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


ROW = {"stage": "Qualify", "activityId": "a1", "userId": "11111111-1111-1111-1111-111111111111", "formId": "f1", "itemId": "22222222-2222-2222-2222-222222222222", "formData": {"x": 1}}


def test_form_entry_id_is_passed_through_unchanged_guid_or_number():
    guid = "cb166a41-f962-4b84-a696-a806c3f9a8ba"
    assert dr.move_payload("i", {**ROW, "formEntryId": guid}, "Send to Quote")["formEntryId"] == guid
    assert dr.move_payload("i", {**ROW, "formEntryId": 7}, "Send to Quote")["formEntryId"] == 7
    for empty in (None, "", 0, "0", "00000000-0000-0000-0000-000000000000"):
        assert "formEntryId" not in dr.move_payload("i", {**ROW, "formEntryId": empty}, "x")  # omitted, never cast or sent as zero


def test_payload_fields_follow_the_request_dto():
    p = dr.move_payload("inst-9", ROW, "Send to Quote")
    assert p["activityid"] == "a1" and p["instanceId"] == "inst-9" and p["review"] == "Send to Quote" and p["isItemTable"] is True
    assert p["activityUserId"] == ROW["userId"] and p["itemId"] == ROW["itemId"] and p["formId"] == "f1"
    assert json.loads(p["formData"]) == {"x": 1}  # an object is sent as a JSON string, a string as it is
    assert dr.move_payload("i", {**ROW, "formData": '{"y": 2}'}, "x")["formData"] == '{"y": 2}'
    assert "itemId" not in dr.move_payload("i", {k: v for k, v in ROW.items() if k != "itemId"}, "x")


def test_progress_is_reported_as_soon_as_the_ticket_exists_and_resume_does_not_start_a_second_ticket(tmp_path):
    eml = tmp_path / "a.eml"
    eml.write_bytes(b"x")
    seen = []
    s = FakeSession()
    _driver(s).drive(eml, on_progress=lambda inst, sent: seen.append((inst, list(sent))))
    assert seen[0] == ("inst-1", []) and seen[-1][1] == ["Enquiry", "Qualify"]
    s2 = FakeSession()
    s2.stage = "Qualify"
    s2.agent_runs = [{"nodeName": "FTL Qualify", "attempt": 1, "run": {"status": "succeeded"}}]
    res = _driver(s2).drive(eml, resume={"instance_id": "inst-1", "sent": ["Enquiry"]})
    assert res["status"] == "succeeded" and not [c for c in s2.calls if c[1].endswith("/start")]


def test_state_files_roundtrip_and_plan_reports_resumable(tmp_path):
    d = tmp_path / "out"
    dr.save_state(d, "c1", 1, "inst-7", ["Enquiry"], "wf")
    assert dr.load_state(d, "c1", 1)["instance_id"] == "inst-7" and dr.load_state(d, "c1", 2) is None
    text, _ = dr.plan_text([{"case_id": "c1", "eml": "x"}], 1, d / "runs")
    assert "RESUMED" in text and "c1#1" in text


def test_errors_are_readable_and_name_the_ticket_and_step(tmp_path):
    eml = tmp_path / "a.eml"
    eml.write_bytes(b"x")
    s = FakeSession()
    orig = s.call

    def boom(method, path, body=None, **kw):
        if "move-next" in path:
            raise KeyError("surprise")
        return orig(method, path, body, **kw)

    s.call = boom
    with pytest.raises(dr.Failure) as e:
        _driver(s).drive(eml)
    msg = str(e.value)
    assert "KeyError" in msg and "number RFQ-42" in msg
    assert "instance id inst-1" in msg and "resume" in msg and "Traceback" not in msg and "pressing" in msg
