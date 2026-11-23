#!/usr/bin/env python3
"""Phase 3 dev-run harness (P3-EVAL): run the DEV benchmark cases through the generic clone "RFQ Process (generic)" on NONPROD and score them.

DRY RUN BY DEFAULT. `plan` and `score` never log in. `run` only logs in and writes when APPLY=1 (REAL TICKETS on the nonprod FTL tenant, REAL MODEL CALLS).
Standard library only. Sign-in is typed at a prompt by the person running it (getpass: never an argument, env var, file or output; held in memory only).
Only dev.ezofis.com / nonprod hosts are accepted (the host guard of agent-builder-nonprod-part2.py). Results and customer content stay OUTSIDE the repo (OUT_DIR).

  CASES_DIR=... python3 scripts/agent-builder-dev-run.py plan          # no login: cases, what is done, token estimate and cap
  APPLY=1 CASES_DIR=... API_BASE=https://dev.ezofis.com/api R=1 python3 scripts/agent-builder-dev-run.py run
  CASES_DIR=... python3 scripts/agent-builder-dev-run.py score         # offline: score what is saved (adapter evaluation/quote_adapter.py)
  ... score baseline                  # the same, for the hard-coded agent's runs (OUT_DIR/baseline/runs)
  APPLY=1 CASES_DIR=... API_BASE=... R=1 python3 scripts/agent-builder-dev-run.py baseline   # the 12 dev cases through the HARD-CODED agent (POST .../ftl/quote)
  CASES_DIR=... python3 scripts/agent-builder-dev-run.py compare       # offline: hard-coded vs generic, markdown (OUT_DIR/compare/hard-coded-vs-generic.md)

Per (case, repeat): POST /Workflows/{id}/start with the case's .eml; press Submit on Enquiry; wait for Document Preparation and Qualify (agent steps); when the
ticket reaches the human Qualify / Needs Review / DisQualify step, press its Send-to-Quote action through POST /Workflows/instances/{id}/move-next the way the UI does;
wait for the FTL Quote node; read the runs from GET /Workflows/{id}/instances/{inst}/agent-runs (the .NET API reads the agents service; nothing is called on the agents
service directly); save OUT_DIR/runs/<case>/run-<n>.json. Resumable: a saved run is skipped, and a started-but-unfinished ticket is driven again on its saved instance id (FRESH=1 starts a new ticket instead). Scored by app.agent_builder.evaluation.quote_adapter.

Settings (environment):
  CASES_DIR (required)  the local cases directory (split.json, quote/*.json); only scored DEV cases are read; holdout and excluded cases are never opened
  API_BASE              nonprod API root (required for run)       TENANT_ID  default the FTL tenant       LOGIN_EMAIL  asked if unset
  OUT_DIR               results (default ~/agent-builder-dev-run; keep OUTSIDE the repo)       PARITY_DIR  hard-coded agent outputs (default CASES_DIR/parity)
  R                     repeats per case (default 1)              ONLY  comma list of case ids       STOP_ON_FIRST_FAILURE (default 1)
  MAX_TOKENS            hard cap (default 3000000): no ticket starts if used + the per-case estimate would pass it       EST_PER_CASE  default 200000
  WAIT_AGENT_S          wait per agent step (default 1500)         WAIT_STEP_S  wait for the ticket to reach the next human step (default 1800)   POLL_S default 10
  SEND_LABELS           JSON {stage name: action label}, default {"Qualify": "Send to Quote", "Needs Review": "Send to Quote", "DisQualify": "QUALIFY"}
  QUOTE_NODE            name of the Quote agent node (default "FTL Quote")
Baseline (hard-coded agent) only. Default = the ORIGINAL hard-coded workflow, driven like `run` (login, ticket start, Submit, human Qualify, wait) but read-only otherwise:
  BASELINE_WORKFLOW     name (default "RFQ Process") or id of the legacy workflow; refused unless exactly one workflow has that name. No workflow is ever modified.
  The result is read from the ticket's own row (GET .../locate -> quoteAgentResponse) and mapped to run-1.json. Tokens: the response's total_tokens when present, else 0 (see the saved run).
  Optional direct call instead (only when the agents service is reachable): set AGENTS_BASE (root; default path /api/ftl/quote) or BASELINE_PATH / BASELINE_URL (a full URL).
  BASELINE_EST_PER_CASE tokens per run for the cap (default 150000 for the workflow path (Document + Qualify + Quote), 71000 for a direct call)   BASELINE_TIMEOUT_S default 600   (MAX_TOKENS, ONLY, R, STOP_ON_FIRST_FAILURE as above)
  The same login prompt as `run` (typed, in memory only; sent as the Bearer token and X-Tenant-Id). One POST per run: the case's .eml as multipart `file`, nothing else, no ticket.
  Written to OUT_DIR/baseline/{runs,failures,score}; `run-<n>.json` has the agent's quote_result as `output`, so `score baseline` and `compare` read it like a generic run.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "services" / "agents"))
_spec = importlib.util.spec_from_file_location("part2", HERE / "agent-builder-nonprod-part2.py")
part2 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(part2)  # Session (typed login), write_gate, host guard
from app.agent_builder.evaluation import legacy_quote_parse as lp  # noqa: E402
from app.agent_builder.evaluation import quote_adapter as qa  # noqa: E402

CONFIG = ROOT / "services" / "agents" / "app" / "agent_builder" / "evaluation" / "benchmarks" / "ftl-quote" / "quote-scoring.json"
GENERIC_NAME = "RFQ Process (generic)"
RUNNING = {"running", "queued", "pending", "started", "in_progress", "scheduled"}
DEFAULT_SEND = {"Qualify": "Send to Quote", "Needs Review": "Send to Quote", "DisQualify": "QUALIFY"}


def cfg(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


def out_dir() -> Path:
    p = Path(cfg("OUT_DIR", str(Path.home() / "agent-builder-dev-run"))).expanduser()
    if ROOT in p.resolve().parents or p.resolve() == ROOT:
        sys.exit(f"OUT_DIR {p} is inside the repository: results hold customer content and stay outside git.")
    return p


def get(d, *names, default=None):
    """First present key, case-insensitive (the API may answer camelCase or PascalCase)."""
    if isinstance(d, dict):
        low = {k.lower(): v for k, v in d.items()}
        for n in names:
            if n.lower() in low and low[n.lower()] is not None:
                return low[n.lower()]
    return default


# ------------------------------------------------------------------ the cases
def runnable_cases(only: set[str] | None = None) -> list[dict]:
    cases_dir = cfg("CASES_DIR") or sys.exit("set CASES_DIR (the local cases directory)")
    out = []
    for c in qa.load_dev_cases(cases_dir, only):
        files = [f for f in (c.get("inputs") or {}).get("files") or [] if str(f).lower().endswith(".eml")]
        if files and Path(files[0]).is_file():
            out.append({"case_id": c["case_id"], "eml": files[0], "tags": c.get("tags", [])})
    return out


def pending(cases: list[dict], repeats: int, runs_dir: Path) -> list[tuple[dict, int]]:
    return [(c, n) for c in cases for n in range(1, repeats + 1) if not (runs_dir / c["case_id"] / f"run-{n}.json").is_file()]


def state_file(d: Path, case_id: str, n: int) -> Path:
    return d / "started" / f"{case_id}-{n}.json"


def load_state(d: Path, case_id: str, n: int) -> dict | None:
    f = state_file(d, case_id, n)
    try:
        return json.loads(f.read_text()) if f.is_file() else None
    except (OSError, ValueError):
        return None


def save_state(d: Path, case_id: str, n: int, inst: str, sent: list[str], workflow_id: str) -> None:
    f = state_file(d, case_id, n)
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps({"case_id": case_id, "repeat": n, "instance_id": inst, "sent": sent, "workflow_id": workflow_id, "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S")}, indent=1))


def tokens_used(runs_dir: Path) -> int:
    total = 0
    for f in runs_dir.glob("*/run-*.json"):
        try:
            r = json.loads(f.read_text())
            total += int(r.get("tokens_in") or 0) + int(r.get("tokens_out") or 0) + int(r.get("other_tokens") or 0)
        except (OSError, ValueError):
            pass
    return total


# ------------------------------------------------------------------ driving one ticket
class Failure(Exception):
    """A readable failure: what went wrong, plus the ticket to open and the step it was at (no traceback is ever shown)."""

    def __init__(self, message: str, inst: str | None = None, ref: str | None = None, step: str | None = None) -> None:
        super().__init__(message)
        self.message, self.inst, self.ref, self.step = message, inst, ref, step

    def __str__(self) -> str:
        parts = [self.message]
        if self.step:
            parts.append(f"at step: {self.step}")
        if self.inst:
            parts.append(f"open the ticket: {('number ' + self.ref + ', ') if self.ref else ''}instance id {self.inst}")
            parts.append("run the same command again to resume this ticket (no new ticket; the steps that already ran are not paid again); FRESH=1 starts a new one")
        return " | ".join(parts)


def clean(v):
    """A request value as the real API gives it, passed through UNCHANGED (ids are GUID strings, numbers stay numbers); None for empty / zero / the empty GUID."""
    if v is None or v == "" or v == 0 or v == "0" or v == "00000000-0000-0000-0000-000000000000":
        return None
    return v


def move_payload(inst: str, row: dict, review: str) -> dict:
    """The body of POST /Workflows/instances/{id}/move-next as the UI sends it. Field types follow MoveToNextStepRequest (WorkflowsController.cs):
    activityid string; activityUserId, instanceId, itemId, formEntryId Guid?; formId string; formData JSON (a string of JSON is accepted); isItemTable bool.
    The ids come from the ticket's `locate` row and are sent as they are; nothing is cast."""
    fd = get(row, "formData")
    payload = {"activityid": get(row, "activityId"), "review": review, "comments": "", "activityUserId": clean(get(row, "userId")), "formId": clean(get(row, "formId")),
               "formEntryId": clean(get(row, "formEntryId")), "instanceId": inst, "itemId": clean(get(row, "itemId")), "isItemTable": True,
               "formData": fd if isinstance(fd, str) and fd else json.dumps(fd if fd is not None else {})}
    return {k: v for k, v in payload.items() if v is not None}


