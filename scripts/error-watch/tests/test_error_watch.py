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
    minor = entries["WEB-010"]                                                # auto + minor: area developers + also_notify, no approvers
    expected = {routing["people"][d]["email"] for d in routing["areas"]["web"] + routing["also_notify"].get("WEB-010", [])}
    assert set(ew.recipients(minor, routing)) == expected


def test_new_recipients_get_every_code():
    catalog, routing, _ = cfg()
    wanted = {"mohamed.bilal@ezofis.com", "santhanamari.m@ezofis.com"}
    for entry in catalog["entries"]:
        assert wanted <= set(ew.recipients(entry, routing)), entry["code"]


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


# ---- PostHog errors ----

def row(**kw):
    base = dict(env="prod", source="web", error_type=None, exception_types='["TypeError"]', route="/requests/:id",
                frame="a.js:10", release="abc1234", session="s1", correlation=None, tenant="t1", issue_id="iss-1",
                ts="2026-11-10T10:00:00Z")
    base.update(kw)
    return base


def pf(rows, entries=None):
    catalog, _, targets = cfg()
    return ew.posthog_findings(rows, entries or catalog["entries"], targets["posthog"]["thresholds"], "42", "https://us.posthog.com")


def test_one_session_of_web_errors_does_not_alert_but_three_do():
    assert pf([row(), row()]) == []
    got = pf([row(session="s1"), row(session="s2"), row(session="s3", tenant="t2")])
    assert len(got) == 1 and got[0].code == "WEB-010" and got[0].env == "prod"
    assert got[0].extra["sessions"] == 3 and got[0].extra["tenants"] == 2
    assert got[0].extra["replay"] == "https://us.posthog.com/project/42/replay/s1"
    assert got[0].extra["posthog_issue"].endswith("/error_tracking/iss-1")


def test_server_errors_alert_on_the_first_event():
    got = pf([row(source="api", error_type="NpgsqlException", session=None, correlation="c-9")])
    assert len(got) == 1 and got[0].extra["replay"] == "" and got[0].extra["correlation"] == "c-9"


def test_unknown_and_local_environments_never_alert():
    assert pf([row(env="local", source="api"), row(env=None, source="api")]) == []


def test_each_environment_and_route_is_its_own_problem():
    rows = [row(source="api", route="/a"), row(source="api", route="/b"), row(source="api", route="/a", env="nonprod")]
    assert len(pf(rows)) == 3


def test_match_rules_pick_the_code_and_fall_back_to_unclassified():
    catalog, _, _ = cfg()
    entries = [dict(e) for e in catalog["entries"]]
    api2 = next(e for e in entries if e["code"] == "API-002")
    api2["match"] = [{"source": "api", "type": "Npgsql", "route": "^/api/forms"}]
    assert ew.match_entry(entries, "api", "NpgsqlException", "/api/forms/:id")["code"] == "API-002"
    assert ew.match_entry(entries, "api", "NpgsqlException", "/api/other")["code"] == "UNCLASSIFIED"
    assert ew.match_entry(entries, "agents", "NpgsqlException", "/api/forms/:id")["code"] == "UNCLASSIFIED"


def test_full_database_from_the_api_is_db001_not_api002():
    catalog, _, _ = cfg()
    entries = catalog["entries"]
    assert ew.match_entry(entries, "api", "DatabaseConnectionsFull", "/api/notifications")["code"] == "DB-001"
    # Real query errors of the same exception types stay API-002.
    assert ew.match_entry(entries, "api", "PostgresException", "/api/notifications")["code"] == "API-002"
    assert ew.match_entry(entries, "api", "NpgsqlException", "/api/forms/:id")["code"] == "API-002"


def test_validate_rejects_bad_match_rules():
    catalog, routing, targets = cfg()
    catalog["entries"][1]["match"] = [{"colour": "red"}, {"type": "("}]
    text = "\n".join(ew.validate(catalog, routing, targets))
    assert "unknown keys" in text and "not a valid pattern" in text


def test_exception_types_can_arrive_as_a_list_or_a_json_string():
    assert ew._first_type({"exception_types": ["A", "B"]}) == "A"
    assert ew._first_type({"exception_types": '["C"]'}) == "C"
    assert ew._first_type({}) == "Error"


