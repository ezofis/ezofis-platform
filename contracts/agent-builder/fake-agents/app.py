"""Fake agents server for Phase 2 development (contract 4.2). Serves the fixtures; nothing here calls a model or a database.

    uvicorn app:app --port 8011

Headers are checked loosely, like the real service: X-Gateway-Key must be present (any value), X-Actor-Role must be one of
staff | tenant_admin | workflow_engine | tenant_user, tenant_user needs X-Actor-Perms, workflow_engine may only create/get/list runs.
Scenario for a run: header X-Fake-Scenario (e.g. needs_review), else inferred from the agent and the file names (a name containing
"scan" -> needs_ocr / needs_review, "broken" -> nothing-readable), else the happy path. X-Fake-Polls (default 1): how many GETs an
async run answers `running` before it finishes. State is in memory and per process.
"""
from __future__ import annotations

import copy
import json
import uuid
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
ROLES = ("staff", "tenant_admin", "workflow_engine", "tenant_user")
ACTIONS = ("view", "create", "edit", "delete", "approve", "export", "manage")
ENGINE_ROUTES = {"run_create", "run_get", "run_list"}

app = FastAPI(title="Fake agents (Agent Builder contract 4.2)")
RUNS: dict[str, dict[str, Any]] = {}      # run_id -> {"envelope", "polls_left", "idem", "tenant"}
IDEM: dict[tuple[str, str], str] = {}     # (tenant, key) -> run_id


def fx(rel: str) -> Any:
    return json.loads((FIXTURES / rel).read_text(encoding="utf-8"))


def norm(t: str) -> str:
    return (t or "").replace("-", "").strip().lower()


def authorize(headers: dict[str, str], tenant: str, route: str, need: Optional[str] = None, staff_only: bool = False) -> str:
    if not (headers.get("x-gateway-key") or "").strip():
        raise HTTPException(401, "Unauthorized")
    role = (headers.get("x-actor-role") or "").strip().lower()
    if role not in ROLES or not (headers.get("x-actor") or "").strip():
        raise HTTPException(403, "Forbidden")
    if role != "staff" and norm(headers.get("x-tenant-id", "")) != norm(tenant):
        raise HTTPException(403, "Forbidden")
    if staff_only and role != "staff":
        raise HTTPException(403, "Forbidden")
    if role == "workflow_engine" and route not in ENGINE_ROUTES:
        raise HTTPException(403, "Forbidden")
    if role == "tenant_user":
        perms = {p.strip() for p in (headers.get("x-actor-perms") or "").split(",") if p.strip()}
        if not perms or not perms <= set(ACTIONS) or (need and need not in perms):
            raise HTTPException(403, "Forbidden")
    return role


def pick_scenario(agent: str, files: list[dict[str, Any]], header: Optional[str]) -> str:
    if header:
        return header
    names = " ".join(str(f.get("name", "")) for f in files).lower()
    if agent == "document-preparation":
        return "needs_ocr" if "scan" in names and len(files) == 1 else "partial" if "scan" in names else "nothing-readable" if "broken" in names else "prepared"
    return "needs_review" if "scan" in names else "disqualify" if "newcon" in names else "qualify"


def envelope_for(agent: str, scenario: str) -> dict[str, Any]:
    rel = f"envelopes/{agent}.{scenario}.json"
    if not (FIXTURES / rel).exists():
        raise HTTPException(422, f"no fixture for scenario {scenario!r} of agent {agent!r}")
    return fx(rel)


def agents() -> list[dict[str, Any]]:
    return fx("responses/agents.list.json")["agents"]


def agent_or_404(slug: str) -> dict[str, Any]:
    a = next((x for x in agents() if x["slug"] == slug), None)
    if a is None:
        raise HTTPException(404, "Agent not found.")
    return a