class Driver:
    def __init__(self, session, workflow_id: str, *, sleep=time.sleep, clock=time.monotonic) -> None:
        self.s, self.wid, self.sleep, self.clock = session, workflow_id, sleep, clock
        self.poll = float(cfg("POLL_S", "10"))
        self.send = {**DEFAULT_SEND, **json.loads(cfg("SEND_LABELS", "{}") or "{}")}
        self.quote_node = cfg("QUOTE_NODE", "FTL Quote")
        self.wait_step = float(cfg("WAIT_STEP_S", "1800"))
        self.wait_agent = float(cfg("WAIT_AGENT_S", "1500"))
        self.ctx: dict = {"step": "", "ref": None}

    def start(self, eml: Path) -> str:
        b = "----devrun" + os.urandom(8).hex()
        body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{eml.name}"\r\nContent-Type: message/rfc822\r\n\r\n').encode() + eml.read_bytes() + f"\r\n--{b}--\r\n".encode()
        code, out = self.s.call("POST", f"/Workflows/{self.wid}/start", data=body, ctype=f"multipart/form-data; boundary={b}", timeout=300)
        inst = get(out, "instanceId")
        if code not in (200, 201) or not inst:
            raise Failure(f"start failed ({code}): {str(out)[:200]}", None, None, "starting the ticket")
        return str(inst)

    def locate(self, inst: str):
        code, row = self.s.call("GET", f"/Workflows/{self.wid}/instances/{inst}/locate")
        return row if code == 200 and isinstance(row, dict) else None

    def move_next(self, inst: str, row: dict, review: str) -> None:
        self.ctx["step"] = f"pressing '{review}' on stage {get(row, 'stage', default='?')}"
        if not get(row, "activityId"):
            raise Failure("the ticket row has no activity id, so the action cannot be pressed", inst, self.ctx.get("ref"), self.ctx["step"])
        code, out = self.s.call("POST", f"/Workflows/instances/{inst}/move-next", move_payload(inst, row, review))
        if code not in (200, 201, 204):
            raise Failure(f"move-next '{review}' was refused ({code}): {str(out)[:200]}", inst, self.ctx.get("ref"), self.ctx["step"])

    def runs(self, inst: str) -> list[dict]:
        code, out = self.s.call("GET", f"/Workflows/{self.wid}/instances/{inst}/agent-runs")
        return [r for r in (get(out, "runs", default=[]) if code == 200 else []) if isinstance(r, dict)]

    def quote_run(self, inst: str):
        found = [r for r in self.runs(inst) if str(get(r, "nodeName", default="")).strip().lower() == self.quote_node.lower()]
        found.sort(key=lambda r: int(get(r, "attempt", default=1) or 1))
        return found[-1] if found else None

    def drive(self, eml: Path, resume: dict | None = None, on_progress=None) -> dict:
        """Start a ticket (or resume `resume` = {instance_id, sent}) and drive it to a finished Quote run. `on_progress(inst, sent)` is called as soon as the
        ticket exists and after every pressed action, so a crash never loses the instance id. Any error comes out as a Failure that names the ticket and the step."""
        self.ctx = {"step": "starting the ticket", "ref": None}
        inst = str(resume["instance_id"]) if resume else None
        try:
            if not inst:
                inst = self.start(eml)
            sent: list[str] = list(resume.get("sent", [])) if resume else []
            if on_progress:
                on_progress(inst, sent)
            return self._loop(inst, sent, on_progress)
        except Failure as exc:
            exc.inst = exc.inst or inst
            exc.ref = exc.ref or self.ctx.get("ref")
            exc.step = exc.step or self.ctx.get("step")
            raise
        except Exception as exc:  # noqa: BLE001 - never a traceback for the person running this
            raise Failure(f"{type(exc).__name__}: {exc}", inst, self.ctx.get("ref"), self.ctx.get("step")) from None

    def _loop(self, inst: str, sent: list[str], on_progress) -> dict:
        t0 = self.clock()
        while True:
            self.ctx["step"] = "waiting for the Quote step"
            q = self.quote_run(inst)
            if q is not None:
                run = get(q, "run", default={}) or {}
                if str(get(run, "status", default="")).lower() not in RUNNING:
                    return self.collect(inst, q, sent)
            elif self.clock() - t0 > self.wait_step:
                raise Failure(f"the ticket did not reach the Quote step in {int(self.wait_step)} s (actions pressed: {sent})", inst, self.ctx.get("ref"), self.ctx["step"])
            row = self.locate(inst)
            if row and get(row, "referenceNumber"):
                self.ctx["ref"] = str(get(row, "referenceNumber"))
            stage = str(get(row, "stage", default="") or "").strip() if row else ""
            if row and stage and stage not in sent[-1:]:
                pressed = None
                if stage.lower() == "enquiry":
                    pressed = "Submit"
                elif stage in self.send and q is None:
                    pressed = self.send[stage]
                if pressed:
                    self.move_next(inst, row, pressed)
                    sent.append(stage)
                    if on_progress:
                        on_progress(inst, sent)
            if self.clock() - t0 > self.wait_step + self.wait_agent:
                raise Failure(f"the Quote run did not finish in time (actions pressed: {sent})", inst, self.ctx.get("ref"), "waiting for the Quote run to finish")
            self.sleep(self.poll)

    def collect(self, inst: str, quote: dict, sent: list[str]) -> dict:
        run = get(quote, "run", default={}) or {}
        usage = get(run, "usage", default={}) or {}
        other = 0
        steps = {}
        for r in self.runs(inst):
            name = str(get(r, "nodeName", default=""))
            ru = get(r, "run", default={}) or {}
            u = get(ru, "usage", default={}) or {}
            steps[name] = {"status": get(ru, "status"), "outcome": get(ru, "outcome"), "tokens": int(get(u, "tokens_in", default=0) or 0) + int(get(u, "tokens_out", default=0) or 0),
                           "tokens_in": int(get(u, "tokens_in", default=0) or 0), "cached_tokens_in": int(get(u, "cached_tokens_in", default=0) or 0),
                           "tool_calls": int(get(u, "tool_calls", default=0) or 0)}
            if name.lower() != self.quote_node.lower():
                other += steps[name]["tokens"]
        return {"instance_id": inst, "stages_sent": sent, "status": get(run, "status"), "outcome": get(run, "outcome"), "output": get(run, "output"),
                "run_id": get(run, "run_id", "runId"), "model_ref": get(run, "model_ref", "modelRef"), "agent_version": get(quote, "versionId"), "attempt": get(quote, "attempt"),
                "tokens_in": int(get(usage, "tokens_in", default=0) or 0), "tokens_out": int(get(usage, "tokens_out", default=0) or 0),
                "cached_tokens_in": int(get(usage, "cached_tokens_in", default=0) or 0),
                "latency_ms": get(usage, "latency_ms"), "other_tokens": other, "steps": steps, "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S")}