def test_posthog_email_has_replay_and_no_message_text():
    catalog, _, _ = cfg()
    entry = next(e for e in catalog["entries"] if e["code"] == "UNCLASSIFIED")
    f = pf([row(session="s1"), row(session="s2"), row(session="s3")])[0]
    subject, body = ew.render_email(entry, f, "https://github.com/x/y/issues/9", "x/y", 9)
    assert "https://us.posthog.com/project/42/replay/s1" in body and "Session replays (newest first)" in body
    assert "3 sessions" in body and "[prod]" in subject


def test_query_asks_only_for_the_safe_fields():
    q = ew.posthog_query(70)
    assert "INTERVAL 70 MINUTE" in q and "$exception_values" not in q and "$exception_message" not in q and "email" not in q


def test_summary_counts_filled_fields_and_hides_ids():
    out = ew.posthog_summary([row(frame=None), row(session="secret-session", tenant="secret-tenant")])
    assert "2 error events" in out and "frame=1" in out and "env=2" in out
    assert "secret-session" not in out and "secret-tenant" not in out
    assert ew.posthog_summary([]) == "PostHog: 0 error events in the window"


def test_diagnose_reports_names_and_counts_only(monkeypatch):
    answers = iter([[["$pageview", 7], ["$exception", 0]], [["2026-11-10T23:47:00Z", 4]], [["2026-11-10T23:50:00Z"]]])
    monkeypatch.setattr(ew, "posthog_run", lambda *a: next(answers))
    out = ew.posthog_diagnose("h", "1", "k", 70)
    assert "$pageview" in out and "23:47" in out and "server now" in out
    monkeypatch.setattr(ew, "posthog_run", lambda *a: (_ for _ in ()).throw(OSError("boom")))
    assert ew.posthog_diagnose("h", "1", "k", 70) == "PostHog diagnose failed (OSError)"


def test_send_test_goes_to_one_listed_address_only(monkeypatch):
    sent = []
    monkeypatch.setattr(ew, "send_email", lambda sender, to, subject, body, creds: sent.append((to, subject, body)))
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "a")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "b")
    monkeypatch.setenv("GOOGLE_REFRESH_TOKEN", "c")
    _, routing, _ = cfg()
    me = routing["people"]["seth683"]["email"]
    assert ew.send_test(me, "VIEW-001") == 0
    assert len(sent) == 1 and sent[0][0] == [me] and sent[0][1].startswith("[TEST] ") and "NOBODY ELSE" in sent[0][2]
    assert ew.send_test("stranger@example.com", "VIEW-001") == 2 and len(sent) == 1
    assert ew.send_test(me, "NOPE-1") == 2 and len(sent) == 1


# ----------------------------------------------------------------------------- daily digest

NOW = dt.datetime(2026, 11, 12, 12, 17, tzinfo=dt.timezone.utc)


def _runs(*hours_ago):
    return sorted(NOW - dt.timedelta(hours=h) for h in hours_ago)


def test_watcher_health_ok_when_every_three_hours():
    h = ew.watcher_health(_runs(2, 5, 8, 11, 14, 17, 20, 23), NOW)
    assert h["ran"] == 8 and h["expected"] == 8 and h["ok"]


def test_watcher_health_flags_a_long_gap():
    h = ew.watcher_health(_runs(2, 14, 17, 20, 23), NOW)   # nothing between 2 and 14 hours ago
    assert not h["ok"] and h["longest_gap_hours"] >= 12


def test_watcher_health_flags_no_runs_at_all():
    h = ew.watcher_health([], NOW)
    assert not h["ok"] and h["last"] is None


def test_digest_never_shows_error_messages_and_ignores_local_events():
    catalog, _, _ = cfg()
    rows = [{"env": "prod", "source": "api", "error_type": "PostgresException", "route": "/api/auth/tenants", "session": "s1",
             "correlation": "corr-x", "tenant": "t-x", "message": "SECRET MESSAGE", "exception_values": "SECRET VALUE"},
            {"env": "local", "source": "web", "error_type": "Error", "route": "/"}]
    subject, body = ew.render_digest(NOW, ew.watcher_health(_runs(2, 5, 8, 11, 14, 17, 20, 23), NOW), [], rows,
                                     catalog["entries"], [], "ezofis/ezofis-platform")
    assert "all clear" in subject and "prod" in body and "API-002" in body and "1 events from local or unknown" in body
    assert "PostgresException at /api/auth/tenants" in body and "What these mean" in body and "Unhandled server error" in body
    assert "corr-x" in body and "t-x" in body                     # ids are shown on purpose, for support lookups
    assert "SECRET MESSAGE" not in body and "SECRET VALUE" not in body and "s1" not in body


