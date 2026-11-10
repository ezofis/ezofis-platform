import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import error_watch as ew  # noqa: E402


def cfg():
    return ew.load_yaml("catalog.yaml"), ew.load_yaml("routing.yaml"), ew.load_yaml("targets.yaml")


def test_repo_files_are_valid():
    assert ew.validate(*cfg()) == []


def test_validate_catches_problems():
    catalog, routing, targets = cfg()
    catalog["entries"].append(dict(catalog["entries"][0]))  # duplicate code
    catalog["entries"][1]["lane"] = "whenever"
    catalog["entries"][2]["area"] = "nowhere"
    routing["areas"]["web"] = ["ghost"]
    text = "\n".join(ew.validate(catalog, routing, targets))
    assert "duplicate code" in text and "lane" in text and "not in routing.yaml" in text and "ghost" in text


def test_fingerprint_is_stable_and_distinct():
    assert ew.fingerprint("WEB-001", "prod", "u") == ew.fingerprint("WEB-001", "prod", "u")
    assert ew.fingerprint("WEB-001", "prod", "u") != ew.fingerprint("WEB-001", "nonprod", "u")


def test_alert_first_and_critical_reach_approvers():
    catalog, routing, _ = cfg()
    entries = {e["code"]: e for e in catalog["entries"]}
    approvers = {routing["people"][a]["email"] for a in routing["approvers"]}
    assert approvers <= set(ew.recipients(entries["VIEW-001"], routing))     # alert-first
    assert approvers <= set(ew.recipients(entries["WEB-001"], routing))      # critical
    minor = entries["WEB-010"]                                                # auto + minor: area developers only
    assert set(ew.recipients(minor, routing)) == {routing["people"][d]["email"] for d in routing["areas"]["web"]}


def test_no_duplicate_recipients():
    catalog, routing, _ = cfg()
    entry = next(e for e in catalog["entries"] if e["code"] == "WEB-001")
    got = ew.recipients(entry, routing)
    assert len(got) == len(set(got))


def test_email_has_every_section_and_no_secrets():
    catalog, routing, _ = cfg()
    entry = next(e for e in catalog["entries"] if e["code"] == "VIEW-001")
    f = ew.Finding("VIEW-001", "shared", "https://example.com:9443/browser/dist/cool.html", "HTTP 0")
    subject, body = ew.render_email(entry, f, "https://github.com/ezofis/ezofis-platform/issues/7", "ezofis/ezofis-platform", 7)
    assert subject.startswith("[EZOFIS][shared][MAJOR] VIEW-001")
    for part in ("WHAT AND WHERE", "WHO IS AFFECTED", "TRIAGE", "SESSION REPLAY", "PICK-UP PACK", "ALERT-FIRST", "issue 7"):
        assert part in body
    assert "password" not in body.lower() and "token" not in body.lower()


def test_realert_only_after_the_limit():
    now = dt.datetime(2026, 11, 10, 12, 0, tzinfo=dt.timezone.utc)
    recent = "x\n" + ew.marker("alerted", "2026-11-10T03:00:00Z")
    old = "x\n" + ew.marker("alerted", "2026-11-09T11:00:00Z")
    assert not ew.realert_due(recent, 24, now)
    assert ew.realert_due(old, 24, now)
    assert ew.realert_due("no marker", 24, now)


def test_marker_roundtrip():
    body = ew.marker("fp", "abc123") + "\n" + ew.marker("source", "probe")
    assert ew.read_marker(body, "fp") == "abc123" and ew.read_marker(body, "source") == "probe"
    assert ew.read_marker(body, "nope") is None


def test_gmail_creds_need_all_three(monkeypatch):
    for k in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN"):
        monkeypatch.delenv(k, raising=False)
    assert ew.gmail_creds() is None
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "a")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "b")
    assert ew.gmail_creds() is None
    monkeypatch.setenv("GOOGLE_REFRESH_TOKEN", "c")
    assert ew.gmail_creds() == {"GOOGLE_CLIENT_ID": "a", "GOOGLE_CLIENT_SECRET": "b", "GOOGLE_REFRESH_TOKEN": "c"}


def test_agents_alert_is_dropped_when_the_whole_app_is_down(monkeypatch):
    _, _, targets = cfg()
    web = ew.Finding("WEB-001", "prod", "u", "HTTP 0")
    agents = ew.Finding("AGENT-001", "prod", "u", "HTTP 0")
    monkeypatch.setattr(ew, "check_web_health", lambda env, base: web if env == "prod" else None)
    monkeypatch.setattr(ew, "check_agents_health", lambda env, base: agents if env == "prod" else None)
    monkeypatch.setattr(ew, "check_api_route", lambda env, base: None)
    monkeypatch.setattr(ew, "check_viewer_up", lambda base: None)
    monkeypatch.setattr(ew, "check_viewer_cert", lambda *a: None)
    monkeypatch.setattr(ew, "check_ocr_up", lambda *a: None)
    got = ew.run_checks(targets, None)
    assert [f.code for f in got] == ["WEB-001"]


def test_same_address_under_two_ids_is_sent_once():
    routing = {"approvers": ["a"], "areas": {"x": ["b"]},
               "people": {"a": {"email": "Same@example.com"}, "b": {"email": "same@example.com"}}}
    entry = {"code": "X-1", "area": "x", "lane": "alert-first", "severity": "major"}
    assert ew.recipients(entry, routing) == ["same@example.com"]


def test_also_notify_adds_people_for_that_code_only():
    catalog, routing, _ = cfg()
    entries = {e["code"]: e for e in catalog["entries"]}
    arun = routing["people"]["arun"]["email"]
    for code in ("API-001", "WEB-001", "AUTH-001", "VIEW-001", "VIEW-002", "OCR-001", "DEP-001", "CI-001", "UNCLASSIFIED", "DB-001"):
        assert arun in ew.recipients(entries[code], routing), code
    for code in ("API-002", "WEB-010", "AGENT-001"):
        assert arun not in ew.recipients(entries[code], routing), code


def test_validate_catches_bad_also_notify():
    catalog, routing, targets = cfg()
    routing["also_notify"]["NOPE-999"] = ["ghost"]
    text = "\n".join(ew.validate(catalog, routing, targets))
    assert "unknown code NOPE-999" in text and "ghost" in text


def test_skip_notify_removes_a_person_from_one_code_only():
    catalog, routing, _ = cfg()
    entries = {e["code"]: e for e in catalog["entries"]}
    seth = routing["people"]["seth683"]["email"]
    assert seth not in ew.recipients(entries["DB-001"], routing)
    assert seth in ew.recipients(entries["API-001"], routing)  # still an approver elsewhere


def test_validate_catches_bad_skip_notify():
    catalog, routing, targets = cfg()
    routing["skip_notify"]["NOPE-1"] = ["ghost"]
    text = "\n".join(ew.validate(catalog, routing, targets))
    assert "skip_notify names unknown code NOPE-1" in text and "ghost" in text