# ------------------------------------------------------------------ commands
def plan_text(cases, repeats, runs_dir) -> tuple[str, int]:
    est = int(cfg("EST_PER_CASE", "200000"))
    todo = pending(cases, repeats, runs_dir)
    resuming = [f"{c['case_id']}#{n}" for c, n in todo if load_state(runs_dir.parent, c["case_id"], n)]
    used, cap = tokens_used(runs_dir), int(cfg("MAX_TOKENS", "3000000"))
    lines = [f"dev cases runnable: {len(cases)}   repeats R={repeats}   runs in total {len(cases) * repeats}   still to do {len(todo)}",
             f"estimate: {est:,} tokens per run (Document Preparation + Qualify + Quote), {len(todo) * est:,} tokens for what is left; whole pass {len(cases) * repeats * est:,}",
             f"cap MAX_TOKENS {cap:,}; used so far {used:,}; stops before a run that would pass the cap", "cases: " + ", ".join(c["case_id"] for c in cases)]
    if resuming:
        lines.append("started but unfinished (will be RESUMED on their saved ticket, no new ticket; FRESH=1 starts a new one instead): " + ", ".join(resuming))
    return "\n".join(lines), len(todo)


def cmd_plan() -> int:
    only = set(filter(None, cfg("ONLY").split(","))) or None
    print(plan_text(runnable_cases(only), int(cfg("R", "1")), out_dir() / "runs")[0])
    return 0


