#!/usr/bin/env python3
"""Agent Builder Phase 2, part 2 on NONPROD: replay the stored RFQ .eml tickets through Document Preparation + FTL Qualify, report, and clone.

DRY RUN BY DEFAULT: every command only reads local files and prints what it WOULD do. APPLY=1 is the only thing that logs in and
writes. Standard library only. Run from the repo root on your Mac. Install / model selection / FTL import are done on the Staff page
(https://dev.ezofis.com/staff > Tenants and models); this script does not repeat them.

  python3 scripts/agent-builder-nonprod-part2.py replay-eml     # dry run: table of tickets, sizes, attachment types, expected decision, token estimate
  APPLY=1 BATCH=2 python3 scripts/agent-builder-nonprod-part2.py replay-eml   # runs the NEXT 2 tickets not yet done (resumable)
  python3 scripts/agent-builder-nonprod-part2.py report        # markdown report from the per-ticket result files (local only, no login)
  python3 scripts/agent-builder-nonprod-part2.py preflight     # read-only checks after login (status, agents, versions)
  python3 scripts/agent-builder-nonprod-part2.py clone         # RFQ Process (generic) clone (dry run unless APPLY=1)

What runs per ticket (the same two steps the workflow has): upload the .eml (body + attachments, nothing pre-extracted) with
POST /agent-builder/test-files, start a Document Preparation test run on it, and ONLY if it reports READY or PARTIAL (the node's route to
Qualify) start an FTL Qualify test run on the same file. A NEEDS_OCR / FAILED preparation stops there, as the workflow routes it to review.
Test runs never write to any ticket, form or history.

Login: the replay signs in with a user of the FTL tenant (test runs run in the tenant of the token, so a platform-staff login would run in
the STAFF tenant). Credentials are typed at a prompt (the password is never an argument, env var or file, never printed, and held only in
memory); an authenticator/email code is asked for if the account has 2FA. Nothing is read from the browser or from any secrets file.

Settings (environment):
  API_BASE        nonprod API root, e.g. https://dev.ezofis.com/api  (refused unless the host is dev.ezofis.com, ezofis-nonprod-app.azurewebsites.net, or contains nonprod/localhost)
  TENANT_ID       FTL tenant guid                                    (default b843b988-00ec-44e3-aca2-b8470133ef63)
  LOGIN_EMAIL     the FTL-tenant user (asked for if unset)
  EML_DIR         labelled sample folder (QUALIFY / DISQUALIFY subfolders give the expected decision), searched recursively
  EML_DIR_EXTRA   second folder (the sales RFQs): only the 8 scanned ones are used (EXTRA_INCLUDE overrides the name list); no expected decision; needs_ocr proof
  OUT_DIR         where per-ticket results and the report go (default ~/agent-builder-replay; keep it OUTSIDE the repo)
  BATCH           tickets per APPLY run (default 2)       ONLY  substring filter on file names      STOP_ON_FIRST_FAILURE  (default 1)
  MAX_TOKENS      hard cap (default 1000000): no ticket starts if the tokens used + the per-ticket estimate would pass it
  EST_PREP / EST_QUALIFY  token estimates per run (defaults 20000 / 80000, measured in the first nonprod replay: Document Preparation about 20k, Qualify about 80k on labelled tickets)
"""
from __future__ import annotations

import copy
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "contracts" / "agent-builder" / "fixtures" / "node-settings"
APPLY = os.environ.get("APPLY") == "1"
NEW_NAME = "RFQ Process (generic)"
OK_HOSTS = ("dev.ezofis.com", "ezofis-nonprod-app.azurewebsites.net")
DEFAULT_TENANT = "b843b988-00ec-44e3-aca2-b8470133ef63"
# The 8 RFQs of the second folder whose PDFs have no text layer on any page (checked locally with a PDF reader); override with EXTRA_INCLUDE=a,b,c
SCANNED_DEFAULT = ("138-BONIS-AVE", "2000-ARGENTIA-RD", "2645-BATTLEFORD-AVE-ELEMENT", "85-THE-ESPLANADE", "ABEJA-DISTRICT", "CAPITAL-RENEWAL-MEII", "KONE-DOOR-MOTOR", "PROJECT-FE1037")
GO_TO_QUALIFY = {"READY", "PARTIAL"}   # the Document Preparation outcomes the node routes on to Qualify


