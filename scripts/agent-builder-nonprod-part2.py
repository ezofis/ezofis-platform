#!/usr/bin/env python3
"""Agent Builder Phase 2, part 2: rollout on NONPROD (install starters, clone "RFQ Process (generic)", replay).

DRY RUN BY DEFAULT: every command only reads and prints what it WOULD do. Set APPLY=1 to write. Standard library only.
Run from the repo root, on your Mac, only after the Phase 2 PR is merged and nonprod has deployed it.

  python3 scripts/agent-builder-nonprod-part2.py preflight         # read-only: flag, agents, source workflow, form
  python3 scripts/agent-builder-nonprod-part2.py install-starters  # staff install of Document Preparation + FTL Qualify
  python3 scripts/agent-builder-nonprod-part2.py clone             # builds "RFQ Process (generic)" from the source workflow
  python3 scripts/agent-builder-nonprod-part2.py replay            # evaluation + replay over the stored qualifier tickets

Settings (environment; secrets are read from FILES and never printed):
  API_BASE          nonprod API root, e.g. https://<nonprod host>/api      (required; refused if it looks like production)
  TOKEN_FILE        file holding an admin bearer token for the nonprod tenant
  TENANT_ID         nonprod tenant guid (also sent as X-Tenant-Id)
  AGENTS_URL        agents service base reachable from here (install only)
  GATEWAY_KEY_FILE  file holding the gateway key (install only)
  SOURCE_WORKFLOW   name of the workflow to clone                          (default "RFQ Process")
  CASES_DIR         evaluation cases directory kept OUTSIDE the repo (24 stored qualifier tickets incl. the scanned-PDF case)
  DATABASE_URL      nonprod agents/tenant database URL for the evaluation runner (replay only)
  MAX_TOKENS        hard token cap for the replay                          (default 1000000, the approved budget)
"""
from __future__ import annotations

import copy
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "contracts" / "agent-builder" / "fixtures" / "node-settings"
APPLY = os.environ.get("APPLY") == "1"
NEW_NAME = "RFQ Process (generic)"


def env(name: str, default: str | None = None, required: bool = False) -> str:
    v = os.environ.get(name, default)
    if required and not v:
        sys.exit(f"missing {name} (see the header of this script)")
    return v or ""


def secret(name: str) -> str:
    p = Path(env(name, required=True)).expanduser()
    return p.read_text().strip()


def api_base() -> str:
    base = env("API_BASE", required=True).rstrip("/")
    low = base.lower()
    if "nonprod" not in low and "localhost" not in low and "127.0.0.1" not in low:
        sys.exit(f"refusing API_BASE {base!r}: it does not look like nonprod (no 'nonprod' in the host). Production is never touched by this script.")
    return base