def cmd_score(which: str = "") -> int:
    d = out_dir() / ("baseline" if which == "baseline" else "")
    cases_dir = cfg("CASES_DIR") or sys.exit("set CASES_DIR")
    parity = "" if which == "baseline" else cfg("PARITY_DIR", str(Path(cases_dir) / "parity"))
    rep = qa.evaluate(cases_dir, str(d / "runs"), config=qa.ScoringConfig.load(str(CONFIG)), parity_dir=parity if parity and Path(parity).is_dir() else None, only=set(filter(None, cfg("ONLY").split(","))) or None)
    (d / "score").mkdir(parents=True, exist_ok=True)
    (d / "score" / "quote-score.json").write_text(json.dumps(rep, indent=1))
    md = qa.render_markdown(rep)
    (d / "score" / "quote-score.md").write_text(md)
    print(md)
    return 0


def cmd_run() -> int:
    only = set(filter(None, cfg("ONLY").split(","))) or None
    repeats = int(cfg("R", "1"))
    d = out_dir()
    runs_dir = d / "runs"
    cases = runnable_cases(only)
    text, todo = plan_text(cases, repeats, runs_dir)
    print(text)
    if not part2.APPLY:
        print("[dry run] nothing started. Set APPLY=1 to start tickets (real model calls). Check the estimate above first.")
        return 0
    if not todo:
        print("nothing left to run; scoring what is saved")
        return cmd_score()
    s = part2.Session()
    made = part2.find_workflow(s, GENERIC_NAME)
    made = [w for w in (made or []) if isinstance(w, dict)]
    if len(made) != 1:
        sys.exit(f"expected exactly one '{GENERIC_NAME}', found {len(made)}")
    wid = str(get(made[0], "id", "workflowId"))
    driver = Driver(s, wid)
    est, cap = int(cfg("EST_PER_CASE", "200000")), int(cfg("MAX_TOKENS", "3000000"))
    stop_first = cfg("STOP_ON_FIRST_FAILURE", "1") != "0"
    failures = 0
    for case, n in pending(cases, repeats, runs_dir):
        used = tokens_used(runs_dir)
        if used + est > cap:
            print(f"STOP: {used:,} used + {est:,} estimated would pass MAX_TOKENS {cap:,}")
            break
        saved = load_state(d, case["case_id"], n)
        fresh = cfg("FRESH") == "1"
        if saved and fresh:
            state_file(d, case["case_id"], n).rename(state_file(d, case["case_id"], n).with_suffix(f".old-{int(time.time())}"))
            print(f"FRESH=1: the saved ticket {saved['instance_id']} for {case['case_id']} #{n} is set aside; a NEW ticket is started")
            saved = None
        if saved:
            print(f"RESUME: {case['case_id']} #{n} on the saved ticket {saved['instance_id']} (no new ticket)")
        else:
            part2.write_gate(f"start a ticket on '{GENERIC_NAME}' for {case['case_id']} repeat {n} (real model calls)")
        try:
            res = driver.drive(Path(case["eml"]), resume=saved, on_progress=lambda inst, sent, c=case, k=n: save_state(d, c["case_id"], k, inst, sent, wid))
        except Failure as exc:
            failures += 1
            (d / "failures").mkdir(parents=True, exist_ok=True)
            (d / "failures" / f"{case['case_id']}-{n}.txt").write_text(str(exc))
            print(f"FAILED {case['case_id']} #{n}: {exc}")
            if stop_first:
                break
            continue
        res.update({"case_id": case["case_id"], "repeat": n})
        p = runs_dir / case["case_id"] / f"run-{n}.json"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(res, indent=1))
        print(f"saved {p.name} for {case['case_id']}: status {res['status']} outcome {res['outcome']} tokens {res['tokens_in'] + res['tokens_out'] + res['other_tokens']:,}")
    print(f"failures: {failures}")
    cmd_score()
    return 1 if failures else 0


