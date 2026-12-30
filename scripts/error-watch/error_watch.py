#!/usr/bin/env python3
"""EZOFIS error watch, phase 1.

Runs probes against prod, nonprod and the shared VM, turns each failing probe into one GitHub issue per problem
(de-duplicated by a fingerprint) and emails the people routing.yaml names. It never changes anything in Azure,
never merges and never deploys. Needs: PyYAML, the `gh` CLI (GH_TOKEN) and, to send mail, the Gmail OAuth secrets.

Usage:
  error_watch.py validate            check catalog.yaml, routing.yaml and targets.yaml
  error_watch.py run [--dry-run]     probe, open/close issues, send alert emails
"""
from __future__ import annotations

import argparse
import base64
import collections
import datetime as dt
import hashlib
import json
import os
import re
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from email.message import EmailMessage
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
ERR_DIR = ROOT / "contracts" / "errors"
LABEL = "error-watch"
KNOWN_CHECKS = {"web_health", "api_route", "agents_health", "viewer_up", "viewer_cert", "ocr_up", "workflow_failed"}
LANES = {"auto", "alert-first"}
SEVERITIES = {"critical", "major", "minor"}


# ----------------------------------------------------------------------------- config

def load_yaml(name: str) -> dict:
    return yaml.safe_load((ERR_DIR / name).read_text(encoding="utf-8"))


def validate(catalog: dict, routing: dict, targets: dict) -> list[str]:
    """Return a list of problems (empty = fine)."""
    problems: list[str] = []
    people = set(routing.get("people", {}))
    areas = routing.get("areas", {})
    for who in routing.get("approvers", []) + routing.get("digest", []):
        if who not in people:
            problems.append(f"routing: {who} is listed but not defined under people")
    for w in targets.get("maintenance", []) or []:
        if not {"env", "start", "end", "label"} <= set(w) or _parse_ts(w.get("start")) is None or _parse_ts(w.get("end")) is None:
            problems.append(f"targets: maintenance window needs env, start, end (UTC, ISO) and label: {w}")
    for area, devs in areas.items():
        for who in devs:
            if who not in people:
                problems.append(f"routing: area {area} lists {who}, who is not under people")
    codes = {e.get("code") for e in catalog.get("entries", [])}
    for section in ("also_notify", "skip_notify"):
        for code, names in routing.get(section, {}).items():
            if code not in codes:
                problems.append(f"routing: {section} names unknown code {code}")
            for who in names:
                if who not in people:
                    problems.append(f"routing: {section} {code} lists {who}, who is not under people")
    seen: set[str] = set()
    for e in catalog.get("entries", []):
        code = e.get("code", "?")
        if code in seen:
            problems.append(f"catalog: duplicate code {code}")
        seen.add(code)
        if code != "UNCLASSIFIED" and not (code.split("-")[0].isalpha() and code.split("-")[0].isupper() and code.split("-")[-1].isdigit()):
            problems.append(f"catalog: {code} is not in AREA-NNN form")
        if e.get("lane") not in LANES:
            problems.append(f"catalog: {code} has lane {e.get('lane')!r}")
        if e.get("severity") not in SEVERITIES:
            problems.append(f"catalog: {code} has severity {e.get('severity')!r}")
        if e.get("area") not in areas:
            problems.append(f"catalog: {code} has area {e.get('area')!r} which is not in routing.yaml")
        for rule in e.get("match", []) or []:
            if not set(rule) <= {"source", "type", "route"} or not rule:
                problems.append(f"catalog: {code} has a match rule with unknown keys {sorted(rule)}")
                continue
            for key in ("type", "route"):
                if key in rule:
                    try:
                        re.compile(rule[key])
                    except re.error:
                        problems.append(f"catalog: {code} match {key} is not a valid pattern")
        if e.get("check") and e["check"] not in KNOWN_CHECKS:
            problems.append(f"catalog: {code} names unknown check {e['check']!r}")
        for k in ("title", "meaning", "check_first"):
            if not e.get(k):
                problems.append(f"catalog: {code} has no {k}")
    for need in ("envs", "shared", "cert_warn_days"):
        if need not in targets:
            problems.append(f"targets: missing {need}")
    if "UNCLASSIFIED" not in seen:
        problems.append("catalog: UNCLASSIFIED entry is required")
    return problems


# ----------------------------------------------------------------------------- findings

@dataclass
class Finding:
    code: str
    env: str          # nonprod | prod | shared
    target: str       # what was probed (a URL or workflow name); never a secret
    detail: str       # short, redacted evidence
    extra: dict = field(default_factory=dict)

    @property
    def fingerprint(self) -> str:
        return fingerprint(self.code, self.env, self.target)


def fingerprint(code: str, env: str, target: str) -> str:
    return hashlib.sha1(f"{code}|{env}|{target}".encode()).hexdigest()[:12]


# ----------------------------------------------------------------------------- probes

