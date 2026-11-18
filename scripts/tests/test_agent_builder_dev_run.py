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


# ---------------------------------------------------------------- baseline: the hard-coded agent
class FakeSess:
    token, tenant = "tok", "t-1"


def _eml(tmp_path):
    f = tmp_path / "a.eml"
    f.write_bytes(b"From: x\r\n\r\nbody")
    return f


def test_baseline_run_record_has_the_generic_shape(tmp_path, monkeypatch):
    seen = {}

    def fake_raw(method, url, headers, payload, timeout=0):
        seen.update(method=method, url=url, headers=headers, payload=payload)
        return 200, {"status": "success", "estimate_number": "E1", "quote_result": {"quote_1": {"line_items": []}}, "total_tokens": 4321}

    monkeypatch.setattr(dr.part2, "raw", fake_raw)
    res = dr.baseline_once(FakeSess(), "https://dev.ezofis.com/api/ftl/quote", _eml(tmp_path))
    assert seen["method"] == "POST" and b'name="file"' in seen["payload"] and b"message/rfc822" in seen["payload"] and seen["headers"]["Authorization"] == "Bearer tok"
    assert res["output"] == {"quote_1": {"line_items": []}} and res["tokens_in"] == 4321 and res["status"] == "succeeded" and res["path"] == "hard-coded"


def test_baseline_failures_are_readable(tmp_path, monkeypatch):
    monkeypatch.setattr(dr.part2, "raw", lambda *a, **k: (404, "nope"))
    with pytest.raises(dr.Failure, match="AGENTS_BASE"):
        dr.baseline_once(FakeSess(), "https://dev.ezofis.com/api/ftl/quote", _eml(tmp_path))
    monkeypatch.setattr(dr.part2, "raw", lambda *a, **k: (500, {"detail": "boom"}))
    with pytest.raises(dr.Failure, match="500"):
        dr.baseline_once(FakeSess(), "https://dev.ezofis.com/api/ftl/quote", _eml(tmp_path))