# ------------------------------------------------------------------ baseline: the hard-coded agent
def baseline_url() -> str:
    """Where the hard-coded quote endpoint is. Only nonprod / local hosts (the guard of part2.api_base)."""
    full = cfg("BASELINE_URL")
    if not full:
        root = cfg("AGENTS_BASE") or cfg("API_BASE")
        if not root:
            sys.exit("set API_BASE (or AGENTS_BASE / BASELINE_URL)")
        root = root.rstrip("/")
        if not cfg("AGENTS_BASE") and root.endswith("/api"):
            root = root[:-4]
        full = root + cfg("BASELINE_PATH", "/api/ftl/quote")
    host = urlparse(full).hostname or ""
    if not (host in part2.OK_HOSTS or "nonprod" in host or host in ("localhost", "127.0.0.1")):
        sys.exit(f"refusing {full!r}: not a nonprod address. Production is never touched by this script.")
    return full


def quote_body(eml: Path) -> tuple[bytes, str]:
    b = "----devrun" + os.urandom(8).hex()
    body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{eml.name}"\r\nContent-Type: message/rfc822\r\n\r\n').encode() + eml.read_bytes() + f"\r\n--{b}--\r\n".encode()
    return body, f"multipart/form-data; boundary={b}"


def baseline_once(session, url: str, eml: Path, *, clock=time.monotonic) -> dict:
    """One POST to the hard-coded agent. Returns the run record in the shape of a generic run (`output` = its quote_result). Raises Failure (no traceback)."""
    body, ctype = quote_body(eml)
    t0 = clock()
    h = {"Authorization": f"Bearer {session.token}", "X-Tenant-Id": session.tenant, "Content-Type": ctype}
    try:
        code, out = part2.raw("POST", url, h, body, int(cfg("BASELINE_TIMEOUT_S", "600")))
    except Exception as exc:  # noqa: BLE001
        raise Failure(f"{type(exc).__name__}: {exc}", step=f"POST {url}") from None
    ms = int((clock() - t0) * 1000)
    if code == 404 or code == 405:
        raise Failure(f"{url} answered {code}: on the public nonprod host /api/ goes to the .NET API, not the agents service. Set AGENTS_BASE (or BASELINE_URL) to where the agents service is reachable.", step=f"POST {url}")
    if code != 200 or not isinstance(out, dict) or not isinstance(out.get("quote_result"), dict):
        raise Failure(f"the quote endpoint answered {code}: {str(out)[:200]}", step=f"POST {url}")
    return {"status": "succeeded", "outcome": get(out["quote_result"], "outcome"), "output": out["quote_result"], "estimate_number": out.get("estimate_number"),
            "tokens_in": int(out.get("total_tokens") or 0), "tokens_out": 0, "other_tokens": 0, "latency_ms": ms, "path": "hard-coded", "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S")}