def test_digest_subject_says_when_something_is_wrong():
    catalog, _, _ = cfg()
    f = ew.Finding("API-001", "prod", "u", "did not answer")
    subject, body = ew.render_digest(NOW, ew.watcher_health([], NOW), [f], None, catalog["entries"], [], "ezofis/ezofis-platform")
    assert "1 problem(s) now" in subject and "watcher missed runs" in subject
    assert "ATTENTION" in body and "PostHog was not read" in body


def test_digest_recipients_are_the_digest_list():
    _, routing, _ = cfg()
    assert set(routing["digest"]) <= set(routing["people"])


def test_web_errors_are_web_010_not_unclassified():
    catalog, _, _ = cfg()
    assert ew.match_entry(catalog["entries"], "web", "TypeError", "/sign-in")["code"] == "WEB-010"
    assert ew.match_entry(catalog["entries"], "web", "Error", "/requests")["code"] == "WEB-010"
    assert ew.match_entry(catalog["entries"], "mobile", "Error", "/")["code"] == "UNCLASSIFIED"


def test_digest_shows_when_and_busiest_places():
    catalog, _, _ = cfg()
    rows = [{"env": "prod", "source": "api", "error_type": "NpgsqlException", "route": "/api/notifications", "ts": "2026-11-11T09:12:33+00:00"},
            {"env": "prod", "source": "api", "error_type": "NpgsqlException", "route": "/api/notifications", "ts": "2026-11-11T04:10:01+00:00"}]
    text = "\n".join(ew.digest_error_lines(rows, catalog["entries"]))
    assert "2 events, 11-11 04:10 to 11-11 09:12 UTC" in text and "2 x api NpgsqlException at /api/notifications" in text


def test_digest_labels_errors_inside_a_maintenance_window_and_links_replay():
    catalog, _, targets = cfg()
    rows = [{"env": "prod", "source": "api", "error_type": "NpgsqlException", "route": "/api/notifications",
             "ts": "2026-11-11T03:10:00+00:00", "session": "sess-b"},
            {"env": "prod", "source": "api", "error_type": "NpgsqlException", "route": "/api/notifications",
             "ts": "2026-11-11T08:00:00+00:00", "session": "sess-a"}]
    text = "\n".join(ew.digest_error_lines(rows, catalog["entries"], targets["maintenance"], "https://us.posthog.com/project/1"))
    assert "1 of 2 during planned maintenance: PostgreSQL 16 to 18 upgrade and scale-back" in text
    assert "Latest session replay: https://us.posthog.com/project/1/replay/sess-b" in text


def test_maintenance_window_matches_only_its_own_env_and_time():
    _, _, targets = cfg()
    w = targets["maintenance"]
    assert ew.maintenance_label("prod", "2026-11-11T03:10:00+00:00", w)
    assert ew.maintenance_label("nonprod", "2026-11-11T03:10:00+00:00", w) is None
    assert ew.maintenance_label("prod", "2026-11-12T03:10:00+00:00", w) is None


def test_digest_gives_support_the_details():
    catalog, _, _ = cfg()
    rows = [{"env": "nonprod", "source": "api", "error_type": "PostgresException", "route": "/api/x", "frame": "Repo.cs:42",
             "ts": "2026-11-11T08:00:00+00:00", "session": "s1", "tenant": "tenant-1", "correlation": "corr-1", "release": "nonprod-abc1234",
             "issue_id": "iss-9"}]
    text = "\n".join(ew.digest_error_lines(rows, catalog["entries"], [], "https://us.posthog.com/project/1", {"API-002": "Aravinthan, Arasu"}))
    for needle in ("Owner: Aravinthan, Arasu", "Release: nonprod-abc1234", "1 sessions, 1 tenants", "[Repo.cs:42]", "tenant-1", "corr-1",
                   "/project/1/error_tracking/iss-9", "/project/1/replay/s1", "Major, auto lane"):
        assert needle in text, needle


