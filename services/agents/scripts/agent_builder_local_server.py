"""Local Agent Builder server for integration runs. NEVER calls a model.

The real run + catalog routers (``app.agent_builder.api`` / ``catalog_api``), the real repository on a SCRATCH Postgres, and a scripted
model in place of the LLM: Document Preparation reads the real prepared files and reports what it sees; FTL Qualify answers with a
fixed, schema-valid decision chosen by the file names (``disqualify`` / ``review`` in a name, else qualify). It exists so the .NET engine
client and the web app can be driven against the real service without a model key, a catalog database or nonprod.

    AGENT_BUILDER_LOCAL_DATABASE_URL=postgresql://postgres:scratch@localhost:5432/agentbuilder_e2e \
    AGENT_BUILDER_LOCAL_GATEWAY_KEY=local-scratch-gateway-key-0123456789  uvicorn scripts.agent_builder_local_server:app --port 8012

The database is a throwaway: both starter agents are imported and published straight through the repository (the publish
gate is bypassed on purpose: FTL Qualify's rule books are customer data this scratch database does not have, so its resource and
rule-book validators are dropped here). Do not point this at a real database.
"""
from __future__ import annotations

import json
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import asyncpg
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import catalog_api
from app.agent_builder.definition import load_definition_file
from app.agent_builder.runner import AgentRunner, FakeModelClient, ModelConfig, ResolvedModel, StaticModelResolver, tool_turn
from app.agent_builder.store import AgentBuilderRepository, ensure_schema
from app.agent_builder.store.startup import TenantSchemaGate
from app.agent_builder.validators.adapter import cel_validator_factory

DSN = os.environ.get("AGENT_BUILDER_LOCAL_DATABASE_URL", "")
KEY = os.environ.get("AGENT_BUILDER_LOCAL_GATEWAY_KEY", "local-scratch-gateway-key-0123456789")
BUILTIN = Path(__file__).resolve().parents[1] / "app" / "agent_builder" / "builtin"
CONTRACTS = Path(__file__).resolve().parents[3] / "contracts" / "agent-builder" / "fixtures"
TENANTS = [t for t in os.environ.get("AGENT_BUILDER_LOCAL_TENANTS", "11111111-1111-4111-8111-111111111111").split(",") if t]


class _Pools:
    def __init__(self, pool: asyncpg.Pool):
        self.pool = pool

    async def acquire(self, tenant_id: str) -> asyncpg.Pool:
        return self.pool  # one scratch database for every tenant; isolation is the tenant_id column


def _names(body: dict[str, Any]) -> list[str]:
    files = ((body.get("inputs") or {}).get("files")) or []
    return [str(f.get("name") or f.get("blob_path") or "").lower() for f in files if isinstance(f, dict)]


def _tool_text(request: Any, name: str) -> dict[str, Any] | None:
    for m in request.messages:
        if m.get("role") == "tool" and m.get("name", name) == name or (m.get("role") == "tool" and "overall_status" in str(m.get("content"))):
            try:
                return json.loads(m["content"])
            except Exception:  # noqa: BLE001
                continue
    return None


def _docprep_turn(request: Any) -> dict[str, Any]:
    listed = _tool_text(request, "list_attachments")
    if listed is None:
        return tool_turn(("list_attachments", {}))
    docs, first_ok = [], False
    for d in listed["documents"]:
        kind = d.get("kind")
        role = "message" if kind == "email_body" else ("specification" if d.get("status") == "ok" and not first_ok else "supporting")
        first_ok = first_ok or role == "specification"
        docs.append({"doc_id": d["doc_id"], "name": d["name"], "kind": kind, "status": d["status"], "reason": d.get("reason"),
                     "page_count": d.get("pages") if isinstance(d.get("pages"), int) else d.get("page_count"), "role": role})
    ok = [d for d in docs if d["status"] == "ok" and d["kind"] != "email_body"]
    status = listed["overall_status"]
    spec = next((d["doc_id"] for d in docs if d["role"] == "specification"), None)
    out = {"status": status, "summary": f"{len(ok)} document(s) readable.", "spec_doc_id": spec, "documents": docs,
           "rfq": {k: None for k in ("project_name", "customer_name", "contact_name", "contact_email", "contact_phone", "deadline", "site_address", "request_summary")},
           "headings": [], "needs_ocr": listed.get("needs_ocr", []), "unreadable": [d["name"] for d in docs if d["status"] == "unreadable"], "warnings": []}
    return tool_turn(("submit_output", {"output": out}))


def _qualify_turn(decision: str):
    base = json.loads((CONTRACTS / "envelopes" / f"ftl-qualify.{ 'qualify' if decision == 'qualify' else decision}.json").read_text())["output"]

    def respond(request: Any) -> dict[str, Any]:
        return tool_turn(("submit_output", {"output": base}))

    return respond


def _tool_names(request: Any) -> set[str]:
    return {str((t.get("function") or t).get("name")) for t in (request.tools or [])}


def _factory(request: Any, repo: Any) -> Any:
    body = getattr(request, "_json", None) or {}
    names = " ".join(_names(body))
    decision = "disqualify" if "disqualify" in names else ("needs_review" if "review" in names else "qualify")
    qualify = _qualify_turn(decision)

    def respond(model_request: Any) -> dict[str, Any]:
        # Which agent is asking is told by its tools (the run body may only carry a version id).
        return _docprep_turn(model_request) if "list_attachments" in _tool_names(model_request) else qualify(model_request)

    fake = FakeModelClient([respond] * 6, model="scripted-local")
    resolved = ResolvedModel(label="local:scripted", primary=ModelConfig(model="scripted-local", api_key="local-not-a-key"))
    return AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: fake, validator_factory=cel_validator_factory())


async def _seed(pool: asyncpg.Pool) -> None:
    await ensure_schema(pool, force=True)
    for tenant in TENANTS:
        repo = AgentBuilderRepository(pool, tenant)
        for slug in ("document-preparation", "ftl-qualify"):
            if await repo.find_agent_by_slug(slug) is not None:
                continue
            d = load_definition_file(BUILTIN / f"{slug}.yaml").to_dict()
            if slug == "ftl-qualify":
                d["validators"] = [v for v in d.get("validators", []) if "rule" not in json.dumps(v).lower() and "lookup" not in json.dumps(v).lower()]
                d["resources"] = []
                d["rulebooks"] = []
            await repo.import_definition(d, publish=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    if not DSN:
        raise RuntimeError("AGENT_BUILDER_LOCAL_DATABASE_URL is required (a scratch database).")
    db_name = DSN.rsplit("/", 1)[-1].split("?")[0].lower()
    if not any(w in db_name for w in ("scratch", "e2e", "test", "local")):
        # _seed drops nothing but force-ensures the schema and imports agents with validators removed: never against a real database.
        raise RuntimeError(f"Refusing to start: database {db_name!r} does not look like a scratch database (name must contain scratch, e2e, test or local).")
    pool = await asyncpg.create_pool(DSN, min_size=1, max_size=8)
    await _seed(pool)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    app.state.agent_builder_runner_factory = _factory
    yield
    await pool.close()


config._base_settings().gateway_admin_key = KEY  # the shared key the routers check (X-Gateway-Key)
app = FastAPI(lifespan=lifespan)
app.include_router(run_api.router)
app.include_router(catalog_api.router)