class LegacyDriver(Driver):
    """Drives a ticket on the ORIGINAL hard-coded workflow. Same mechanics as Driver (start, Submit on Enquiry, press the human Send action, wait); the finished signal is the
    ticket row's `quoteAgentResponse` (written by the legacy Quote step), not an agent run."""

    def _loop(self, inst: str, sent: list[str], on_progress) -> dict:
        t0 = self.clock()
        while True:
            self.ctx["step"] = "waiting for the hard-coded Quote step"
            row = self.locate(inst)
            if row and get(row, "referenceNumber"):
                self.ctx["ref"] = str(get(row, "referenceNumber"))
            resp = get(row, "quoteAgentResponse") if row else None
            if resp:
                return self.collect_legacy(inst, row, sent)
            stage = str(get(row, "stage", default="") or "").strip() if row else ""
            if row and stage and stage not in sent[-1:]:
                pressed = "Submit" if stage.lower() == "enquiry" else self.send.get(stage)
                if pressed:
                    self.move_next(inst, row, pressed)
                    sent.append(stage)
                    if on_progress:
                        on_progress(inst, sent)
            if self.clock() - t0 > self.wait_step + self.wait_agent:
                raise Failure(f"the hard-coded Quote result did not appear in time (actions pressed: {sent}; last stage: {stage or '?'})", inst, self.ctx.get("ref"), self.ctx["step"])
            self.sleep(self.poll)

    def collect_legacy(self, inst: str, row: dict, sent: list[str]) -> dict:
        qr, source, note = lp.extract_quote(row)
        if qr is None:
            raise Failure(f"the ticket finished its Quote step but no quote could be read: {note} (run `dump` on this ticket to see what the row holds)", inst, self.ctx.get("ref"), "reading the quote result")
        raw = get(row, "quoteAgentResponse")
        resp = lp.loads_lenient(raw) if isinstance(raw, str) else raw
        tokens = lp.find_key(resp, "total_tokens")
        return {"instance_id": inst, "stages_sent": sent, "status": "succeeded", "outcome": get(qr, "outcome"), "output": qr, "estimate_number": lp.find_key(resp, "estimate_number"),
                "source": source, "source_note": note, "no_priced_lines": not lp.has_lines(qr), "tokens_in": int(tokens) if isinstance(tokens, (int, float)) else 0, "tokens_out": 0, "other_tokens": 0, "latency_ms": None,
                "path": "hard-coded-workflow", "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S")}


