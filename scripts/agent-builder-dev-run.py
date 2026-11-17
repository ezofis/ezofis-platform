#!/usr/bin/env python3
"""Phase 3 dev-run harness (P3-EVAL): run the DEV benchmark cases through the generic clone "RFQ Process (generic)" on NONPROD and score them.

DRY RUN BY DEFAULT. `plan` and `score` never log in. `run` only logs in and writes when APPLY=1 (REAL TICKETS on the nonprod FTL tenant, REAL MODEL CALLS).
Standard library only. Sign-in is typed at a prompt by the person running it (getpass: never an argument, env var, file or output; held in memory only).
Only dev.ezofis.com / nonprod hosts are accepted (the host guard of agent-builder-nonprod-part2.py). Results and customer content stay OUTSIDE the repo (OUT_DIR).

  CASES_DIR=... python3 scripts/agent-builder-dev-run.py plan          # no login: cases, what is done, token estimate and cap
  APPLY=1 CASES_DIR=... API_BASE=https://dev.ezofis.com/api R=1 python3 scripts/agent-builder-dev-run.py run
  CASES_DIR=... python3 scripts/agent-builder-dev-run.py score         # offline: score what is saved (adapter evaluation/quote_adapter.py)

Per (case, repeat): POST /Workflows/{id}/start with the case's .eml; press Submit on Enquiry; wait for Document Preparation and Qualify (agent steps); when the
ticket reaches the human Qualify / Needs Review / DisQualify step, press its Send-to-Quote action through POST /Workflows/instances/{id}/move-next the way the UI does;
wait for the FTL Quote node; read the runs from GET /Workflows/{id}/instances/{inst}/agent-runs (the .NET API reads the agents service; nothing is called on the agents
service directly); save OUT_DIR/runs/<case>/run-<n>.json. Resumable (a saved run is skipped). Scored by app.agent_builder.evaluation.quote_adapter.

Settings (environment):
  CASES_DIR (required)  the local cases directory (split.json, quote/*.json); only scored DEV cases are read; holdout and excluded cases are never opened
  API_BASE              nonprod API root (required for run)       TENANT_ID  default the FTL tenant       LOGIN_EMAIL  asked if unset
  OUT_DIR               results (default ~/agent-builder-dev-run; keep OUTSIDE the repo)       PARITY_DIR  hard-coded agent outputs (default CASES_DIR/parity)
  R                     repeats per case (default 1)              ONLY  comma list of case ids       STOP_ON_FIRST_FAILURE (default 1)
  MAX_TOKENS            hard cap (default 3000000): no ticket starts if used + the per-case estimate would pass it       EST_PER_CASE  default 200000
  WAIT_AGENT_S          wait per agent step (default 1500)         WAIT_STEP_S  wait for the ticket to reach the next human step (default 1800)   POLL_S default 10
  SEND_LABELS           JSON {stage name: action label}, default {"Qualify": "Send to Quote", "Needs Review": "Send to Quote", "DisQualify": "QUALIFY"}
  QUOTE_NODE            name of the Quote agent node (default "FTL Quote")
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "services" / "agents"))
_spec = importlib.util.spec_from_file_location("part2", HERE / "agent-builder-nonprod-part2.py")
part2 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(part2)  # Session (typed login), write_gate, host guard
from app.agent_builder.evaluation import quote_adapter as qa  # noqa: E402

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
    pass


class Driver:
    def __init__(self, session, workflow_id: str, *, sleep=time.sleep, clock=time.monotonic) -> None:
        self.s, self.wid, self.sleep, self.clock = session, workflow_id, sleep, clock
        self.poll = float(cfg("POLL_S", "10"))
        self.send = {**DEFAULT_SEND, **json.loads(cfg("SEND_LABELS", "{}") or "{}")}
        self.quote_node = cfg("QUOTE_NODE", "FTL Quote")
        self.wait_step = float(cfg("WAIT_STEP_S", "1800"))
        self.wait_agent = float(cfg("WAIT_AGENT_S", "1500"))

    def start(self, eml: Path) -> str:
        b = "----devrun" + os.urandom(8).hex()
        body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{eml.name}"\r\nContent-Type: message/rfc822\r\n\r\n').encode() + eml.read_bytes() + f"\r\n--{b}--\r\n".encode()
        code, out = self.s.call("POST", f"/Workflows/{self.wid}/start", data=body, ctype=f"multipart/form-data; boundary={b}", timeout=300)
        inst = get(out, "instanceId")
        if code not in (200, 201) or not inst:
            raise Failure(f"start failed ({code}): {str(out)[:200]}")
        return str(inst)

    def locate(self, inst: str):
        code, row = self.s.call("GET", f"/Workflows/{self.wid}/instances/{inst}/locate")
        return row if code == 200 and isinstance(row, dict) else None

    def move_next(self, inst: str, row: dict, review: str) -> None:
        payload = {"activityid": get(row, "activityId"), "review": review, "comments": "", "activityUserId": get(row, "userId"), "formId": get(row, "formId"),
                   "formEntryId": int(get(row, "formEntryId", default=0) or 0), "instanceId": inst, "itemId": get(row, "itemId"), "isItemTable": True,
                   "formData": get(row, "formData", default="{}") if isinstance(get(row, "formData"), str) else json.dumps(get(row, "formData", default={}))}
        code, out = self.s.call("POST", f"/Workflows/instances/{inst}/move-next", payload)
        if code not in (200, 201, 204):
            raise Failure(f"move-next '{review}' failed ({code}): {str(out)[:200]}")

    def runs(self, inst: str) -> list[dict]:
        code, out = self.s.call("GET", f"/Workflows/{self.wid}/instances/{inst}/agent-runs")
        return [r for r in (get(out, "runs", default=[]) if code == 200 else []) if isinstance(r, dict)]

    def quote_run(self, inst: str):
        found = [r for r in self.runs(inst) if str(get(r, "nodeName", default="")).strip().lower() == self.quote_node.lower()]
        found.sort(key=lambda r: int(get(r, "attempt", default=1) or 1))
        return found[-1] if found else None

    def drive(self, eml: Path) -> dict:
        inst = self.start(eml)
        t0 = self.clock()
        sent: list[str] = []
        while True:
            q = self.quote_run(inst)
            if q is not None:
                run = get(q, "run", default={}) or {}
                if str(get(run, "status", default="")).lower() not in RUNNING:
                    return self.collect(inst, q, sent)
            elif self.clock() - t0 > self.wait_step:
                raise Failure(f"ticket {inst} did not reach the Quote step in {int(self.wait_step)} s (stages sent: {sent})")
            row = self.locate(inst)
            stage = str(get(row, "stage", default="") or "").strip() if row else ""
            if row and stage and stage not in sent[-1:]:
                if stage.lower() == "enquiry":
                    self.move_next(inst, row, "Submit")
                    sent.append(stage)
                elif stage in self.send and q is None:
                    self.move_next(inst, row, self.send[stage])
                    sent.append(stage)
            if self.clock() - t0 > self.wait_step + self.wait_agent:
                raise Failure(f"ticket {inst}: the Quote run did not finish in time (stages sent: {sent})")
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
            steps[name] = {"status": get(ru, "status"), "outcome": get(ru, "outcome"), "tokens": int(get(u, "tokens_in", default=0) or 0) + int(get(u, "tokens_out", default=0) or 0)}
            if name.lower() != self.quote_node.lower():
                other += steps[name]["tokens"]
        return {"instance_id": inst, "stages_sent": sent, "status": get(run, "status"), "outcome": get(run, "outcome"), "output": get(run, "output"),
                "run_id": get(run, "run_id", "runId"), "model_ref": get(run, "model_ref", "modelRef"), "agent_version": get(quote, "versionId"), "attempt": get(quote, "attempt"),
                "tokens_in": int(get(usage, "tokens_in", default=0) or 0), "tokens_out": int(get(usage, "tokens_out", default=0) or 0),
                "latency_ms": get(usage, "latency_ms"), "other_tokens": other, "steps": steps, "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S")}


# ------------------------------------------------------------------ commands
def plan_text(cases, repeats, runs_dir) -> tuple[str, int]:
    est = int(cfg("EST_PER_CASE", "200000"))
    todo = pending(cases, repeats, runs_dir)
    used, cap = tokens_used(runs_dir), int(cfg("MAX_TOKENS", "3000000"))
    lines = [f"dev cases runnable: {len(cases)}   repeats R={repeats}   runs in total {len(cases) * repeats}   still to do {len(todo)}",
             f"estimate: {est:,} tokens per run (Document Preparation + Qualify + Quote), {len(todo) * est:,} tokens for what is left; whole pass {len(cases) * repeats * est:,}",
             f"cap MAX_TOKENS {cap:,}; used so far {used:,}; stops before a run that would pass the cap", "cases: " + ", ".join(c["case_id"] for c in cases)]
    return "\n".join(lines), len(todo)


def cmd_plan() -> int:
    only = set(filter(None, cfg("ONLY").split(","))) or None
    print(plan_text(runnable_cases(only), int(cfg("R", "1")), out_dir() / "runs")[0])
    return 0


def cmd_score() -> int:
    d = out_dir()
    cases_dir = cfg("CASES_DIR") or sys.exit("set CASES_DIR")
    parity = cfg("PARITY_DIR", str(Path(cases_dir) / "parity"))
    rep = qa.evaluate(cases_dir, str(d / "runs"), price_book=str(ROOT / "services/agents/app/agent_builder/builtin/ftl_quote_assets/ftl-quote-price-book.csv"),
                      freight_csv=str(ROOT / "services/agents/app/agent_builder/builtin/ftl_quote_assets/ftl-freight.csv"),
                      parity_dir=parity if Path(parity).is_dir() else None, only=set(filter(None, cfg("ONLY").split(","))) or None)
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
        part2.write_gate(f"start a ticket on '{GENERIC_NAME}' for {case['case_id']} repeat {n} (real model calls)")
        try:
            res = driver.drive(Path(case["eml"]))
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


def main() -> int:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    fn = {"plan": cmd_plan, "run": cmd_run, "score": cmd_score}.get(cmd)
    if not fn:
        sys.exit(__doc__)
    return fn()


if __name__ == "__main__":
    raise SystemExit(main())