def http_get(url: str, timeout: int = 20) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": "ezofis-error-watch/1"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 (fixed https URLs from targets.yaml)
            return r.status, r.read(200_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, ""
    except Exception as e:  # DNS, TLS, timeout, reset
        return 0, f"{type(e).__name__}"


def probe_twice(fn, wait: int = 15):
    """A failure must repeat once, 15 seconds later, before it counts (filters brief restarts)."""
    first = fn()
    if first is None:
        return None
    time.sleep(wait)
    return fn() and first


def check_web_health(env: str, base: str) -> Finding | None:
    def once():
        code, body = http_get(f"{base}/health")
        return None if code == 200 else Finding("WEB-001", env, f"{base}/health", f"HTTP {code or 'no answer'} {body[:60]}".strip())
    return probe_twice(once)


def check_agents_health(env: str, base: str) -> Finding | None:
    def once():
        code, body = http_get(f"{base}/health")
        ok = code == 200 and '"status":"ok"' in body.replace(" ", "")
        return None if ok else Finding("AGENT-001", env, f"{base}/health", f"HTTP {code or 'no answer'}, body missing status ok")
    return probe_twice(once)


def check_api_route(env: str, base: str) -> Finding | None:
    url = f"{base}/api/auth/tenants?email=smoke-check@example.com"

    def once():
        code, body = http_get(url)
        ok = code == 200 and '"tenants"' in body
        return None if ok else Finding("API-001", env, f"{base}/api/auth/tenants", f"HTTP {code or 'no answer'}, expected the tenants answer")
    return probe_twice(once)


def check_viewer_up(base: str) -> Finding | None:
    url = f"{base}/browser/dist/cool.html"

    def once():
        code, _ = http_get(url)
        return None if code == 200 else Finding("VIEW-001", "shared", f"{base}/browser/dist/cool.html", f"HTTP {code or 'no answer'}")
    return probe_twice(once)


def tls_days_left(host: str, port: int, timeout: int = 15) -> int:
    ctx = ssl.create_default_context()
    with socket.create_connection((host, port), timeout=timeout) as sock:
        with ctx.wrap_socket(sock, server_hostname=host) as tls:
            not_after = tls.getpeercert()["notAfter"]
    expires = dt.datetime.fromtimestamp(ssl.cert_time_to_seconds(not_after), dt.timezone.utc)
    return (expires - dt.datetime.now(dt.timezone.utc)).days


def check_viewer_cert(host: str, port: int, warn_days: int) -> Finding | None:
    try:
        days = tls_days_left(host, port)
    except Exception as e:
        return Finding("VIEW-002", "shared", f"{host}:{port}", f"could not read the certificate ({type(e).__name__})")
    if days < warn_days:
        return Finding("VIEW-002", "shared", f"{host}:{port}", f"certificate has {days} days left (warning below {warn_days})")
    return None


def check_ocr_up(host: str, port: int) -> Finding | None:
    def once():
        try:
            tls_days_left(host, port, timeout=15)  # a successful TLS handshake means Caddy and the NAT mapping are alive
            return None
        except Exception as e:
            return Finding("OCR-001", "shared", f"{host}:{port}", f"no TLS answer ({type(e).__name__})")
    return probe_twice(once)


def check_workflows(repo: str, names: list[str], minutes: int = 70) -> list[Finding]:
    """DEP-001: a watched workflow failed on main within the last `minutes` and has not succeeded since."""
    out = gh_json(["api", f"repos/{repo}/actions/runs?branch=main&per_page=50&status=completed"])
    runs = out.get("workflow_runs", []) if isinstance(out, dict) else []
    cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes)
    findings: list[Finding] = []
    for name in names:
        mine = [r for r in runs if r["name"] == name]  # newest first
        if not mine:
            continue
        last = mine[0]
        when = dt.datetime.fromisoformat(last["updated_at"].replace("Z", "+00:00"))
        if last["conclusion"] == "failure" and when >= cutoff:
            findings.append(Finding("DEP-001", "shared", name, f"run {last['id']} failed", {"url": last["html_url"]}))
    return findings


def run_checks(targets: dict, repo: str | None) -> list[Finding]:
    found: list[Finding | None] = []
    for env, cfg in targets["envs"].items():
        found.append(check_web_health(env, cfg["web"]))
        found.append(check_agents_health(env, cfg["web"]))
        found.append(check_api_route(env, cfg["web"]))
    sh = targets["shared"]
    found.append(check_viewer_up(sh["viewer"]))
    found.append(check_viewer_cert(sh["ocr_host"], 9443, targets["cert_warn_days"]))
    found.append(check_ocr_up(sh["ocr_host"], sh["ocr_port"]))
    findings = [f for f in found if f]
    if repo:
        findings += check_workflows(repo, targets.get("watched_workflows", []))
    # web and agents share /health through nginx: if the app is down, one alert is enough
    down = {(f.env) for f in findings if f.code == "WEB-001"}
    return [f for f in findings if not (f.code == "AGENT-001" and f.env in down)]


# ----------------------------------------------------------------------------- PostHog errors (web, API, agents)

POSTHOG_COLUMNS = ["env", "source", "error_type", "exception_types", "route", "frame", "release", "session",
                   "correlation", "tenant", "issue_id", "ts", "origin", "db_code"]


def posthog_query(minutes: int) -> str:
    return (
        "SELECT properties.env, properties.source, properties.error_type, properties.$exception_types, "
        "properties.error_route, properties.error_frame, properties.release, properties.$session_id, "
        "properties.correlation_id, properties.tenant_id, properties.$exception_issue_id, timestamp, "
        "properties.error_origin, properties.error_db_code "
        f"FROM events WHERE event = '$exception' AND timestamp > now() - INTERVAL {int(minutes)} MINUTE "
        "ORDER BY timestamp DESC LIMIT 2000"
    )