def legacy_workflow_id(s) -> str:
    want = cfg("BASELINE_WORKFLOW", "RFQ Process").strip()
    if len(want) == 36 and want.count("-") == 4:
        return want
    found = [w for w in (part2.find_workflow(s, want) or []) if isinstance(w, dict)]
    if len(found) != 1:
        sys.exit(f"expected exactly one workflow named '{want}', found {len(found)}: set BASELINE_WORKFLOW to its id")
    return str(get(found[0], "id", "workflowId"))


def direct_mode() -> bool:
    return bool(cfg("BASELINE_URL") or cfg("AGENTS_BASE"))


def cmd_baseline() -> int:
    only = set(filter(None, cfg("ONLY").split(","))) or None
    repeats = int(cfg("R", "1"))
    d = out_dir() / "baseline"
    runs_dir = d / "runs"
    cases = runnable_cases(only)
    todo = pending(cases, repeats, runs_dir)
    est, cap = int(cfg("BASELINE_EST_PER_CASE", "71000" if direct_mode() else "150000")), int(cfg("MAX_TOKENS", "3000000"))
    print(f"hard-coded baseline: {len(cases)} dev cases, R={repeats}, runs still to do {len(todo)}; about {est:,} tokens per run, {len(todo) * est:,} for what is left; cap MAX_TOKENS {cap:,}, used {tokens_used(runs_dir):,}")
    print("path: " + (f"direct call to {baseline_url()}" if direct_mode() else f"the original workflow '{cfg('BASELINE_WORKFLOW', 'RFQ Process')}' (tickets, like `run`; nothing is modified)"))
    print("cases: " + ", ".join(c["case_id"] for c in cases))
    if not part2.APPLY:
        print("[dry run] nothing called. Set APPLY=1 to call the hard-coded agent (real model calls).")
        return 0
    if not todo:
        print("nothing left to run; scoring what is saved")
        return cmd_score("baseline")
    url = baseline_url() if direct_mode() else ""
    s = part2.Session()
    driver = None if direct_mode() else LegacyDriver(s, legacy_workflow_id(s))
    stop_first = cfg("STOP_ON_FIRST_FAILURE", "1") != "0"
    failures = 0
    for case, n in todo:
        used = tokens_used(runs_dir)
        if used + est > cap:
            print(f"STOP: {used:,} used + {est:,} estimated would pass MAX_TOKENS {cap:,}")
            break
        saved = load_state(d, case["case_id"], n) if driver else None
        if saved:
            print(f"RESUME: {case['case_id']} #{n} on the saved ticket {saved['instance_id']} (no new ticket)")
        else:
            part2.write_gate(f"{'start a ticket on the hard-coded workflow' if driver else 'call the hard-coded quote agent'} for {case['case_id']} repeat {n} (real model calls)")
        try:
            if driver:
                res = driver.drive(Path(case["eml"]), resume=saved, on_progress=lambda inst, sent, c=case, k=n: save_state(d, c["case_id"], k, inst, sent, driver.wid))
            else:
                res = baseline_once(s, url, Path(case["eml"]))
        except Failure as exc:
            failures += 1
            (d / "failures").mkdir(parents=True, exist_ok=True)
            (d / "failures" / f"{case['case_id']}-{n}.txt").write_text(str(exc))
            print(f"FAILED {case['case_id']} #{n}: {exc}")
            if stop_first:
                break
            continue
        res.update({"case_id": case["case_id"], "repeat": n})
        p = runs_dir / case["case_id"] / f"run-{n}.json"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(res, indent=1))
        print(f"saved {p.name} for {case['case_id']}: tokens {res['tokens_in']:,}")
    print(f"failures: {failures}")
    cmd_score("baseline")
    return 1 if failures else 0