@app.get("/internal/agent-builder/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "problems": [], "fake": True}


@app.get("/internal/agent-builder/tenants/{tenant}/agents")
def list_agents(tenant: str, request: Request, status: str = "published") -> Any:
    authorize(request.headers, tenant, "agent_read", "view")
    return {"agents": agents() if status in ("published", "active") else []}


@app.get("/internal/agent-builder/tenants/{tenant}/agents/{slug}")
def get_agent(tenant: str, slug: str, request: Request) -> Any:
    authorize(request.headers, tenant, "agent_read", "view")
    agent_or_404(slug)
    return fx(f"responses/agent.{slug}.json")


@app.get("/internal/agent-builder/tenants/{tenant}/agents/{slug}/versions")
def get_versions(tenant: str, slug: str, request: Request) -> Any:
    authorize(request.headers, tenant, "agent_read", "view")
    agent_or_404(slug)
    return fx(f"responses/versions.{slug}.json")


@app.get("/internal/agent-builder/tenants/{tenant}/agent-versions/{version_id}/summary")
def version_summary(tenant: str, version_id: str, request: Request) -> Any:
    authorize(request.headers, tenant, "agent_read", "view")
    for a in agents():
        s = fx(f"responses/version-summary.{a['slug']}.json")
        if s["version_id"] == version_id:
            return s
    raise HTTPException(404, "Version not found.")


@app.post("/internal/agent-builder/tenants/{tenant}/agents/import", status_code=201)
async def import_agent(tenant: str, request: Request) -> Any:
    authorize(request.headers, tenant, "agent_import", "edit")
    body = await request.json()
    if not isinstance(body, dict) or not body.get("definition"):
        raise HTTPException(422, "body must contain definition")
    return {"version": {"id": str(uuid.uuid4()), "agent_id": str(uuid.uuid4()), "number": 2, "state": "draft", "content_hash": "sha256:" + "c" * 64, "published_at": None, "meta": {}}}


@app.post("/internal/agent-builder/tenants/{tenant}/starter-agents/install")
def install_starters(tenant: str, request: Request) -> Any:
    authorize(request.headers, tenant, "starter_install", staff_only=True)
    return fx("responses/starter-agents.install.response.json")


@app.post("/internal/agent-builder/tenants/{tenant}/agent-runs")
async def create_run(tenant: str, request: Request) -> Any:
    authorize(request.headers, tenant, "run_create", "create")
    body = await request.json()
    if not isinstance(body, dict) or not isinstance(body.get("inputs"), dict):
        raise HTTPException(422, "inputs must be an object")
    slug = body.get("agent")
    if not slug and body.get("version_id"):
        slug = next((a["slug"] for a in agents() if a["current_version_id"] == body["version_id"]), None)
    agent_or_404(slug or "")
    key = body.get("idempotency_key")
    if key and (tenant, key) in IDEM:
        r = RUNS[IDEM[(tenant, key)]]
        env = r["envelope"] if r["polls_left"] <= 0 else {**r["envelope"], "status": "running", "output": None}
        return JSONResponse({"run_id": env["run_id"], "status": "running", "mode": "async", "correlation_id": env["correlation_id"], "created": False,
                             "location": f"/internal/agent-builder/tenants/{tenant}/agent-runs/{env['run_id']}"} if body.get("mode") == "async" else env)
    scenario = pick_scenario(slug, (body["inputs"].get("files") or []), request.headers.get("x-fake-scenario"))
    env = envelope_for(slug, scenario)
    env["run_id"] = str(uuid.uuid4())
    env["correlation_id"] = body.get("correlation_id") or env["correlation_id"]
    polls = int(request.headers.get("x-fake-polls", "1"))
    RUNS[env["run_id"]] = {"envelope": env, "polls_left": polls if body.get("mode") == "async" else 0, "tenant": tenant, "body": {k: body.get(k) for k in ("workflow_id", "instance_id", "activity_id", "attempt")}}
    if key:
        IDEM[(tenant, key)] = env["run_id"]
    if body.get("mode") == "async":
        return JSONResponse({"run_id": env["run_id"], "status": "running", "mode": "async", "correlation_id": env["correlation_id"], "created": True,
                             "location": f"/internal/agent-builder/tenants/{tenant}/agent-runs/{env['run_id']}"}, status_code=202)
    return env


def current(run_id: str) -> dict[str, Any]:
    r = RUNS.get(run_id)
    if r is None:
        raise HTTPException(404, "Run not found.")
    if r["polls_left"] > 0:
        r["polls_left"] -= 1
        running = copy.deepcopy(r["envelope"])
        running.update(status="running", outcome=None, output=None, error=None, review=None, summary=None, insight=None, warnings=[])
        running["display"] = {k: None for k in running["display"]}
        running["usage"] = {"tokens_in": 0, "tokens_out": 0, "latency_ms": 0, "tool_calls": 0}
        return running
    return r["envelope"]


@app.get("/internal/agent-builder/tenants/{tenant}/agent-runs/{run_id}")
def get_run(tenant: str, run_id: str, request: Request, detail: str = "summary") -> Any:
    role = authorize(request.headers, tenant, "run_get", "view")
    if detail == "full" and role in ("workflow_engine",):
        raise HTTPException(403, "Forbidden")
    if RUNS.get(run_id, {}).get("tenant", tenant) != tenant:
        raise HTTPException(404, "Run not found.")
    env = current(run_id)
    rec = fx("responses/run-record.ftl-qualify.qualify.json")
    rec["run"] = env
    rec["record"].update(status=env["status"], outcome=env["outcome"], correlation_id=env["correlation_id"], **{k: v for k, v in (RUNS[run_id]["body"] or {}).items() if v is not None})
    rec["trace"]["detail"] = detail
    return rec


@app.get("/internal/agent-builder/tenants/{tenant}/agent-runs")
def list_runs(tenant: str, request: Request, agent: Optional[str] = None, status: Optional[str] = None, limit: int = 50) -> Any:
    authorize(request.headers, tenant, "run_list", "view")
    rows = [r["envelope"] for r in RUNS.values() if r["tenant"] == tenant and (not agent or r["envelope"]["agent"] == agent) and (not status or r["envelope"]["status"] == status)]
    return {"runs": [{"id": e["run_id"], "status": e["status"], "outcome": e["outcome"], "agent": e["agent"], "agent_version": e["agent_version"], "correlation_id": e["correlation_id"]}
                     for e in rows[-limit:][::-1]], "next_cursor": None}


@app.get("/fake/scenarios")
def scenarios() -> Any:
    out: dict[str, list[str]] = {}
    for p in sorted((FIXTURES / "envelopes").glob("*.json")):
        agent, scenario = p.stem.split(".", 1)
        out.setdefault(agent, []).append(scenario)
    return out


@app.post("/fake/reset")
def reset() -> Any:
    RUNS.clear()
    IDEM.clear()
    return {"ok": True}