def posthog_run(host: str, project_id: str, api_key: str, hogql: str) -> list:
    body = json.dumps({"query": {"kind": "HogQLQuery", "query": hogql}}).encode()
    req = urllib.request.Request(f"{host}/api/projects/{urllib.parse.quote(project_id)}/query/", data=body,
                                 headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 (fixed PostHog host)
        return json.loads(r.read()).get("results", [])


def fetch_posthog_rows(host: str, project_id: str, api_key: str, minutes: int) -> list[dict]:
    results = posthog_run(host, project_id, api_key, posthog_query(minutes))
    return [dict(zip(POSTHOG_COLUMNS, row)) for row in results]


def posthog_diagnose(host: str, project_id: str, api_key: str, minutes: int) -> str:
    """Dry-run aid when no error events are found: event names and counts, and the newest $exception time.
    Event names and times only; no properties, ids or message text."""
    try:
        counts = posthog_run(host, project_id, api_key,
                             f"SELECT event, count() FROM events WHERE timestamp > now() - INTERVAL {int(minutes)} MINUTE "
                             "GROUP BY event ORDER BY count() DESC LIMIT 15")
        newest = posthog_run(host, project_id, api_key, "SELECT max(timestamp), count() FROM events WHERE event = '$exception'")
        now = posthog_run(host, project_id, api_key, "SELECT now()")
        return (f"PostHog diagnose: events in window by name: {[(r[0], r[1]) for r in counts]}; "
                f"all-time $exception (newest, total): {newest[0] if newest else None}; server now: {now[0][0] if now else None}")
    except Exception as e:
        return f"PostHog diagnose failed ({type(e).__name__})"


def _place(row: dict) -> tuple[str, str, str, str]:
    """(env, source, type, route) with the same defaults everywhere, so fingerprints agree."""
    return row.get("env") or "unknown", row.get("source") or "unknown", _first_type(row), row.get("route") or "/"


def _cause(row: dict) -> str:
    """Database error code and throw location, when the service reports them. Not part of the fingerprint."""
    code, origin = row.get("db_code"), row.get("origin")
    return "; ".join(filter(None, [
        f"database error {code}" if code else "",
        f"thrown in {origin}" if origin and origin != row.get("frame") else "",
    ]))


def _first_type(row: dict) -> str:
    if row.get("error_type"):
        return str(row["error_type"])
    raw = row.get("exception_types")
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            raw = [raw]
    return str(raw[0]) if raw else "Error"


def match_entry(entries: list[dict], source: str, etype: str, route: str) -> dict:
    """First catalogue entry whose match rule fits. No rule fits: UNCLASSIFIED."""
    for e in entries:
        for rule in e.get("match", []) or []:
            if "source" in rule and rule["source"] != source:
                continue
            if "type" in rule and not re.search(rule["type"], etype):
                continue
            if "route" in rule and not re.search(rule["route"], route):
                continue
            return e
    return next(e for e in entries if e["code"] == "UNCLASSIFIED")


def posthog_findings(rows: list[dict], entries: list[dict], thresholds: dict, project_id: str, app_host: str) -> list[Finding]:
    """Group error events by (env, source, type, route, frame); one finding per group that passes its threshold."""
    groups: dict[tuple, list[dict]] = collections.defaultdict(list)
    for row in rows:
        place = _place(row)
        if place[0] not in ("prod", "nonprod"):
            continue  # unknown or local sources never raise an alert
        key = (*place, row.get("frame") or "")
        groups[key].append(row)
    out: list[Finding] = []
    for (env, source, etype, route, frame), items in groups.items():
        sessions = {i["session"] for i in items if i.get("session")}
        tenants = {i["tenant"] for i in items if i.get("tenant")}
        need = thresholds.get(source, {})
        if len(sessions) < need.get("min_sessions", 0) or len(items) < need.get("min_events", 1):
            continue
        entry = match_entry(entries, source, etype, route)
        latest = items[0]  # rows arrive newest first
        replay = (f"{app_host}/project/{project_id}/replay/{latest['session']}" if latest.get("session") else "")
        issue = (f"{app_host}/project/{project_id}/error_tracking/{latest['issue_id']}" if latest.get("issue_id") else "")
        detail = (f"{len(items)} events, {len(sessions)} sessions, {len(tenants)} tenants; {source} {etype} at {route}"
                  f"{' (' + frame + ')' if frame else ''}; release {latest.get('release') or 'unknown'}")
        if cause := _cause(latest):
            detail += f"; {cause}"
        out.append(Finding(entry["code"], env, f"{source}:{etype}@{route}", detail,
                           {"source": "posthog", "replay": replay, "posthog_issue": issue,
                            "events": len(items), "sessions": len(sessions), "tenants": len(tenants),
                            "correlation": latest.get("correlation") or "",
                            "etype": etype, "route": route, "frame": frame, "src": source,
                            "release": latest.get("release") or "",
                            "first_seen": min((str(i["ts"]) for i in items if i.get("ts")), default=""),
                            "last_seen": max((str(i["ts"]) for i in items if i.get("ts")), default=""),
                            "tenant_ids": sorted(tenants)[:5],
                            "correlations": list(dict.fromkeys(i["correlation"] for i in items if i.get("correlation")))[:3],
                            "replays": [f"{app_host}/project/{project_id}/replay/{sid}"
                                        for sid in list(dict.fromkeys(i["session"] for i in items if i.get("session")))[:3]]}))
    return out


def posthog_summary(rows: list[dict]) -> str:
    """One log line for dry runs: how many events were read and which fields came back filled.
    Shows the newest event's non-identifier fields only (never ids, messages or emails)."""
    if not rows:
        return "PostHog: 0 error events in the window"
    filled = ", ".join(f"{c}={sum(1 for r in rows if r.get(c) not in (None, '', []))}" for c in POSTHOG_COLUMNS)
    shown = ("env", "source", "error_type", "exception_types", "route", "frame", "release", "ts")
    newest = ", ".join(f"{c}={rows[0].get(c)!r}" for c in shown)
    return f"PostHog: {len(rows)} error events; filled fields: {filled}\n  newest: {newest}"


POSTHOG_ACTIVE_LIMIT = 5000


def posthog_active_query(hours: int) -> str:
    """Every place that reported an error in the last `hours`, however few events: thresholds decide what opens an issue,
    not what counts as quiet."""
    return (
        "SELECT properties.env, properties.source, properties.error_type, properties.$exception_types, properties.error_route "
        f"FROM events WHERE event = '$exception' AND timestamp > now() - INTERVAL {int(hours)} HOUR "
        f"GROUP BY 1, 2, 3, 4, 5 LIMIT {POSTHOG_ACTIVE_LIMIT}"
    )


def active_fingerprints(rows: list[dict], entries: list[dict]) -> set[str]:
    out = set()
    for row in rows:
        env, source, etype, route = _place(row)
        code = match_entry(entries, source, etype, route)["code"]
        out.add(fingerprint(code, env, f"{source}:{etype}@{route}"))
    return out


def posthog_active(targets: dict, entries: list[dict]) -> set[str] | None:
    """Fingerprints still erroring inside the quiet window. None means unknown, and then nothing is closed."""
    key, project = os.environ.get("POSTHOG_PERSONAL_API_KEY"), os.environ.get("POSTHOG_PROJECT_ID")
    cfg = targets.get("posthog", {})
    hours = cfg.get("quiet_close_hours", 0)
    if not (key and project and hours):
        return None
    try:
        results = posthog_run(cfg.get("app_host", "https://us.posthog.com"), project, key, posthog_active_query(hours))
    except Exception as e:
        print(f"::warning::PostHog query failed ({type(e).__name__}); no quiet issues closed this run")
        return None
    # No errors at all for days more likely means reporting is broken than that everything is fixed.
    if not results or len(results) >= POSTHOG_ACTIVE_LIMIT:
        print(f"PostHog returned {len(results)} active places; no quiet issues closed this run")
        return None
    return active_fingerprints([dict(zip(("env", "source", "error_type", "exception_types", "route"), r)) for r in results], entries)


def run_posthog(targets: dict, entries: list[dict]) -> list[Finding]:
    key, project = os.environ.get("POSTHOG_PERSONAL_API_KEY"), os.environ.get("POSTHOG_PROJECT_ID")
    cfg = targets.get("posthog", {})
    if not (key and project and cfg):
        print("PostHog source skipped: POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID not set")
        return []
    host = cfg.get("app_host", "https://us.posthog.com")
    try:
        rows = fetch_posthog_rows(host, project, key, cfg.get("window_minutes", 70))
    except Exception as e:  # a PostHog outage must not stop the probes
        print(f"::warning::PostHog query failed ({type(e).__name__}); error events skipped this run")
        return []
    print(posthog_summary(rows))
    if not rows and os.environ.get("ERROR_WATCH_DIAGNOSE"):
        print(posthog_diagnose(host, project, key, cfg.get("window_minutes", 70)))
    return posthog_findings(rows, entries, cfg.get("thresholds", {}), project, host)


# ----------------------------------------------------------------------------- GitHub issues (gh CLI)

def gh(args: list[str], stdin: str | None = None) -> str:
    r = subprocess.run(["gh", *args], input=stdin, capture_output=True, text=True, check=False)
    if r.returncode != 0:
        raise RuntimeError(f"gh {' '.join(args[:3])} failed: {r.stderr.strip()[:300]}")
    return r.stdout


def gh_json(args: list[str]):
    return json.loads(gh(args) or "null")


def marker(key: str, value: str) -> str:
    return f"<!-- {key}:{value} -->"


def read_marker(body: str, key: str) -> str | None:
    tag = f"<!-- {key}:"
    i = body.find(tag)
    if i < 0:
        return None
    j = body.find(" -->", i)
    return body[i + len(tag):j] if j > 0 else None


ISSUE_LIMIT = 5000  # gh pages through the list; high enough to mean "all of them"
QUIET_MARK = "<!-- autoclose:quiet -->"  # only issues carrying this are closed for being quiet, unless close_unmarked is on


def list_open_issues(repo: str, fields: str) -> list[dict]:
    """All open error-watch issues, newest first."""
    return gh_json(["issue", "list", "--repo", repo, "--label", LABEL, "--state", "open", "--limit", str(ISSUE_LIMIT), "--json", fields]) or []


def by_fingerprint(items: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for it in items:
        if fp := read_marker(it["body"] or "", "fp"):
            out.setdefault(fp, it)  # duplicates exist: keep the newest
    return out


def close_note(hours: int) -> str:
    return f"This issue closes by itself after {hours} hours with no matching error in PostHog."


def stale_issues(items: list[dict], current: set[str], active: set[str] | None, cfg: dict, now: dt.datetime) -> list[tuple[dict, str]]:
    """(issue, closing comment) for every open issue that can be closed now."""
    hours = cfg.get("quiet_close_hours", 0)
    probes, quiet = [], []
    for it in items:
        body = it["body"] or ""
        fp = read_marker(body, "fp")
        if not fp or fp in current:
            continue
        source = read_marker(body, "source")
        if source == "probe":
            probes.append((it, f"Probe passes again at {now:%Y-%m-%d %H:%M} UTC. Closing."))
        elif source == "posthog" and hours and active is not None and fp not in active:
            if QUIET_MARK not in body and not cfg.get("close_unmarked", False):
                continue
            # An issue younger than the window, or alerted inside it, has not been quiet for long enough.
            alerted = read_marker(body, "alerted")
            if not alerted or now - _parse_ts(alerted) < dt.timedelta(hours=hours):
                continue
            quiet.append((it, f"No matching error in PostHog for {hours} hours (checked {now:%Y-%m-%d %H:%M} UTC). "
                              "Closing; if it comes back, a new issue is opened."))
    return probes + quiet[::-1][:cfg.get("max_quiet_closes", 25)]  # oldest first, a few per run


def ensure_labels(repo: str) -> None:
    for name, color in ((LABEL, "5319E7"), ("env: prod", "B60205"), ("env: nonprod", "0E8A16"), ("env: shared", "FBCA04"),
                        ("lane: auto", "C5DEF5"), ("lane: alert-first", "D93F0B")):
        subprocess.run(["gh", "label", "create", name, "--repo", repo, "--color", color, "--force"], capture_output=True, text=True, check=False)


def issue_title(entry: dict, f: Finding) -> str:
    return f"[{f.code}] {entry['title']} ({f.env})"


def issue_body(entry: dict, f: Finding, now: dt.datetime, quiet_hours: int = 0) -> str:
    source = f.extra.get("source", "probe")
    if source != "posthog":
        closing, marks = "This issue closes by itself when the probe passes again.", []
    elif quiet_hours:
        closing, marks = close_note(quiet_hours), [QUIET_MARK]
    else:
        closing, marks = "A person closes this issue once it is fixed.", []
    return "\n".join([
        f"**{entry['title']}** in **{f.env}**",
        "",
        f"- Code: `{f.code}`  ·  severity: {entry['severity']}  ·  lane: **{entry['lane']}**  ·  area: {entry['area']}",
        f"- Probe target: `{f.target}`",
        f"- Evidence: {f.detail}",
        f"- First seen: {now:%Y-%m-%d %H:%M} UTC",
        "",
        f"What it means: {entry['meaning']}",
        "",
        f"Check first: {entry['check_first']}",
        "",
        ("**Alert-first:** a person decides before anyone starts a fix." if entry["lane"] == "alert-first"
         else "Auto lane: a developer picks this up (later Claude, with review)."),
        "",
        f"{closing} Opened by `scripts/error-watch`.",
        marker("fp", f.fingerprint), marker("source", source), marker("alerted", now.strftime("%Y-%m-%dT%H:%M:%SZ")), *marks,
    ])


# ----------------------------------------------------------------------------- routing and email

def recipients(entry: dict, routing: dict) -> list[str]:
    who = list(routing["areas"].get(entry["area"], []))
    if entry["lane"] == "alert-first" or entry["severity"] == "critical":
        who += routing["approvers"]
    who += routing.get("also_notify", {}).get(entry["code"], [])
    skip = set(routing.get("skip_notify", {}).get(entry["code"], []))
    who = [w for w in who if w not in skip]
    seen, out = set(), []
    for w in who:
        email = routing["people"][w]["email"]
        if email.lower() not in seen:  # the same person can be listed under two ids
            seen.add(email.lower())
            out.append(email)
    return out


def render_email(entry: dict, f: Finding, issue_url: str, repo: str, number: int | None, recurring: bool = False,
                 notified: list[str] | None = None) -> tuple[str, str]:
    sev = entry["severity"].upper()
    subject = f"[EZOFIS][{f.env}][{sev}] {f.code} {entry['title']}" + (" (still failing)" if recurring else "")
    prompt = (f"Read issue {number} in {repo} and the {entry['code']} entry in contracts/errors/catalog.yaml: failing test first, "
              "smallest fix, run the tests, open a draft PR."
              if number else f"Open the issue and read the {entry['code']} entry in contracts/errors/catalog.yaml.")
    lane_line = ("ALERT-FIRST: a person decides before anyone starts a fix. Do not start a fix until an approver says so."
                 if entry["lane"] == "alert-first" else "Auto lane: a developer can pick this up now.")
    x = f.extra
    told = ("\n   Also told: " + ", ".join(notified)) if notified else ""
    facts, seen_line = "", (f"Seen by the watcher at {dt.datetime.now(dt.timezone.utc):%Y-%m-%d %H:%M} UTC. "
                            "It repeated on a second try 15 seconds later.")
    if x.get("source") == "posthog":
        shown = lambda ts: str(ts).replace("T", " ")[:16]  # noqa: E731
        facts = "\n   ".join(filter(None, [
            f"Error type: {x['etype']}    Source: {x['src']}    Route: {x['route']}",
            f"Code location: {x['frame']}" if x.get("frame") else "Code location: not captured",
            f"Release: {x['release'] or 'unknown'}    First seen {shown(x['first_seen'])} UTC, last seen {shown(x['last_seen'])} UTC",
        ]))
        facts = "\n   " + facts
        seen_line = f"Found by the watcher at {dt.datetime.now(dt.timezone.utc):%Y-%m-%d %H:%M} UTC from the error events reported to PostHog."
        affected_lines = [f"{x['events']} events from {x['sessions']} sessions and {x['tenants']} tenants in the last 3 hours."]
        if x.get("tenant_ids"):
            more = " and more" if x["tenants"] > len(x["tenant_ids"]) else ""
            affected_lines.append("Tenant ids (opaque, for support lookups): " + ", ".join(x["tenant_ids"]) + more)
        affected = "\n   ".join(affected_lines)
        replays = x.get("replays") or ([x["replay"]] if x.get("replay") else [])
        replay_text = "\n   ".join(filter(None, [
            ("Session replays (newest first):\n     " + "\n     ".join(replays)) if replays
            else "No browser session for this error (server side). The correlation ids below find it in the service logs.",
            f"PostHog error group: {x['posthog_issue']}" if x.get("posthog_issue") else "",
            ("Correlation ids (search the service logs): " + ", ".join(x["correlations"])) if x.get("correlations")
            else (f"Correlation id (search the service logs): {x['correlation']}" if x.get("correlation") else ""),
        ]))
    else:
        affected = ("Everyone in " + f.env + " until this is fixed." if f.env in ("prod", "nonprod") and entry["severity"] == "critical"
                    else "See the check description above. This probe does not identify tenants.")
        replay_text = "Not applicable to this kind of problem (a probe, not a user session)."
    body = f"""{entry['title']}
Environment: {f.env}    Code: {f.code}    Severity: {entry['severity']}    Area: {entry['area']}

1. WHAT AND WHERE
   {entry['meaning']}
   Probe target: {f.target}
   Evidence: {f.detail}{facts}
   {seen_line}

2. WHO IS AFFECTED
   {affected}

3. TRIAGE
   {lane_line}
   Check first: {entry['check_first']}{told}

4. SESSION REPLAY
   {replay_text}

5. PICK-UP PACK
   Issue: {issue_url}
   Prompt for Claude: "{prompt}"

This email carries what is needed to check and fix: opaque tenant and correlation ids, never client names, error messages or personal data. Reply to the issue, not to this address.
"""
    return subject, body


def gmail_access_token(client_id: str, client_secret: str, refresh_token: str) -> str:
    data = urllib.parse.urlencode({"client_id": client_id, "client_secret": client_secret,
                                   "refresh_token": refresh_token, "grant_type": "refresh_token"}).encode()
    with urllib.request.urlopen(urllib.request.Request("https://oauth2.googleapis.com/token", data=data), timeout=20) as r:  # noqa: S310
        return json.loads(r.read())["access_token"]


def send_email(sender: str, to: list[str], subject: str, body: str, creds: dict[str, str]) -> None:
    msg = EmailMessage()
    msg["From"], msg["To"], msg["Subject"] = sender, ", ".join(to), subject
    msg.set_content(body)
    token = gmail_access_token(creds["GOOGLE_CLIENT_ID"], creds["GOOGLE_CLIENT_SECRET"], creds["GOOGLE_REFRESH_TOKEN"])
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    req = urllib.request.Request("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
                                 data=json.dumps({"raw": raw}).encode(),
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30):  # noqa: S310
        pass


def gmail_creds() -> dict[str, str] | None:
    keys = ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN")
    got = {k: os.environ.get(k, "") for k in keys}
    return got if all(got.values()) else None


def realert_due(body: str, hours: int, now: dt.datetime) -> bool:
    last = read_marker(body, "alerted")
    if not last:
        return True
    when = dt.datetime.strptime(last, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)
    return now - when >= dt.timedelta(hours=hours)


# ----------------------------------------------------------------------------- main run

def run(dry: bool) -> int:
    catalog, routing, targets = load_yaml("catalog.yaml"), load_yaml("routing.yaml"), load_yaml("targets.yaml")
    problems = validate(catalog, routing, targets)
    if problems:
        print("\n".join(problems))
        return 2
    entries = {e["code"]: e for e in catalog["entries"]}
    repo = os.environ.get("GITHUB_REPOSITORY")
    findings = run_checks(targets, repo) + run_posthog(targets, catalog["entries"])
    now = dt.datetime.now(dt.timezone.utc)
    print(f"{len(findings)} problem(s) found")
    for f in findings:
        print(f"  {f.code} {f.env} {f.target}: {f.detail}")
    cfg = targets.get("posthog", {})
    quiet_hours = cfg.get("quiet_close_hours", 0)
    current = {f.fingerprint for f in findings}
    if dry or not repo:
        if repo:
            items = list_open_issues(repo, "number,body")
            would = stale_issues(items, current, posthog_active(targets, catalog["entries"]), cfg, now)
            print(f"{len(items)} open issues; would close {len(would)}: {[it['number'] for it, _ in would]}")
        print("dry run: no issues, no email")
        return 0

    ensure_labels(repo)
    items = list_open_issues(repo, "number,body,title,url")
    opened = by_fingerprint(items)
    creds = gmail_creds()
    if not creds:
        print("Gmail secrets are not set: issues are updated, no email is sent")
    queue: list[tuple] = []  # (entry, finding, issue url, issue number, recurring): sent as ONE email per recipient group below

    for f in findings:
        entry = entries[f.code]
        existing = opened.get(f.fingerprint)
        if existing is None:
            out = gh(["issue", "create", "--repo", repo, "--title", issue_title(entry, f), "--body", issue_body(entry, f, now, quiet_hours),
                      "--label", f"{LABEL},env: {f.env},lane: {entry['lane']}"]).strip()
            number = int(out.rsplit("/", 1)[-1])
            print(f"opened issue {number} for {f.code} {f.env}")
            queue.append((entry, f, out, number, False))
        elif realert_due(existing["body"] or "", routing["limits"]["realert_hours"], now):
            new_body = (existing["body"] or "").replace(f"<!-- alerted:{read_marker(existing['body'] or '', 'alerted')} -->",
                                                        marker("alerted", now.strftime("%Y-%m-%dT%H:%M:%SZ")))
            if quiet_hours and f.extra.get("source") == "posthog" and QUIET_MARK not in new_body:
                # An older issue that is failing again joins the automatic closing.
                new_body = new_body.replace("This issue closes by itself when the probe passes again.", close_note(quiet_hours))
                new_body += "\n" + QUIET_MARK
            gh(["issue", "edit", str(existing["number"]), "--repo", repo, "--body", new_body])
            gh(["issue", "comment", str(existing["number"]), "--repo", repo, "--body", f"Still failing at {now:%Y-%m-%d %H:%M} UTC. {f.detail}"])
            queue.append((entry, f, existing["url"], existing["number"], True))

    for issue, comment in stale_issues(items, current, posthog_active(targets, catalog["entries"]), cfg, now):
        try:
            gh(["issue", "comment", str(issue["number"]), "--repo", repo, "--body", comment])
            gh(["issue", "close", str(issue["number"]), "--repo", repo])
            print(f"closed issue {issue['number']} (recovered)")
        except RuntimeError as e:  # a failed close must not stop the alert emails
            print(f"::warning::{e}")
    notify_grouped(queue, repo, routing, creds)
    return 0


SEVERITY_ORDER = ["critical", "major", "minor"]


def render_grouped(items: list[tuple], repo: str, notified: list[str]) -> tuple[str, str]:
    """One email for several problems found in the same run: a summary list first, then each problem in full."""
    items = sorted(items, key=lambda i: (SEVERITY_ORDER.index(i[0]["severity"]) if i[0]["severity"] in SEVERITY_ORDER else 9, i[1].env, i[1].code))
    worst = items[0][0]["severity"].upper()
    envs = ", ".join(sorted({i[1].env for i in items}))
    subject = f"[EZOFIS][{envs}][{worst}] {len(items)} problems found by the watcher"
    lines = []
    for entry, f, _url, number, recurring in items:
        x = f.extra
        size = f" ({x['events']} events, {x['sessions']} sessions, {x['tenants']} tenants)" if x.get("source") == "posthog" else ""
        lines.append(f"  {entry['severity'].upper():8} {f.env:8} {f.code:10} {f.target}{size}" + (" - still failing" if recurring else "")
                     + (f" - issue {number}" if number else ""))
    parts = [f"The watcher found {len(items)} problems at {dt.datetime.now(dt.timezone.utc):%Y-%m-%d %H:%M} UTC. Summary, then the full detail of each.\n"
             + "\n".join(lines)]
    for n, (entry, f, url, number, recurring) in enumerate(items, 1):
        _, body = render_email(entry, f, url, repo, number, recurring, notified)
        parts.append(f"{'=' * 70}\nPROBLEM {n} OF {len(items)}\n{'=' * 70}\n{body}")
    return subject, "\n".join(parts)


def notify_grouped(queue: list[tuple], repo: str, routing: dict, creds) -> None:
    """Each person gets ONE email per run listing the problems meant for them. People who get the same set share one message."""
    if not queue:
        return
    names = {p["email"].lower(): p["name"] for p in routing["people"].values()}
    wanted: dict[str, list[int]] = {}
    for idx, (entry, *_rest) in enumerate(queue):
        for email in recipients(entry, routing):
            wanted.setdefault(email, []).append(idx)
    groups: dict[tuple, list[str]] = {}
    for email, idxs in wanted.items():
        groups.setdefault(tuple(idxs), []).append(email)
    for idxs, to in groups.items():
        items = [queue[i] for i in idxs]
        told = [names.get(e.lower(), e) for e in to]
        if len(items) == 1:
            entry, f, url, number, recurring = items[0]
            subject, body = render_email(entry, f, url, repo, number, recurring, told)
        else:
            subject, body = render_grouped(items, repo, told)
        if not creds:
            print(f"email skipped (no Gmail secrets): would go to {len(to)} people: {subject}")
            continue
        try:
            send_email(routing["sender"], to, subject, body, creds)
            print(f"email sent to {len(to)} people: {subject}")
        except Exception as e:  # never let a mail failure stop the watcher
            print(f"::warning::email failed ({type(e).__name__}); the issues are still open")


def notify(entry, f, url, repo, number, routing, creds, recurring) -> None:
    to = recipients(entry, routing)
    names = {p["email"].lower(): p["name"] for p in routing["people"].values()}
    subject, body = render_email(entry, f, url, repo, number, recurring, [names.get(e.lower(), e) for e in to])
    if not creds:
        print(f"email skipped (no Gmail secrets): would go to {len(to)} people: {subject}")
        return
    try:
        send_email(routing["sender"], to, subject, body, creds)
        print(f"email sent to {len(to)} people: {subject}")
    except Exception as e:  # never let a mail failure stop the watcher
        print(f"::warning::email failed ({type(e).__name__}); the issue is still open")


def send_test(to: str, code: str) -> int:
    """Send one sample alert to ONE address, to prove the Gmail sender and the layout. No issue is opened, nobody else is mailed.
    The address must be someone listed in routing.yaml."""
    catalog, routing = load_yaml("catalog.yaml"), load_yaml("routing.yaml")
    known = {p["email"].lower() for p in routing["people"].values()}
    if to.lower() not in known:
        print(f"refused: {to} is not listed in routing.yaml")
        return 2
    entry = next((e for e in catalog["entries"] if e["code"] == code), None)
    if entry is None:
        print(f"unknown code {code}")
        return 2
    creds = gmail_creds()
    if not creds:
        print("Gmail secrets are not set")
        return 2
    f = Finding(code, "nonprod", "TEST", "This is a TEST of the error watch. Nothing is wrong.")
    repo = os.environ.get("GITHUB_REPOSITORY", "ezofis/ezofis-platform")
    subject, body = render_email(entry, f, f"https://github.com/{repo}/actions/workflows/error-watch.yml", repo, None)
    send_email(routing["sender"], [to], "[TEST] " + subject, "THIS IS A TEST. NOBODY ELSE WAS EMAILED.\n\n" + body, creds)
    print(f"test email sent to one address: [TEST] {subject}")
    return 0


# ----------------------------------------------------------------------------- daily digest

DIGEST_WINDOW_HOURS = 24
WATCH_EVERY_HOURS = 3


def watcher_run_times(repo: str, since: dt.datetime) -> list[dt.datetime]:
    """Start times of real watcher runs that finished successfully since `since`: GitHub-scheduled or dispatched by the Azure
    timer. Manual dry runs and test emails (told apart by the run title) and pull-request runs do not count."""
    out = gh_json(["api", "-X", "GET", f"repos/{repo}/actions/workflows/error-watch.yml/runs",
                   "-f", "per_page=100", "-f", f"created=>={since:%Y-%m-%dT%H:%M:%SZ}"]) or {}
    times = []
    for r in out.get("workflow_runs", []):
        title = (r.get("display_title") or "").lower()
        if r.get("conclusion") != "success" or r.get("event") not in ("schedule", "workflow_dispatch"):
            continue
        if "dry run" in title or "test email" in title:
            continue
        times.append(dt.datetime.strptime(r["created_at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc))
    return sorted(times)


def watcher_health(times: list[dt.datetime], now: dt.datetime, window_hours: int = DIGEST_WINDOW_HOURS,
                   every_hours: int = WATCH_EVERY_HOURS) -> dict:
    """How many scheduled runs happened against how many were due, and the longest stretch nobody was checking."""
    start = now - dt.timedelta(hours=window_hours)
    points = [start, *times, now]
    longest = max((b - a) for a, b in zip(points, points[1:])).total_seconds() / 3600
    expected = window_hours // every_hours
    return {"ran": len(times), "expected": expected, "last": times[-1] if times else None, "longest_gap_hours": longest,
            "ok": len(times) >= expected - 1 and longest <= every_hours + 1.5}


def _when(ts) -> str:
    """'11-11 09:12' from a PostHog timestamp string (ISO or space separated)."""
    return str(ts).replace("T", " ")[5:16]


def _parse_ts(ts) -> dt.datetime | None:
    try:
        when = dt.datetime.fromisoformat(str(ts).replace("Z", "+00:00").replace(" ", "T"))
    except ValueError:
        return None
    return when if when.tzinfo else when.replace(tzinfo=dt.timezone.utc)


def maintenance_label(env: str, ts, windows: list[dict]) -> str | None:
    """Label of the planned maintenance window (targets.yaml) this event fell inside, if any."""
    when = _parse_ts(ts)
    if when is None:
        return None
    for w in windows or []:
        if w["env"] == env and _parse_ts(w["start"]) <= when <= _parse_ts(w["end"]):
            return w["label"]
    return None


def digest_error_lines(rows: list[dict], entries: list[dict], maintenance: list[dict] | None = None,
                       ph_base: str = "", owners: dict[str, str] | None = None) -> list[str]:
    """Reported errors by environment and catalogue code, with what a developer or support person needs: how many, when, release,
    who owns the area, the busiest places with their code location, how many fell inside a planned maintenance window, affected
    tenants (opaque ids), correlation ids, and PostHog links (error group and session replay). No messages, no client data.
    `ph_base` is e.g. https://us.posthog.com/project/722825."""
    titles = {e["code"]: e for e in entries}
    groups: dict[tuple, dict] = {}
    other = 0
    for row in rows:
        env = row.get("env") or "unknown"
        if env not in ("prod", "nonprod"):
            other += 1
            continue
        source, route, etype = row.get("source") or "unknown", row.get("route") or "/", _first_type(row)
        code = match_entry(entries, source, etype, route)["code"]
        g = groups.setdefault((env, code), {"n": 0, "ts": [], "places": collections.Counter(), "maint": collections.Counter(),
                                            "labels": {}, "frames": {}, "causes": {}, "replay": "", "issue": "", "tenants": set(),
                                            "sessions": set(), "releases": collections.Counter(), "corr": []})
        g["n"] += 1
        if row.get("ts"):
            g["ts"].append(str(row["ts"]))
        place = (source, etype, route)
        g["places"][place] += 1
        if row.get("frame"):
            g["frames"].setdefault(place, row["frame"])
        if cause := _cause(row):
            g["causes"].setdefault(place, cause)
        label = maintenance_label(env, row.get("ts"), maintenance or [])
        if label:
            g["maint"][place] += 1
            g["labels"][place] = label
        if row.get("tenant"):
            g["tenants"].add(row["tenant"])
        if row.get("session"):
            g["sessions"].add(row["session"])
        if row.get("release"):
            g["releases"][row["release"]] += 1
        if row.get("correlation") and row["correlation"] not in g["corr"] and len(g["corr"]) < 3:
            g["corr"].append(row["correlation"])
        if ph_base and not g["replay"] and row.get("session"):   # rows arrive newest first
            g["replay"] = f"{ph_base}/replay/{row['session']}"
        if ph_base and not g["issue"] and row.get("issue_id"):
            g["issue"] = f"{ph_base}/error_tracking/{row['issue_id']}"
    lines: list[str] = []
    for (env, code), g in sorted(groups.items()):
        entry = titles[code]
        span = f", {_when(min(g['ts']))} to {_when(max(g['ts']))} UTC" if g["ts"] else ""
        lines.append(f"  {env}  {code}  {entry['title']}: {g['n']} events{span}")
        who = f"  Owner: {owners[code]}." if owners and owners.get(code) else ""
        rel = f" Release: {g['releases'].most_common(1)[0][0]}." if g["releases"] else ""
        lines.append(f"      {entry['severity'].capitalize()}, {entry['lane']} lane.{who}{rel} "
                     f"{len(g['sessions'])} sessions, {len(g['tenants'])} tenants.")
        top = g["places"].most_common(3)
        for place, n in top:
            source, etype, route = place
            frame = f" [{g['frames'][place]}]" if place in g["frames"] else ""
            note = f"  ({g['maint'][place]} of {n} during planned maintenance: {g['labels'][place]})" if g["maint"][place] else ""
            lines.append(f"      {n} x {source} {etype} at {route}{frame}{note}")
            if place in g["causes"]:
                lines.append(f"          {g['causes'][place]}")
        if len(g["places"]) > len(top):
            lines.append(f"      and {len(g['places']) - len(top)} more place(s)")
        if g["tenants"]:
            more = " and more" if len(g["tenants"]) > 5 else ""
            lines.append("      Tenant ids (opaque, for support): " + ", ".join(sorted(g["tenants"])[:5]) + more)
        if g["corr"]:
            lines.append("      Correlation ids (search the service logs): " + ", ".join(g["corr"]))
        if g["issue"]:
            lines.append(f"      PostHog error group: {g['issue']}")
        if g["replay"]:
            lines.append(f"      Latest session replay: {g['replay']}")
    codes = sorted({code for _, code in groups})
    if codes:
        lines += ["", "  What these mean:"]
        lines += [f"  {c}: {titles[c]['meaning']} Check first: {titles[c]['check_first']}" for c in codes]
    if other:
        lines.append(f"  ({other} events from local or unknown sources are ignored)")
    return lines or ["  none"]


DIGEST_ISSUE_LINES = 50


def digest_issue_lines(issues: list[dict]) -> list[str]:
    """Total first, then prod before the rest (newest first within each), and say how many are left out."""
    if not issues:
        return ["  none"]
    ordered = sorted(issues, key=lambda i: not i["title"].endswith("(prod)"))  # stable: keeps newest first
    prod = sum(i["title"].endswith("(prod)") for i in issues)
    lines = [f"  {len(issues)} open, {prod} of them prod."]
    lines += [f"  #{i['number']} {i['title']}  {i['url']}" for i in ordered[:DIGEST_ISSUE_LINES]]
    if len(issues) > DIGEST_ISSUE_LINES:
        lines.append(f"  and {len(issues) - DIGEST_ISSUE_LINES} more not listed here")
    return lines


def render_digest(now: dt.datetime, health: dict, findings: list[Finding], rows: list[dict] | None, entries: list[dict],
                  issues: list[dict], repo: str, maintenance: list[dict] | None = None,
                  ph_base: str = "", owners: dict[str, str] | None = None) -> tuple[str, str]:
    problems = []
    if findings:
        problems.append(f"{len(findings)} problem(s) now")
    if not health["ok"]:
        problems.append("watcher missed runs")
    subject = f"[EZOFIS] Daily digest {now:%Y-%m-%d}: " + (", ".join(problems) if problems else "all clear")
    last = f"{health['last']:%Y-%m-%d %H:%M} UTC" if health["last"] else "none in this period"
    watch_line = (f"{health['ran']} runs in the last {DIGEST_WINDOW_HOURS} hours ({health['expected']} are due on the 3-hour schedule); "
                  f"last run {last}; longest stretch with no check: {health['longest_gap_hours']:.1f} hours.")
    if not health["ok"]:
        watch_line += ("\n  ATTENTION: there was a stretch with no check (GitHub can skip scheduled runs), "
                       "so errors in that stretch may not have been alerted.")
    if rows is None:
        err_lines = ["  PostHog was not read (key or project id missing, or the query failed)."]
    else:
        err_lines = digest_error_lines(rows, entries, maintenance, ph_base, owners)
        if len(rows) >= 2000:
            err_lines.append("  (2000 events is the most this digest reads; there may be more)")
    now_lines = [f"  {f.code} {f.env}: {f.detail}" for f in findings] or ["  All probes pass: web, API, agents, viewer, OCR."]
    issue_lines = digest_issue_lines(issues)
    body = f"""EZOFIS daily digest for {now:%A %d %B %Y}, covering the last {DIGEST_WINDOW_HOURS} hours.

1. RIGHT NOW
{chr(10).join(now_lines)}

2. ERRORS REPORTED IN THE LAST {DIGEST_WINDOW_HOURS} HOURS (web, API, agents; PostHog)
{chr(10).join(err_lines)}

3. OPEN ERROR-WATCH ISSUES
{chr(10).join(issue_lines)}

4. IS THE WATCHER RUNNING
  {watch_line}

Alerts for new problems arrive as separate emails. Ids shown are opaque tenant and correlation ids for support lookups: never client names, error messages or personal data.
Watcher runs: https://github.com/{repo}/actions/workflows/error-watch.yml
"""
    return subject, body


def run_digest(dry: bool, to: str | None) -> int:
    catalog, routing, targets = load_yaml("catalog.yaml"), load_yaml("routing.yaml"), load_yaml("targets.yaml")
    problems = validate(catalog, routing, targets)
    if problems:
        print("\n".join(problems))
        return 2
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not repo:
        print("GITHUB_REPOSITORY is not set")
        return 2
    now = dt.datetime.now(dt.timezone.utc)
    findings = run_checks(targets, repo)
    rows = None
    key, project, cfg = os.environ.get("POSTHOG_PERSONAL_API_KEY"), os.environ.get("POSTHOG_PROJECT_ID"), targets.get("posthog", {})
    if key and project and cfg:
        try:
            rows = fetch_posthog_rows(cfg.get("app_host", "https://us.posthog.com"), project, key, DIGEST_WINDOW_HOURS * 60)
        except Exception as e:  # the digest must still go out without PostHog
            print(f"::warning::PostHog query failed ({type(e).__name__}); digest sent without error counts")
    issues = list_open_issues(repo, "number,title,url")
    health = watcher_health(watcher_run_times(repo, now - dt.timedelta(hours=DIGEST_WINDOW_HOURS)), now)
    people = routing["people"]
    ph_base = f"{cfg.get('app_host', 'https://us.posthog.com')}/project/{project}" if (key and project and cfg) else ""
    owners = {e["code"]: ", ".join(people[w]["name"] for w in routing["areas"].get(e["area"], [])) for e in catalog["entries"]}
    subject, body = render_digest(now, health, findings, rows, catalog["entries"], issues, repo,
                                  targets.get("maintenance", []), ph_base, owners)
    people = routing["people"]
    if to:
        known = {p["email"].lower() for p in people.values()}
        if to.lower() not in known:
            print(f"refused: {to} is not listed in routing.yaml")
            return 2
        recipients_ = [to]
        subject = "[TEST] " + subject
    else:
        recipients_ = list(dict.fromkeys(people[w]["email"] for w in routing.get("digest", [])))
    if dry:
        print(f"dry run: would send to {len(recipients_)} people\nSubject: {subject}\n\n{body}")
        return 0
    creds = gmail_creds()
    if not creds:
        print("Gmail secrets are not set")
        return 2
    send_email(routing["sender"], recipients_, subject, body, creds)
    print(f"digest sent to {len(recipients_)} people: {subject}")
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("validate")
    t = sub.add_parser("send-test")
    t.add_argument("--to", required=True)
    t.add_argument("--code", default="VIEW-001")
    r = sub.add_parser("run")
    r.add_argument("--dry-run", action="store_true")
    d = sub.add_parser("digest")
    d.add_argument("--dry-run", action="store_true")
    d.add_argument("--to", default=None, help="send ONLY to this address (must be in routing.yaml), subject marked [TEST]")
    a = ap.parse_args(argv)
    if a.cmd == "validate":
        problems = validate(load_yaml("catalog.yaml"), load_yaml("routing.yaml"), load_yaml("targets.yaml"))
        print("\n".join(problems) if problems else "catalogue, routing and targets are valid")
        return 2 if problems else 0
    if a.cmd == "send-test":
        return send_test(a.to, a.code)
    if a.cmd == "digest":
        return run_digest(a.dry_run, a.to)
    return run(a.dry_run)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