def test_baseline_url_derivation_and_host_guard(monkeypatch):
    for k in ("BASELINE_URL", "AGENTS_BASE", "BASELINE_PATH"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("API_BASE", "https://dev.ezofis.com/api")
    assert dr.baseline_url() == "https://dev.ezofis.com/api/ftl/quote"
    monkeypatch.setenv("AGENTS_BASE", "http://localhost:8010")
    assert dr.baseline_url() == "http://localhost:8010/api/ftl/quote"
    monkeypatch.setenv("AGENTS_BASE", "https://cloud.ezofis.com")
    with pytest.raises(SystemExit):
        dr.baseline_url()


def test_baseline_dry_run_never_logs_in_and_apply_resumes(monkeypatch, tmp_path, capsys):
    eml = _eml(tmp_path)
    monkeypatch.delenv("APPLY", raising=False)
    monkeypatch.setenv("API_BASE", "https://dev.ezofis.com/api")
    monkeypatch.setenv("AGENTS_BASE", "http://localhost:8010")
    monkeypatch.setenv("OUT_DIR", str(tmp_path / "out"))
    monkeypatch.setattr(dr, "runnable_cases", lambda only=None: [{"case_id": "c1", "eml": str(eml)}, {"case_id": "c2", "eml": str(eml)}])
    monkeypatch.setattr(dr.part2, "Session", lambda: (_ for _ in ()).throw(AssertionError("login attempted")))
    assert dr.cmd_baseline() == 0 and "dry run" in capsys.readouterr().out
    # APPLY: one case is already saved -> only the other is called; a failure stops the pass
    monkeypatch.setattr(dr.part2, "APPLY", True)
    monkeypatch.setattr(dr.part2, "Session", FakeSess)
    saved = tmp_path / "out" / "baseline" / "runs" / "c1"
    saved.mkdir(parents=True)
    (saved / "run-1.json").write_text(json.dumps({"tokens_in": 10}))
    calls = []
    monkeypatch.setattr(dr, "baseline_once", lambda s, url, p: calls.append(url) or {"output": {}, "tokens_in": 5, "tokens_out": 0, "other_tokens": 0, "latency_ms": 1})
    monkeypatch.setattr(dr, "cmd_score", lambda which="": 0)
    assert dr.cmd_baseline() == 0 and len(calls) == 1
    assert (tmp_path / "out" / "baseline" / "runs" / "c2" / "run-1.json").is_file()


def test_baseline_token_cap_stops_before_the_run(monkeypatch, tmp_path, capsys):
    eml = _eml(tmp_path)
    monkeypatch.setenv("API_BASE", "https://dev.ezofis.com/api")
    monkeypatch.setenv("OUT_DIR", str(tmp_path / "out"))
    monkeypatch.setenv("MAX_TOKENS", "50000")
    monkeypatch.setenv("AGENTS_BASE", "http://localhost:8010")
    monkeypatch.setattr(dr.part2, "APPLY", True)
    monkeypatch.setattr(dr.part2, "Session", FakeSess)
    monkeypatch.setattr(dr, "runnable_cases", lambda only=None: [{"case_id": "c1", "eml": str(eml)}])
    monkeypatch.setattr(dr, "baseline_once", lambda *a: (_ for _ in ()).throw(AssertionError("called past the cap")))
    monkeypatch.setattr(dr, "cmd_score", lambda which="": 0)
    dr.cmd_baseline()
    assert "STOP" in capsys.readouterr().out


# ---------------------------------------------------------------- baseline through the original workflow
LEGACY_RESP = json.dumps({"status": "success", "estimate_number": "E9", "quote_result": {"quote_1": {"line_items": [{"product_code": "A", "quantity": 1}]}}, "total_tokens": 777})


class LegacySession(FakeSession):
    """Original workflow: Submit on Enquiry -> Qualify agent (auto) -> human Qualify -> Quote agent writes quoteAgentResponse."""

    def call(self, method, path, body=None, *, data=None, ctype="", timeout=0):
        if "move-next" in path:
            self.calls.append((method, path, body))
            self.stage = {"Submit": "Qualify", "Send to Quote": "Quote Agent"}[body["review"]]
            return 200, {}
        if path.endswith("/locate"):
            code, row = super().call(method, path, body, data=data, ctype=ctype, timeout=timeout)
            if self.stage == "Quote Agent":
                row["quoteAgentResponse"] = LEGACY_RESP
            return code, row
        return super().call(method, path, body, data=data, ctype=ctype, timeout=timeout)


def test_legacy_driver_presses_the_same_actions_and_maps_the_stored_quote(tmp_path):
    s = LegacySession()
    t = [0.0]
    d = dr.LegacyDriver(s, "wf-legacy", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0])
    res = d.drive(_eml(tmp_path))
    assert [c[2]["review"] for c in s.calls if "move-next" in c[1]] == ["Submit", "Send to Quote"]
    assert res["source"] == "quote_result" and res["output"] == {"quote_1": {"line_items": [{"product_code": "A", "quantity": 1}]}} and res["tokens_in"] == 777 and res["status"] == "succeeded" and res["path"] == "hard-coded-workflow"
    assert not any("agent-runs" in c[1] for c in s.calls)  # reads the ticket row only


def test_legacy_driver_times_out_readably(tmp_path):
    s = FakeSession()
    s.call = lambda method, path, body=None, **kw: (201, {"instanceId": "i"}) if path.endswith("/start") else (200, {"stage": "Somewhere"}) if path.endswith("/locate") else (404, None)
    t = [0.0]
    d = dr.LegacyDriver(s, "w", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0])
    with pytest.raises(dr.Failure, match="did not appear in time"):
        d.drive(_eml(tmp_path))