def test_alert_email_for_a_posthog_error_has_everything_for_support():
    catalog, _, _ = cfg()
    entry = next(e for e in catalog["entries"] if e["code"] == "API-002")
    rows = [{"env": "prod", "source": "api", "error_type": "PostgresException", "route": "/api/x", "frame": "Repo.cs:42",
             "ts": "2026-11-11T08:00:00+00:00", "session": "s1", "tenant": "tenant-1", "correlation": "corr-1", "release": "prod-abc1234",
             "issue_id": "iss-9"},
            {"env": "prod", "source": "api", "error_type": "PostgresException", "route": "/api/x", "frame": "Repo.cs:42",
             "ts": "2026-11-11T07:00:00+00:00", "session": "s2", "tenant": "tenant-2", "correlation": "corr-2", "release": "prod-abc1234"}]
    f = ew.posthog_findings(rows, catalog["entries"], {"api": {"min_events": 1}}, "1", "https://us.posthog.com")[0]
    _, body = ew.render_email(entry, f, "https://github.com/x/y/issues/9", "x/y", 9, False, ["Aravinthan", "Arasu"])
    for needle in ("Error type: PostgresException", "Route: /api/x", "Code location: Repo.cs:42", "Release: prod-abc1234",
                   "First seen 2026-11-11 07:00 UTC, last seen 2026-11-11 08:00 UTC", "tenant-1", "tenant-2", "corr-1", "corr-2",
                   "/replay/s1", "/replay/s2", "/error_tracking/iss-9", "Also told: Aravinthan, Arasu"):
        assert needle in body, needle


def _queue(codes):
    catalog, routing, _ = cfg()
    entries = {e["code"]: e for e in catalog["entries"]}
    q = [(entries[c], ew.Finding(c, "nonprod", f"target-{i}", "detail"), f"https://github.com/x/y/issues/{i}", i, False)
         for i, c in enumerate(codes, 1)]
    return q, routing


def test_grouped_alerts_send_one_email_to_people_with_the_same_set(monkeypatch):
    q, routing = _queue(["API-002", "API-002", "API-002"])
    sent = []
    monkeypatch.setattr(ew, "send_email", lambda sender, to, subject, body, creds: sent.append((tuple(to), subject, body)))
    ew.notify_grouped(q, "x/y", routing, {"k": "v"})
    assert len(sent) == 1                                     # three problems, one email
    to, subject, body = sent[0]
    assert "3 problems found" in subject and "[nonprod]" in subject and "[MAJOR]" in subject
    assert body.count("PROBLEM ") == 3 and "target-1" in body and "target-3" in body


def test_grouped_alerts_do_not_show_a_person_problems_not_meant_for_them(monkeypatch):
    q, routing = _queue(["API-002", "WEB-010"])
    sent = []
    monkeypatch.setattr(ew, "send_email", lambda sender, to, subject, body, creds: sent.append((set(to), subject)))
    ew.notify_grouped(q, "x/y", routing, {"k": "v"})
    api_only = {routing["people"][p]["email"] for p in routing["areas"]["api"]} - {
        routing["people"][p]["email"] for p in routing["areas"]["web"]}
    for to, subject in sent:                                   # anyone only on the API list never gets a mixed email with web-only items
        if to & api_only:
            assert "WEB-010" not in subject
    everyone = set().union(*(t for t, _ in sent))
    assert everyone == {e for entry, *_ in q for e in ew.recipients(entry, routing)}


def test_single_problem_keeps_the_original_email(monkeypatch):
    q, routing = _queue(["API-002"])
    sent = []
    monkeypatch.setattr(ew, "send_email", lambda sender, to, subject, body, creds: sent.append(subject))
    ew.notify_grouped(q, "x/y", routing, {"k": "v"})
    assert sent == ["[EZOFIS][nonprod][MAJOR] API-002 " + q[0][0]["title"]]


def test_digest_workflow_has_no_github_cron():
    text = (Path(__file__).resolve().parents[3] / ".github/workflows/error-watch-digest.yml").read_text()
    assert "cron:" not in text and "workflow_dispatch" in text


# ---- closing and counting ----

QUIET = {"quiet_close_hours": 72}