def env(name: str, default: str | None = None, required: bool = False) -> str:
    v = os.environ.get(name, default)
    if required and not v:
        sys.exit(f"missing {name} (see the header of this script)")
    return v or ""


def api_base() -> str:
    base = env("API_BASE", required=True).rstrip("/")
    host = urllib.parse.urlparse(base).hostname or ""
    if not (host in OK_HOSTS or "nonprod" in host or host in ("localhost", "127.0.0.1")):
        sys.exit(f"refusing API_BASE {base!r}: not a nonprod address. Production is never touched by this script.")
    return base


def write_gate(what: str) -> bool:
    if APPLY:
        print(f"WRITE: {what}")
        return True
    print(f"[dry run] would: {what}   (set APPLY=1 to do it)")
    return False


# ------------------------------------------------------------------ http + login (in memory only)
class Session:
    """Logs in once with a typed password, keeps the token in memory, logs in again on a 401. Nothing is written to disk or printed."""

    def __init__(self) -> None:
        self.base = api_base()
        self.tenant = env("TENANT_ID", DEFAULT_TENANT)
        self.email = env("LOGIN_EMAIL") or input("Login email (a user of the FTL tenant): ").strip()
        self._password = getpass.getpass("Password (not shown, not stored): ")
        self.token = ""
        self.login()

    def _post(self, path: str, body: dict, token: str = "") -> tuple[int, object]:
        h = {"Content-Type": "application/json", "X-Tenant-Id": self.tenant}
        if token:
            h["Authorization"] = f"Bearer {token}"
        return raw("POST", self.base + path, h, json.dumps(body).encode())

    def login(self) -> None:
        code, out = self._post("/auth/ezofis/login", {"email": self.email, "password": self._password})
        if code != 200 or not isinstance(out, dict):
            sys.exit(f"login failed ({code}). Check the email/password and that the user belongs to tenant {self.tenant}.")
        if out.get("tempToken"):
            otp = getpass.getpass(f"Two-factor code ({out.get('method') or 'authenticator or email'}): ").strip()
            code, out = self._post("/auth/2fa/complete", {"tempToken": out["tempToken"], "code": otp})
            if code != 200 or not isinstance(out, dict):
                sys.exit(f"two-factor step failed ({code}).")
        self.token = str(out.get("accessToken") or "")
        if not self.token:
            sys.exit("login did not return an access token (password setup or another step may be pending for this account).")

    def call(self, method: str, path: str, body: object | None = None, *, data: bytes | None = None, ctype: str = "application/json", timeout: int = 120):
        for attempt in (1, 2):
            h = {"Authorization": f"Bearer {self.token}", "X-Tenant-Id": self.tenant, "Content-Type": ctype}
            payload = data if data is not None else (json.dumps(body).encode() if body is not None else None)
            code, out = raw(method, self.base + path, h, payload, timeout)
            if code == 401 and attempt == 1:
                self.login()
                continue
            return code, out
        return 401, None


