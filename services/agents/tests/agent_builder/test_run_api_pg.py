"""Run API on a real PostgreSQL: real repository, real tenant schema gate, real router (scripted model only).
Skips without AGENT_BUILDER_TEST_DATABASE_URL. The app runs in the test's own event loop (httpx ASGI transport) because the
asyncpg pool belongs to that loop."""
import asyncio

import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.runner_support import GOOD, definition, make_runner, submit

pytestmark = needs_db
A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"


def hdr(tenant):
    return {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": tenant}


def base(t):
    return f"/internal/agent-builder/tenants/{t}"


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool  # both tenants share the scratch database; isolation is by the tenant_id column


@pytest.fixture
async def app(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_max_concurrent_runs", 4, raising=False)
    a = FastAPI()
    a.include_router(run_api.router)
    a.state.ap_tenant_pools = _Pools(pool)
    a.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    a.state.agent_builder_runner_factory = lambda request, repo: make_runner(repo, [submit(GOOD)])[0]
    return a


@pytest.fixture
async def c(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


async def seed(pool, tenant):
    repo = AgentBuilderRepository(pool, tenant)
    return repo, await repo.import_definition(definition(), publish=True)


async def run(c, t, **body):
    return await c.post(base(t) + "/agent-runs", json={"agent": "toy", "inputs": {"documents": {}}, **body}, headers=hdr(t))


async def test_real_router_run_get_list_and_pagination(c, pool):
    await seed(pool, A)
    ids = []
    for _ in range(5):
        r = await run(c, A)
        assert r.status_code == 200 and r.json()["status"] == "succeeded", r.text
        ids.append(r.json()["run_id"])
    rec = (await c.get(f"{base(A)}/agent-runs/{ids[0]}", headers=hdr(A))).json()
    assert rec["run"]["output"] == GOOD and [s["kind"] for s in rec["trace"]["steps"]][:2] == ["model_call", "tool_call"]
    assert rec["record"]["started_at"] and rec["record"]["tokens_in"] == 100 and rec["record"]["model_ref"] == "tenant_default:fake"
    seen, cursor = [], None
    for _ in range(6):
        page = (await c.get(f"{base(A)}/agent-runs?limit=2" + (f"&cursor={cursor}" if cursor else ""), headers=hdr(A))).json()
        assert len(page["runs"]) <= 2
        seen += [r["id"] for r in page["runs"]]
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert len(seen) == len(set(seen)) == 5 and set(seen) == set(ids)  # every run exactly once, no cursor loop
    first = (await c.get(f"{base(A)}/agent-runs?agent=toy&status=succeeded&limit=1", headers=hdr(A))).json()
    assert first["runs"][0]["agent"] == "toy" and first["runs"][0]["agent_version"] == 1 and first["next_cursor"]
    assert (await c.get(f"{base(A)}/agent-runs?status=failed", headers=hdr(A))).json()["runs"] == []
    assert (await c.get(f"{base(A)}/agent-runs?outcome=DONE", headers=hdr(A))).json()["runs"]
    assert "output" not in first["runs"][0]  # list rows are summaries


async def test_list_filters_by_instance_and_activity(c, pool):
    await seed(pool, A)
    for inst, act in (("inst-1", "n1"), ("inst-1", "n2"), ("inst-2", "n1")):
        assert (await run(c, A, workflow_id="wf-1", instance_id=inst, activity_id=act)).status_code == 200
    rows = (await c.get(f"{base(A)}/agent-runs?instance_id=inst-1&activity_id=n1", headers=hdr(A))).json()["runs"]
    assert [(r["instance_id"], r["activity_id"]) for r in rows] == [("inst-1", "n1")]
    assert len((await c.get(f"{base(A)}/agent-runs?instance_id=inst-1", headers=hdr(A))).json()["runs"]) == 2
    assert (await c.get(f"{base(B)}/agent-runs?instance_id=inst-1", headers=hdr(B))).json()["runs"] == []  # tenant scoped


async def test_tenant_isolation_in_list_get_and_run(c, pool):
    await seed(pool, A)
    rid = (await run(c, A)).json()["run_id"]
    vid = (await c.get(f"{base(A)}/agent-runs", headers=hdr(A))).json()["runs"][0]["agent_version_id"]
    # tenant B cannot see, read or run tenant A's agent or run (404: existence is not revealed)
    assert (await c.get(f"{base(B)}/agent-runs", headers=hdr(B))).json()["runs"] == []
    assert (await c.get(f"{base(B)}/agent-runs/{rid}", headers=hdr(B))).status_code == 404
    assert (await run(c, B)).status_code == 404
    assert (await c.post(f"{base(B)}/agent-runs", json={"version_id": vid, "inputs": {}}, headers=hdr(B))).status_code == 404
    assert (await c.get(f"{base(A)}/agent-runs/{rid}", headers=hdr(B))).status_code == 403  # B's actor on A's path


async def test_async_run_tenant_health_and_stale_detection(c, pool):
    repo, v = await seed(pool, A)
    j = await run(c, A, mode="async")
    assert j.status_code == 202
    for _ in range(250):
        st = (await c.get(j.json()["location"], headers=hdr(A))).json()["record"]["status"]
        if st == "succeeded":
            break
        await asyncio.sleep(0.02)
    assert st == "succeeded"
    h = (await c.get(f"{base(A)}/health", headers=hdr(A))).json()
    assert h["status"] == "ok" and h["by_status"]["succeeded"] == 1 and h["stale_running"] == 0
    await pool.execute("INSERT INTO agents.run (tenant_id, agent_version_id, status, started_at) VALUES ($1, $2::uuid, 'running', now() - interval '3 hours')", A, v["id"])
    h = (await c.get(f"{base(A)}/health", headers=hdr(A))).json()
    assert h["status"] == "degraded" and h["stale_running"] == 1 and h["by_status"]["running"] == 1


async def test_tenant_database_failure_gives_503_for_that_request_only(app, c, pool):
    class Flaky(_Pools):
        async def acquire(self, tenant_id):
            if tenant_id == B:
                raise OSError("connect failed postgresql://user:hunter2@db/x")
            return self.pool

    app.state.ap_tenant_pools = Flaky(pool)
    await seed(pool, A)
    bad = await c.get(f"{base(B)}/agent-runs", headers=hdr(B))
    assert bad.status_code == 503 and "hunter2" not in bad.text
    assert (await c.get(f"{base(A)}/agent-runs", headers=hdr(A))).status_code == 200


async def test_migration_0004_index_exists(pool):
    assert await pool.fetchval("SELECT indexname FROM pg_indexes WHERE schemaname='agents' AND indexname='run_tenant_started_idx'") == "run_tenant_started_idx"