def test_legacy_workflow_lookup_is_exact_and_refuses_ambiguity(monkeypatch):
    monkeypatch.delenv("BASELINE_WORKFLOW", raising=False)
    monkeypatch.setattr(dr.part2, "find_workflow", lambda s, name: [{"id": "w1", "name": name}])
    assert dr.legacy_workflow_id(None) == "w1"
    monkeypatch.setattr(dr.part2, "find_workflow", lambda s, name: [{"id": "w1"}, {"id": "w2"}])
    with pytest.raises(SystemExit):
        dr.legacy_workflow_id(None)
    monkeypatch.setattr(dr.part2, "find_workflow", lambda s, name: [])
    with pytest.raises(SystemExit):
        dr.legacy_workflow_id(None)
    monkeypatch.setenv("BASELINE_WORKFLOW", "11111111-1111-1111-1111-111111111111")
    assert dr.legacy_workflow_id(None) == "11111111-1111-1111-1111-111111111111"


def test_baseline_defaults_to_the_workflow_path(monkeypatch, tmp_path):
    for k in ("AGENTS_BASE", "BASELINE_URL"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("API_BASE", "https://dev.ezofis.com/api")
    monkeypatch.setenv("OUT_DIR", str(tmp_path / "out"))
    monkeypatch.setattr(dr.part2, "APPLY", True)
    monkeypatch.setattr(dr.part2, "Session", FakeSess)
    monkeypatch.setattr(dr, "legacy_workflow_id", lambda s: "wf-legacy")
    monkeypatch.setattr(dr, "runnable_cases", lambda only=None: [{"case_id": "c1", "eml": str(_eml(tmp_path))}])
    monkeypatch.setattr(dr, "cmd_score", lambda which="": 0)
    monkeypatch.setattr(dr.LegacyDriver, "drive", lambda self, eml, resume=None, on_progress=None: {"instance_id": "i", "output": {}, "tokens_in": 3, "tokens_out": 0, "other_tokens": 0})
    monkeypatch.setattr(dr, "baseline_once", lambda *a: (_ for _ in ()).throw(AssertionError("direct call used")))
    assert dr.cmd_baseline() == 0
    assert (tmp_path / "out" / "baseline" / "runs" / "c1" / "run-1.json").is_file()


def test_legacy_driver_reads_a_python_repr_response_and_records_the_source(tmp_path):
    s = LegacySession()
    global LEGACY_RESP
    old = LEGACY_RESP
    LEGACY_RESP = repr({"session_id": "168", "reply": "### x", "total_tokens": 5, "quote_result": {"quote_1": {"line_items": [{"product_code": "A", "quantity": 1}]}}})
    try:
        t = [0.0]
        res = dr.LegacyDriver(s, "w", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0]).drive(_eml(tmp_path))
    finally:
        LEGACY_RESP = old
    assert res["source"] == "quote_result" and res["tokens_in"] == 5 and res["output"]["quote_1"]["line_items"][0]["product_code"] == "A"


def test_unreadable_quote_fails_readably_and_stays_resumable(tmp_path):
    s = LegacySession()
    global LEGACY_RESP
    old = LEGACY_RESP
    LEGACY_RESP = "{'reply': 'nothing useful'}"
    saved = []
    try:
        t = [0.0]
        with pytest.raises(dr.Failure, match="no quote could be read"):
            dr.LegacyDriver(s, "w", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0]).drive(_eml(tmp_path), on_progress=lambda i, snt: saved.append(i))
    finally:
        LEGACY_RESP = old
    assert set(saved) == {"inst-1"}


def test_legacy_driver_saves_a_held_quote_as_a_normal_run(tmp_path):
    s = LegacySession()
    global LEGACY_RESP
    old = LEGACY_RESP
    LEGACY_RESP = repr({"reply": "### x", "quote_result": {"Line Item": [], "Held Items": [{"item": "ZZ"}], "Total": 0.0, "quote_2": {}}})
    try:
        t = [0.0]
        res = dr.LegacyDriver(s, "w", sleep=lambda x: t.__setitem__(0, t[0] + x), clock=lambda: t[0]).drive(_eml(tmp_path))
    finally:
        LEGACY_RESP = old
    assert res["source"] == "quote_result" and res["no_priced_lines"] is True and "no priced lines" in res["source_note"] and res["output"]["Held Items"] == [{"item": "ZZ"}]