def raw(method: str, url: str, headers: dict[str, str], payload: bytes | None, timeout: int = 120) -> tuple[int, object]:
    req = urllib.request.Request(url, data=payload, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            b = r.read()
            return r.status, (json.loads(b) if b else None)
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            return e.code, json.loads(b)
        except Exception:  # noqa: BLE001
            return e.code, b[:200].decode("utf-8", "replace")


# ------------------------------------------------------------------ preflight
def preflight() -> int:
    s = Session()
    print("status:", s.call("GET", "/agent-builder/status"))
    code, ag = s.call("GET", "/agent-builder/agents?status=published")
    print("published agents:", code, [(a.get("slug"), a.get("currentVersion")) for a in (ag or {}).get("agents", [])] if isinstance(ag, dict) else ag)
    return 0


# ------------------------------------------------------------------ clone
def designer_json(workflow: dict) -> tuple[dict, str]:
    for key in ("workflowJson", "WorkflowJson", "designerJson", "DesignerJson"):
        v = workflow.get(key)
        if v:
            return (json.loads(v) if isinstance(v, str) else v), key
    sys.exit("the source workflow has no designer JSON under workflowJson; inspect the GET /Workflows/{id} answer and adjust this script")


def build_clone(src: dict, form_id: str | None) -> dict:
    """Replace the legacy Qualify block by Document Preparation (AGENT) -> Qualify (AGENT) and rewire its rules. Everything else is kept."""
    d = copy.deepcopy(src)
    blocks, rules = d.get("Blocks") or d.get("blocks"), d.get("Rules") or d.get("rules")
    if blocks is None or rules is None:
        sys.exit("designer JSON has no Blocks/Rules")
    legacy = [b for b in blocks if str(b.get("Type") or b.get("type")).upper() == "QUALIFY_AGENT" or str(b.get("Name") or b.get("name") or "").strip() in ("Qualify Agent", "Qualify")]
    if len(legacy) != 1:
        sys.exit(f"expected exactly one legacy Qualify block, found {len(legacy)}: edit by hand")
    old = legacy[0]
    old_id = old.get("Id") or old.get("id")
    prep_node = json.loads((FIX / "prep.agent-node.json").read_text())
    q_node = json.loads((FIX / "qualify.agent-node.json").read_text())
    q_node["form"]["formId"] = form_id or q_node["form"]["formId"]
    prep = {**{k: v for k, v in old.items() if k not in ("Id", "Type", "Name", "Settings", "id", "type", "name", "settings")},
            "Id": "act_prep", "Type": "AGENT", "Name": "Document Preparation", "Settings": {"toolType": "agent", "agentNode": prep_node}}
    qual = {**{k: v for k, v in old.items() if k not in ("Id", "Type", "Name", "Settings", "id", "type", "name", "settings")},
            "Id": "act_qualify", "Type": "AGENT", "Name": "Qualify", "Settings": {"toolType": "agent", "agentNode": q_node}}
    idx = blocks.index(old)
    blocks[idx:idx + 1] = [prep, qual]
    for r in rules:
        if (r.get("ToBlockId") or r.get("toBlockId")) == old_id:
            r["ToBlockId"] = "act_prep"
        if (r.get("FromBlockId") or r.get("fromBlockId")) == old_id:
            r["FromBlockId"] = "act_qualify"
    return d | {"__routing_note__": "outcome rules r_qualify / r_needs_review / r_disqualify must exist from act_qualify; r_prep_ready / r_prep_review from act_prep (see fixtures/node-settings/rfq-generic.workflow-excerpt.json). A human completes the rewiring in the editor on the first run."}


def find_workflow(s: Session, name: str):
    code, data = s.call("GET", "/Workflows")
    items = data if isinstance(data, list) else (data or {}).get("items") or (data or {}).get("workflows") or []
    return [w for w in items if isinstance(w, dict) and str(w.get("name") or w.get("Name")).strip().lower() == name.lower()]


def clone() -> int:
    s = Session()
    src_name = env("SOURCE_WORKFLOW", "RFQ Process")
    src_list = find_workflow(s, src_name)
    if len(src_list) != 1:
        sys.exit(f"expected one source workflow named {src_name!r}, found {len(src_list)}")
    wid = src_list[0].get("id") or src_list[0].get("Id")
    code, wf = s.call("GET", f"/Workflows/{wid}")
    if code != 200:
        sys.exit(f"cannot read source workflow: {code}")
    designer, _ = designer_json(wf)
    clone_json = build_clone(designer, wf.get("formId") or wf.get("FormId"))
    print(f"clone blocks: {[(b['Id'], b['Type']) for b in clone_json['Blocks']]}")
    if find_workflow(s, NEW_NAME):
        sys.exit(f"'{NEW_NAME}' already exists: nothing written")
    if write_gate(f"POST /Workflows to create '{NEW_NAME}' (NOT published; the original is not touched)"):
        code, out = s.call("POST", "/Workflows", {"workflowJson": clone_json, "name": NEW_NAME})
        print(code, out)
        return 0 if code in (200, 201) else 1
    return 0


# ------------------------------------------------------------------ replay-eml
def label_for(path: Path, base: Path, group: str) -> str | None:
    """Expected decision from the folder name (QUALIFY / DISQUALIFY); everything else is unlabelled."""
    if group == "extra":
        return None
    parts = {x.upper() for x in path.relative_to(base).parts[:-1]}
    return "disqualify" if "DISQUALIFY" in parts else "qualify" if "QUALIFY" in parts else None


def inventory() -> list[dict]:
    import email
    from email import policy
    folders = [("labelled", Path(env("EML_DIR", required=True)).expanduser())]
    if env("EML_DIR_EXTRA"):
        folders.append(("extra", Path(env("EML_DIR_EXTRA")).expanduser()))
    items, seen, n = [], set(), 0
    only = env("ONLY")
    for group, base in folders:
        for p in sorted(base.rglob("*.eml")):
            m = email.message_from_bytes(p.read_bytes(), policy=policy.default)
            mid = (m["message-id"] or p.name).strip()
            if mid in seen:           # the same message saved twice is replayed once
                continue
            seen.add(mid)
            if group == "extra":
                wanted = [x for x in env("EXTRA_INCLUDE", ",".join(SCANNED_DEFAULT)).split(",") if x]
                if wanted and not any(w.lower() in p.name.lower() for w in wanted):
                    continue
            n += 1                    # the number is stable: it does not depend on ONLY, so result files never clash
            if only and only.lower() not in p.name.lower():
                continue
            kinds = [a.get_content_type().split("/")[-1] for a in m.iter_attachments()]
            items.append({"n": n, "path": p, "name": p.name, "group": group, "size": p.stat().st_size,
                          "expected": label_for(p, base, group), "attachments": kinds,
                          "folder": "/".join(p.relative_to(base).parts[:-1]) or "(top)"})
    return items


def slug(name: str) -> str:
    return "".join(c if c.isalnum() else "-" for c in name)[:60].strip("-")


def out_dir() -> Path:
    d = Path(env("OUT_DIR", str(Path.home() / "agent-builder-replay"))).expanduser()
    if ROOT in d.resolve().parents or d.resolve() == ROOT:
        sys.exit("OUT_DIR must be outside the repository (it holds customer-derived results).")
    (d / "results").mkdir(parents=True, exist_ok=True)
    return d


def result_file(d: Path, it: dict) -> Path:
    return d / "results" / f"{it['n']:02d}-{slug(it['name'])}.json"


def estimate(it: dict) -> int:
    prep, qual = int(env("EST_PREP", "20000")), int(env("EST_QUALIFY", "80000"))
    return prep + (0 if it["group"] == "extra" else qual)   # the scanned set is expected to stop at Document Preparation


def multipart(name: str, data: bytes) -> tuple[bytes, str]:
    b = "----agentbuilder" + os.urandom(8).hex()
    body = (f'--{b}\r\nContent-Disposition: form-data; name="files"; filename="{name}"\r\nContent-Type: message/rfc822\r\n\r\n').encode() + data + f"\r\n--{b}--\r\n".encode()
    return body, f"multipart/form-data; boundary={b}"


def published_version(s: Session, slug_: str) -> str:
    code, out = s.call("GET", f"/agent-builder/agents/{slug_}/versions")
    vs = [v for v in ((out or {}).get("versions", []) if isinstance(out, dict) else []) if v.get("state") == "published"]
    if not vs:
        sys.exit(f"{slug_} has no published version on this tenant (Staff page: install / import first).")
    return sorted(vs, key=lambda v: v.get("number", 0))[-1]["id"]


def run_agent(s: Session, slug_: str, vid: str, blob: str) -> dict:
    t0 = time.time()
    code, started = s.call("POST", "/agent-builder/test-runs", {"agentSlug": slug_, "versionId": vid, "source": {"kind": "sample_files", "blobPaths": [blob]}})
    if code != 200 or not isinstance(started, dict):
        return {"error": f"start failed ({code})"}
    while time.time() - t0 < 900:
        code, rec = s.call("GET", f"/agent-builder/runs/{started['runId']}")
        run = (rec or {}).get("run") or {} if isinstance(rec, dict) else {}
        if run.get("status") in ("succeeded", "failed", "review"):
            r = (rec or {}).get("record") or {}
            out = run.get("output") or {}
            return {"status": run.get("status"), "outcome": run.get("outcome"), "decision": out.get("decision"),
                    "doc_status": out.get("status"), "confidence": out.get("confidence"), "error": run.get("error"),
                    "warnings": len(run.get("warnings") or []), "tokens": int(r.get("tokens_in") or 0) + int(r.get("tokens_out") or 0),
                    "latency_ms": r.get("latency_ms"), "wall_s": round(time.time() - t0, 1), "run_id": started["runId"]}
        time.sleep(3)
    return {"error": "timeout waiting for the run"}


def replay_eml() -> int:
    items = inventory()
    cap, batch = int(env("MAX_TOKENS", "1000000")), int(env("BATCH", "2"))
    d = out_dir()
    done = {it["n"] for it in items if result_file(d, it).exists()}
    used = sum(json.loads(result_file(d, it).read_text()).get("tokens", 0) for it in items if it["n"] in done)
    print(f"{'#':>2} {'MB':>6}  {'expected':10} {'group':8} {'est.tok':>8}  {'state':6} file  [attachments]")
    total = 0
    for it in items:
        total += estimate(it)
        print(f"{it['n']:>2} {it['size']/1e6:6.1f}  {it['expected'] or '-':10} {it['group']:8} {estimate(it):>8}  {'done' if it['n'] in done else 'todo':6} {it['name'][:60]}  {it['attachments'][:4]}")
    todo = [it for it in items if it["n"] not in done]
    print(f"\n{len(items)} tickets ({len(todo)} to do, {len(done)} done); estimate for the rest {sum(estimate(i) for i in todo):,} tokens, used so far {used:,}, cap {cap:,}.")
    print(f"next batch ({batch}): {[it['n'] for it in todo[:batch]]}; results go to {d}/results (outside the repo)")
    if not write_gate(f"log in as an FTL-tenant user, upload {min(batch, len(todo))} .eml file(s) to the test-file area and start Document Preparation (+ FTL Qualify when it reports READY/PARTIAL): REAL MODEL CALLS"):
        return 0
    s = Session()
    prep_v, qual_v = published_version(s, "document-preparation"), published_version(s, "ftl-qualify")
    for it in todo[:batch]:
        if used + estimate(it) > cap:
            print(f"stopping: {used:,} used + {estimate(it):,} estimated would pass the cap of {cap:,}")
            break
        body, ctype = multipart(it["name"], it["path"].read_bytes())
        code, up = s.call("POST", "/agent-builder/test-files", data=body, ctype=ctype, timeout=300)
        if code != 200 or not isinstance(up, dict):
            row = {"n": it["n"], "file": it["name"], "expected": it["expected"], "group": it["group"], "error": f"upload failed ({code})"}
        else:
            blob = up["files"][0]["blobPath"]
            row = {"n": it["n"], "file": it["name"], "expected": it["expected"], "group": it["group"], "size": it["size"], "attachments": it["attachments"]}
            row["prep"] = run_agent(s, "document-preparation", prep_v, blob)
            if (row["prep"].get("outcome") or "").upper() in GO_TO_QUALIFY:
                row["qualify"] = run_agent(s, "ftl-qualify", qual_v, blob)
            row["tokens"] = sum((row.get(k) or {}).get("tokens", 0) for k in ("prep", "qualify"))
        result_file(d, it).write_text(json.dumps(row, indent=2))
        used += row.get("tokens", 0)
        print(json.dumps({k: row.get(k) for k in ("n", "file", "expected", "error")} | {"prep": (row.get("prep") or {}).get("outcome"), "decision": (row.get("qualify") or {}).get("decision"), "tokens": row.get("tokens")}))
        failed = bool(row.get("error")) or any(isinstance(row.get(k), dict) and (row[k].get("error") or row[k].get("status") == "failed") for k in ("prep", "qualify"))
        if failed and env("STOP_ON_FIRST_FAILURE", "1") == "1":
            print("stopping on the first failure (STOP_ON_FIRST_FAILURE=0 to continue)")
            break
    print(f"tokens used so far {used:,} of {cap:,}. Run again for the next batch, or: python3 {sys.argv[0]} report")
    return 0


def report() -> int:
    d = out_dir()
    rows = [json.loads(p.read_text()) for p in sorted((d / "results").glob("*.json"))]
    if not rows:
        sys.exit("no results yet")
    lab = [r for r in rows if r.get("expected") and r.get("qualify")]
    dec = lambda r: (r["qualify"].get("decision") or "").lower()          # noqa: E731
    agree = [r for r in lab if dec(r) == r["expected"]]
    reversal = [r for r in lab if dec(r) in ("qualify", "disqualify") and dec(r) != r["expected"]]
    review = [r for r in rows if r.get("qualify") and dec(r) == "needs_review"]
    ran_q = [r for r in rows if r.get("qualify")]
    ocr = [r for r in rows if (r.get("prep") or {}).get("outcome") == "NEEDS_OCR"]
    tok = sum(r.get("tokens", 0) for r in rows)
    lines = ["# Agent Builder replay report", "",
             f"Tickets: {len(rows)}; labelled with a Qualify result: {len(lab)}; Qualify runs: {len(ran_q)}; tokens used: {tok:,}.", "",
             f"- Agreement with the folder label (labelled tickets): {len(agree)}/{len(lab)}" + (f" = {100*len(agree)//len(lab)}%" if lab else ""),
             f"- Needs-review rate (Qualify runs): {len(review)}/{len(ran_q)}" + (f" = {100*len(review)//len(ran_q)}%" if ran_q else ""),
             f"- Hard reversals (qualify <-> disqualify): {len(reversal)}",
             f"- Document Preparation NEEDS_OCR (stopped, goes to review): {len(ocr)}", "",
             "| # | File | Expected | Prep status/outcome | Qualify decision | Qualify status | Conf. | Tokens | Latency s |", "|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        p, q = r.get("prep") or {}, r.get("qualify") or {}
        lat = sum((x.get("latency_ms") or 0) for x in (p, q)) / 1000
        lines.append(f"| {r['n']} | {r['file'][:50]} | {r.get('expected') or '-'} | {p.get('doc_status') or p.get('status') or r.get('error') or '-'}/{p.get('outcome') or '-'} | {q.get('decision') or '-'} | {q.get('status') or '-'} | {q.get('confidence') or '-'} | {r.get('tokens', 0):,} | {lat:.0f} |")
    miss = [r for r in lab if dec(r) != r["expected"]]
    lines += ["", "## Mismatches (labelled tickets)", ""] + ([f"- #{r['n']} {r['file']}: expected {r['expected']}, got {dec(r) or '-'}" + (" (HARD REVERSAL)" if r in reversal else "") for r in miss] or ["- none"])
    lines += ["", "Qualify does not need the price book or a quote; the decision is compared with the folder name only. Folders other than QUALIFY / DISQUALIFY are unlabelled."]
    (d / "report.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines[:12]), f"\n... full report: {d/'report.md'}")
    return 0


COMMANDS = {"preflight": preflight, "clone": None, "replay-eml": replay_eml, "report": report}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit(__doc__)
    if sys.argv[1] == "clone":
        sys.exit(clone())
    sys.exit(COMMANDS[sys.argv[1]]())