def _issue(number, fp="f1", source="posthog", alerted="2026-11-01T00:00:00Z", mark=True, title="x (nonprod)"):
    body = "\n".join([ew.marker("fp", fp), ew.marker("source", source), ew.marker("alerted", alerted)] + ([ew.QUIET_MARK] if mark else []))
    return {"number": number, "body": body, "title": title, "url": f"u/{number}"}


def _closed(items, current=frozenset(), active=frozenset(), cfg_=QUIET):
    return [it["number"] for it, _ in ew.stale_issues(items, set(current), None if active is None else set(active), cfg_, NOW)]


def test_quiet_posthog_issue_closes_and_an_active_one_does_not():
    items = [_issue(1, "quiet"), _issue(2, "active"), _issue(3, "current"), _issue(4, "young", alerted="2026-11-11T00:00:00Z")]
    assert _closed(items, current={"current"}, active={"active"}) == [1]


def test_nothing_quiet_closes_when_posthog_is_unknown_or_closing_is_off():
    assert _closed([_issue(1)], active=None) == []
    assert _closed([_issue(1)], cfg_={"quiet_close_hours": 0}) == []
    assert _closed([_issue(2, source="probe")], active=None) == [2]  # probes behave as before


def test_old_backlog_stays_open_unless_switched_on_and_then_drains_oldest_first():
    items = [_issue(n, f"f{n}", mark=False) for n in (9, 8, 7)]  # newest first, as gh returns them
    assert _closed(items) == []
    assert _closed(items, cfg_={**QUIET, "close_unmarked": True, "max_quiet_closes": 2}) == [7, 8]


def test_duplicates_keep_the_newest_issue():
    assert ew.by_fingerprint([_issue(9), _issue(3)])["f1"]["number"] == 9


def test_active_fingerprints_match_the_ones_findings_get():
    catalog, _, _ = cfg()
    rows = [row(source="api", route=None, frame="x", error_type="PostgresException")]
    assert ew.active_fingerprints(rows, catalog["entries"]) == {pf(rows)[0].fingerprint}


def test_empty_or_failed_posthog_answer_closes_nothing(monkeypatch):
    catalog, _, targets = cfg()
    monkeypatch.setenv("POSTHOG_PERSONAL_API_KEY", "k")
    monkeypatch.setenv("POSTHOG_PROJECT_ID", "1")
    monkeypatch.setattr(ew, "posthog_run", lambda *a: [])
    assert ew.posthog_active(targets, catalog["entries"]) is None
    monkeypatch.setattr(ew, "posthog_run", lambda *a: (_ for _ in ()).throw(OSError("boom")))
    assert ew.posthog_active(targets, catalog["entries"]) is None


def test_issue_text_says_how_it_closes():
    catalog, _, _ = cfg()
    entry = next(e for e in catalog["entries"] if e["code"] == "API-002")
    probe = ew.issue_body(entry, ew.Finding("API-002", "prod", "u", "d"), NOW, 72)
    hog = ew.issue_body(entry, ew.Finding("API-002", "prod", "u", "d", {"source": "posthog"}), NOW, 72)
    assert "probe passes again" in probe and ew.QUIET_MARK not in probe
    assert "after 72 hours" in hog and ew.QUIET_MARK in hog and "probe passes" not in hog


def test_digest_shows_the_total_and_prod_first():
    items = [_issue(n) for n in range(100, 40, -1)] + [_issue(7, title="x (prod)")]
    lines = ew.digest_issue_lines(items)
    assert lines[0] == "  61 open, 1 of them prod." and "#7 " in lines[1]
    assert lines[-1] == "  and 11 more not listed here" and len(lines) == 52
    assert ew.digest_issue_lines([]) == ["  none"]


def test_database_code_and_throw_location_show_in_the_issue_and_digest():
    catalog, _, _ = cfg()
    rows = [row(source="api", error_type="PostgresException", origin="Npgsql.Reader.Next", db_code="42703")]
    f = pf(rows)[0]
    assert "database error 42703; thrown in Npgsql.Reader.Next" in f.detail
    assert f.fingerprint == pf([row(source="api", error_type="PostgresException")])[0].fingerprint
    assert "database error 42703" in "\n".join(ew.digest_error_lines(rows, catalog["entries"]))
    assert "error_db_code" in ew.posthog_query(70)


def test_no_extra_text_when_the_service_reports_neither():
    assert ew._cause(row()) == "" and ew._cause(row(origin="a.js:10")) == ""