def cmd_compare() -> int:
    from app.agent_builder.evaluation import run_compare as rc

    d = out_dir()
    cases_dir = cfg("CASES_DIR") or sys.exit("set CASES_DIR")
    rep = rc.compare(cases_dir, str(d / "baseline" / "runs"), str(d / "runs"), config=qa.ScoringConfig.load(str(CONFIG)), only=set(filter(None, cfg("ONLY").split(","))) or None)
    (d / "compare").mkdir(parents=True, exist_ok=True)
    (d / "compare" / "hard-coded-vs-generic.json").write_text(json.dumps(rep, indent=1))
    md = rc.render_markdown(rep)
    (d / "compare" / "hard-coded-vs-generic.md").write_text(md)
    print(md)
    return 0


def cmd_dump() -> int:
    """Read-only: save one ticket's row (as the UI reads it) outside the repo and print its SHAPE only (keys, types, lengths, no customer content). INSTANCE = the ticket's instance id."""
    inst = cfg("INSTANCE") or sys.exit("set INSTANCE to the ticket's instance id")
    s = part2.Session()
    wid = legacy_workflow_id(s)
    row = LegacyDriver(s, wid).locate(inst)
    if not row:
        sys.exit("ticket not found (or not readable with this login)")
    d = out_dir() / "baseline" / "dump"
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{inst}.json").write_text(json.dumps(row, indent=1))

    def shape(x, depth=0):
        if isinstance(x, dict):
            return {k: shape(v, depth + 1) for k, v in x.items()} if depth < 3 else f"dict({len(x)})"
        if isinstance(x, list):
            return [f"list({len(x)})"] + ([shape(x[0], depth + 1)] if x and depth < 3 else [])
        return f"{type(x).__name__}({len(x)})" if isinstance(x, str) else type(x).__name__

    print(json.dumps(shape(row), indent=1))
    qr, source, note = lp.extract_quote(row)
    print(f"parser: source={source}; {note}; lines in quote_1: {len((qr or {}).get('quote_1', qr or {}).get('line_items', [])) if qr else 0}")
    print(f"saved {d / (inst + '.json')} (customer content: keep outside git)")
    return 0


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    fn = {"plan": cmd_plan, "run": cmd_run, "baseline": cmd_baseline, "compare": cmd_compare, "dump": cmd_dump}.get(cmd)
    if cmd == "score":
        return cmd_score(sys.argv[2] if len(sys.argv) > 2 else "")
    if not fn:
        sys.exit(__doc__)
    return fn()


if __name__ == "__main__":
    raise SystemExit(main())