def call(method: str, url: str, headers: dict[str, str], body: object | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:  # noqa: BLE001
            return e.code, raw[:300].decode("utf-8", "replace")


def api(method: str, path: str, body: object | None = None):
    base = api_base()  # first: a production-looking address is refused before any secret is read
    h = {"Authorization": f"Bearer {secret('TOKEN_FILE')}", "X-Tenant-Id": env("TENANT_ID", required=True)}
    return call(method, f"{base}{path}", h, body)


def write_gate(what: str) -> bool:
    if APPLY:
        print(f"WRITE: {what}")
        return True
    print(f"[dry run] would: {what}   (set APPLY=1 to do it)")
    return False


# ------------------------------------------------------------------ preflight
def find_workflow(name: str):
    code, data = api("GET", "/Workflows")
    items = data if isinstance(data, list) else (data or {}).get("items") or (data or {}).get("workflows") or []
    return [w for w in items if isinstance(w, dict) and str(w.get("name") or w.get("Name")).strip().lower() == name.lower()]


def preflight() -> int:
    code, st = api("GET", "/agent-builder/status")
    print("agent-builder status:", code, st)
    code, ag = api("GET", "/agent-builder/agents?status=published")
    print("published agents:", code, [a.get("slug") for a in (ag or {}).get("agents", [])] if isinstance(ag, dict) else ag)
    src = find_workflow(env("SOURCE_WORKFLOW", "RFQ Process"))
    print(f"source workflow '{env('SOURCE_WORKFLOW', 'RFQ Process')}':", [(w.get("id") or w.get("Id")) for w in src])
    print("existing clone:", [(w.get("id") or w.get("Id")) for w in find_workflow(NEW_NAME)])
    return 0


# ------------------------------------------------------------------ install starters
def install_starters() -> int:
    url = f"{env('AGENTS_URL', required=True).rstrip('/')}/internal/agent-builder/tenants/{env('TENANT_ID', required=True)}/starter-agents/install"
    if not write_gate(f"POST {url} as staff (Document Preparation published; FTL Qualify installed as a DRAFT with issues until its rule books exist)"):
        return 0
    code, out = call("POST", url, {"X-Gateway-Key": secret("GATEWAY_KEY_FILE"), "X-Actor-Role": "staff", "X-Actor": "agent-builder-rollout", "X-Tenant-Id": env("TENANT_ID")})
    print(code, json.dumps(out, indent=2)[:1500])
    return 0 if code == 200 else 1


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


def clone() -> int:
    src_list = find_workflow(env("SOURCE_WORKFLOW", "RFQ Process"))
    if len(src_list) != 1:
        sys.exit(f"expected one source workflow, found {len(src_list)}")
    wid = src_list[0].get("id") or src_list[0].get("Id")
    code, wf = api("GET", f"/Workflows/{wid}")
    if code != 200:
        sys.exit(f"cannot read source workflow: {code}")
    designer, _ = designer_json(wf)
    clone_json = build_clone(designer, wf.get("formId") or wf.get("FormId"))
    print(f"source blocks: {[(b.get('Id') or b.get('id'), b.get('Type') or b.get('type')) for b in (designer.get('Blocks') or designer.get('blocks'))]}")
    print(f"clone blocks:  {[(b['Id'], b['Type']) for b in clone_json['Blocks']]}")
    if find_workflow(NEW_NAME):
        sys.exit(f"'{NEW_NAME}' already exists: nothing written")
    if write_gate(f"POST /Workflows to create '{NEW_NAME}' (NOT published; the original is not touched)"):
        code, out = api("POST", "/Workflows", {"workflowJson": clone_json, "name": NEW_NAME})
        print(code, out)
        return 0 if code in (200, 201) else 1
    return 0


# ------------------------------------------------------------------ replay
def replay() -> int:
    cases = env("CASES_DIR", required=True)
    cap = env("MAX_TOKENS", "1000000")
    base = [sys.executable, "-m", "app.agent_builder.evaluation"]
    cwd = ROOT / "services" / "agents"
    definition = str(cwd / "app" / "agent_builder" / "builtin" / "ftl-qualify.yaml")
    common = ["--cases", cases, "--kind", "qualifier", "--definition", definition, "--tenant", env("TENANT_ID", required=True), "--repeats", "1", "--max-tokens", cap]
    print("== token estimate (no model call)")
    est = subprocess.run(base + ["estimate", "--cases", cases, "--kind", "qualifier", "--definition", definition, "--repeats", "1"], cwd=cwd)
    if est.returncode != 0:
        return est.returncode
    if not write_gate(f"run the evaluation on ALL stored qualifier cases (24 incl. the scanned-PDF case) with a hard cap of {cap} tokens: REAL MODEL CALLS, billed"):
        return 0
    out = ROOT / "eval-out" / "p2-replay"
    return subprocess.run(base + ["run", *common, "--database-url", env("DATABASE_URL", required=True), "--split", "all", "--allow-holdout", "--yes", "--out", str(out)], cwd=cwd).returncode


COMMANDS = {"preflight": preflight, "install-starters": install_starters, "clone": clone, "replay": replay}

if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in COMMANDS:
        sys.exit(__doc__)
    sys.exit(COMMANDS[sys.argv[1]]())
