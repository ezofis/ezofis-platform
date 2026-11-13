"""Publish gate, publish/rollback endpoints, stuck-run reaper. Gate judging needs no database; the endpoint, evaluation and reaper
tests use real PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL)."""
import asyncio

import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import reaper
from app.agent_builder.evaluation.cases import case_from_record
from app.agent_builder.evaluation.runner import EvalRunner, EvalSettings
from app.agent_builder.publish import judge
from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver
from app.agent_builder.store import AgentBuilderRepository
from app.agent_builder.store.startup import TenantSchemaGate
from app.agent_builder.validators.adapter import cel_validator_factory
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.eval_data import qualifier_case
from tests.agent_builder.eval_support import TOY_QUALIFIER, CaseClient, decide

A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"


# ------------------------------------------------------------ gate judging (no DB)
def ev(rate=1.0, **kw):
    s = {"version_content_hash": "h1", "skipped": 0, "store_errors": 0, "cap_reached": False, "cases": 3,
         "summary": {"qualifier": {"critical_n": 3, "critical_pass_rate": rate, "failed_rate": 0.0, "runs": 3}}}
    s.update(kw)
    return {"id": "e1", "agent_version_id": "v1", "status": "completed", "repeat_n": 1, "summary": s}


V = {"id": "v1", "content_hash": "h1"}


def reasons(e, version=V, **kw):
    return judge(e, version, min_critical_pass_rate=kw.get("min", 1.0), max_failed_rate=kw.get("maxf", 0.0))[0]


def test_gate_passes_a_verified_complete_passing_evaluation():
    r, evidence = judge(ev(), V, min_critical_pass_rate=1.0, max_failed_rate=0.0)
    assert r == [] and evidence["eval_run_id"] == "e1" and evidence["worst_critical_pass_rate"] == 1.0


@pytest.mark.parametrize("e,version,needle", [
    (ev(0.9), V, "critical pass rate 90%"),
    (ev(None), V, "n/a"),
    ({**ev(), "agent_version_id": "other"}, V, "different version"),
    (ev(), {**V, "content_hash": "changed"}, "changed after the evaluation"),
    (ev(version_content_hash=None), V, "cannot be verified"),
    ({**ev(), "status": "failed"}, V, "not completed"),
    (ev(skipped=2), V, "skipped"),
    (ev(store_errors=1), V, "could not be stored"),
    (ev(cap_reached=True), V, "token cap"),
    (ev(summary={}), V, "no critical cases"),
    (ev(summary={"qualifier": {"critical_n": 3, "critical_pass_rate": 1.0, "failed_rate": 0.2}}), V, "runner failure rate"),
])
def test_gate_refusals(e, version, needle):
    assert any(needle in r for r in reasons(e, version)), reasons(e, version)


def test_gate_threshold_is_server_side():
    assert reasons(ev(0.8), min=0.75) == [] and reasons(ev(0.7), min=0.75)


# ------------------------------------------------------------ endpoints on PG
def hdr(tenant=A, role="tenant_admin", actor="editor@example.com"):
    return {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": actor, "X-Tenant-Id": tenant}


def base(t=A):
    return f"/internal/agent-builder/tenants/{t}"


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


@pytest.fixture
async def app(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_gate", True, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_min_critical_pass_rate", 1.0, raising=False)
    a = FastAPI()
    a.include_router(run_api.router)
    a.state.ap_tenant_pools = _Pools(pool)
    a.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    return a


@pytest.fixture
async def c(app):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def qcase(case_id, label):
    return case_from_record(qualifier_case(case_id, label, tags=[label]), "qualifier")


async def evaluate(repo, version_id, plans, cases):
    client = CaseClient(plans)
    resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="SECRET-KEY-123456"))
    runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: client, validator_factory=cel_validator_factory())
    return await EvalRunner(repo, runner).run(version_id, cases, EvalSettings(repeats=1, concurrency=1))


async def draft(pool, tenant=A, defn=None):
    repo = AgentBuilderRepository(pool, tenant)
    return repo, await repo.import_definition(defn or TOY_QUALIFIER)


@needs_db
async def test_evaluation_runner_records_the_definition_hash(pool):
    repo, v = await draft(pool)
    out = await evaluate(repo, v["id"], {"alpha": [decide("qualify")]}, [qcase("alpha", "qualify")])
    er = await repo.get_eval_run(out.eval_run_id)
    assert er["summary"]["version_content_hash"] == v["content_hash"]


@needs_db
async def test_publish_refused_without_or_with_failing_evaluation_then_allowed(c, pool):
    repo, v = await draft(pool)
    url = f"{base()}/agent-versions/{v['id']}/publish"
    r = await c.post(url, json={}, headers=hdr())
    assert r.status_code == 409 and r.json()["detail"]["error"] == "publish_gate_failed" and "no completed evaluation" in r.json()["detail"]["reasons"][0]
    assert (await repo.get_version(v["id"]))["state"] == "draft"

    bad = await evaluate(repo, v["id"], {"alpha": [decide("disqualify")]}, [qcase("alpha", "qualify")])  # wrong decision: critical fail
    r = await c.post(url, json={"evaluation_id": bad.eval_run_id}, headers=hdr())
    assert r.status_code == 409 and any("critical pass rate" in x for x in r.json()["detail"]["reasons"])
    assert (await repo.get_version(v["id"]))["state"] == "draft"

    good = await evaluate(repo, v["id"], {"alpha": [decide("qualify")]}, [qcase("alpha", "qualify")])
    r = await c.post(url, json={}, headers=hdr(actor="editor@example.com"))  # the latest evaluation (good) decides
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["version"]["state"] == "published" and j["version"]["published_at"]
    assert j["version"]["meta"]["published_by"] == "editor@example.com" and j["version"]["meta"]["publish_evidence"]["eval_run_id"] == good.eval_run_id
    agent = await repo.get_agent(v["agent_id"])
    assert agent["current_version_id"] == v["id"]
    assert (await c.post(url, json={}, headers=hdr())).status_code == 409  # already published


@needs_db
async def test_edited_draft_invalidates_its_evaluation_and_foreign_evaluations_are_refused(c, pool):
    repo, v = await draft(pool)
    good = await evaluate(repo, v["id"], {"alpha": [decide("qualify")]}, [qcase("alpha", "qualify")])
    await repo.save_draft(v["agent_id"], {**TOY_QUALIFIER, "instructions": "Changed after the evaluation."})
    url = f"{base()}/agent-versions/{v['id']}/publish"
    r = await c.post(url, json={"evaluation_id": good.eval_run_id}, headers=hdr())
    assert r.status_code == 409 and any("changed after the evaluation" in x for x in r.json()["detail"]["reasons"])
    # an evaluation of another tenant's / unknown id cannot be used
    r = await c.post(url, json={"evaluation_id": "00000000-0000-0000-0000-000000000000"}, headers=hdr())
    assert r.status_code == 409 and "does not exist" in r.json()["detail"]["reasons"][0]
    assert (await c.post(url, json={"evaluation_id": "nope"}, headers=hdr())).status_code == 422


@needs_db
async def test_authorization_and_tenant_scope_of_publish(c, pool):
    repo, v = await draft(pool)
    url = f"{base()}/agent-versions/{v['id']}/publish"
    assert (await c.post(url, json={}, headers=hdr(role="viewer"))).status_code == 403
    assert (await c.post(url, json={}, headers=hdr(tenant=B))).status_code == 403
    assert (await c.post(f"{base(B)}/agent-versions/{v['id']}/publish", json={}, headers=hdr(tenant=B))).status_code == 404  # B cannot see A's version
    assert (await repo.get_version(v["id"]))["state"] == "draft"


@needs_db
async def test_publish_retires_previous_and_rollback_republishes_older(c, pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_gate", False, raising=False)  # gate itself is tested above
    repo, v1 = await draft(pool)
    r1 = await c.post(f"{base()}/agent-versions/{v1['id']}/publish", json={}, headers=hdr())
    assert r1.status_code == 200 and r1.json()["gate"] == {"gate": "disabled"}
    v2 = await repo.save_draft(v1["agent_id"], {**TOY_QUALIFIER, "instructions": "Second version."})
    assert v2["number"] == 2
    r2 = await c.post(f"{base()}/agent-versions/{v2['id']}/publish", json={}, headers=hdr(actor="other@example.com"))
    assert r2.status_code == 200
    old = await repo.get_version(v1["id"])
    assert old["state"] == "retired" and old["retired_at"] is not None and old["definition"]["instructions"] == TOY_QUALIFIER["instructions"]
    assert (await repo.get_agent(v1["agent_id"]))["current_version_id"] == v2["id"]

    slug = (await repo.get_agent(v1["agent_id"]))["slug"]
    rb = await c.post(f"{base()}/agents/{slug}/rollback", json={"version": 1}, headers=hdr(actor="admin@example.com"))
    assert rb.status_code == 200, rb.text
    new = rb.json()["version"]
    assert new["number"] == 3 and new["state"] == "published" and new["meta"]["rolled_back_from"] == 1 and new["meta"]["rolled_back_by"] == "admin@example.com"
    assert (await repo.get_version(v2["id"]))["state"] == "retired"
    assert (await repo.get_agent(v1["agent_id"]))["current_version_id"] == new["id"]
    assert (await repo.get_version(new["id"]))["definition"]["instructions"] == TOY_QUALIFIER["instructions"]
    # errors
    assert (await c.post(f"{base()}/agents/{slug}/rollback", json={"version": 3}, headers=hdr())).status_code == 409  # already published
    assert (await c.post(f"{base()}/agents/{slug}/rollback", json={"version": 99}, headers=hdr())).status_code == 404
    assert (await c.post(f"{base()}/agents/nope/rollback", json={"version": 1}, headers=hdr())).status_code == 404
    assert (await c.post(f"{base()}/agents/{slug}/rollback", json={"version": 1}, headers=hdr(role="viewer"))).status_code == 403


# ------------------------------------------------------------------ reaper
async def _insert_run(pool, tenant, version_id, status, age_s):
    return str(await pool.fetchval(
        "INSERT INTO agents.run (tenant_id, agent_version_id, status, started_at) VALUES ($1,$2::uuid,$3, now() - make_interval(secs => $4)) RETURNING id",
        tenant, version_id, status, float(age_s)))


@needs_db
async def test_reaper_abandons_only_stale_unfinished_runs_of_its_tenant(pool):
    repo, v = await draft(pool)
    other, ov = await draft(pool, B)
    stale = await _insert_run(pool, A, v["id"], "running", 7200)
    queued = await _insert_run(pool, A, v["id"], "queued", 7200)
    fresh = await _insert_run(pool, A, v["id"], "running", 60)
    done = await _insert_run(pool, A, v["id"], "succeeded", 7200)
    foreign = await _insert_run(pool, B, ov["id"], "running", 7200)
    assert await reaper.reap_pool(pool, A, 3600) == 2
    got = {r: (await repo.get_run(r))["status"] for r in (stale, queued, fresh, done)}
    assert got == {stale: "failed", queued: "failed", fresh: "running", done: "succeeded"}
    run = await repo.get_run(stale)
    assert run["error"].startswith("abandoned:") and run["finished_at"] is not None
    assert (await other.get_run(foreign))["status"] == "running"  # other tenant untouched
    assert await reaper.reap_pool(pool, A, 3600) == 0  # idempotent


@needs_db
async def test_reaper_is_safe_with_concurrent_instances(pool):
    repo, v = await draft(pool)
    ids = [await _insert_run(pool, A, v["id"], "running", 9000) for _ in range(12)]
    counts = await asyncio.gather(*(reaper.reap_pool(pool, A, 3600) for _ in range(6)))
    assert sum(counts) == 12  # every run claimed exactly once
    assert {(await repo.get_run(i))["status"] for i in ids} == {"failed"}


@needs_db
async def test_reaper_never_creates_schema_and_survives_a_broken_tenant(pool):
    class NoSchema:
        async def fetchval(self, *a):
            return False

    assert await reaper.reap_pool(NoSchema(), A, 3600) == 0

    class Broken:
        async def fetchval(self, *a):
            raise OSError("connection reset postgresql://u:hunter2@h/db")

    assert await reaper.reap_pool(Broken(), A, 3600) == 0


@needs_db
async def test_reap_known_and_periodic_loop_cover_used_tenants_and_survive_errors(pool):
    repo, v = await draft(pool)
    stale = await _insert_run(pool, A, v["id"], "running", 7200)
    gate = TenantSchemaGate("lazy")
    await gate.ensure(pool, A)

    class Pools(_Pools):
        async def acquire(self, tenant_id):
            return self.pool

    assert await reaper.reap_known(Pools(pool), gate, 3600) == 1
    assert (await repo.get_run(stale))["status"] == "failed"

    ticks = {"n": 0}

    async def fake_sleep(s):
        ticks["n"] += 1
        if ticks["n"] > 3:
            raise asyncio.CancelledError

    class Exploding:
        async def acquire(self, tenant_id):
            raise RuntimeError("boom")

    with pytest.raises(asyncio.CancelledError):
        await reaper.run_forever(Exploding(), gate, older_than_s=3600, interval_s=1, sleep=fake_sleep)
    assert ticks["n"] == 4  # kept looping through failures until cancelled


@needs_db
async def test_startup_sweep_over_catalog_reaps_without_touching_schema_less_tenants(pool):
    import asyncpg

    from tests.agent_builder.conftest import DB_URL
    from urllib.parse import urlsplit

    repo, v = await draft(pool)
    stale = await _insert_run(pool, A, v["id"], "running", 7200)
    admin = await asyncpg.connect(DB_URL)
    await admin.execute("DROP DATABASE IF EXISTS ab_reap_empty WITH (FORCE)")
    await admin.execute("CREATE DATABASE ab_reap_empty")
    u = urlsplit(DB_URL)

    def cs(db):
        return f"Host={u.hostname};Port={u.port};Database={db};Username={u.username};Password={u.password}"

    await pool.execute('CREATE SCHEMA IF NOT EXISTS catalog')
    await pool.execute('DROP TABLE IF EXISTS catalog."Tenants"')
    await pool.execute('CREATE TABLE catalog."Tenants" ("Id" uuid PRIMARY KEY, "Name" text, "ConnectionString" text, "IsActive" boolean)')
    await pool.execute('INSERT INTO catalog."Tenants" VALUES ($1,$2,$3,true),($4,$5,$6,true),($7,$8,$9,true)',
                       A, "WithSchema", cs(u.path.lstrip("/")), B, "NoSchema", cs("ab_reap_empty"), "33333333-3333-3333-3333-333333333333", "Unreachable", cs("does_not_exist"))

    async def connect(dsn):
        return await asyncpg.create_pool(dsn, min_size=1, max_size=1)

    try:
        n = await reaper.sweep_catalog(pool, base_url=DB_URL, prefix="x_", connect=connect, older_than_s=3600)
        assert n == 1 and (await repo.get_run(stale))["status"] == "failed"
        empty = await asyncpg.connect(DB_URL.rsplit("/", 1)[0] + "/ab_reap_empty")
        try:
            assert await empty.fetchval("SELECT to_regnamespace('agents') IS NULL")  # no schema was created there
        finally:
            await empty.close()
    finally:
        await pool.execute('DROP TABLE IF EXISTS catalog."Tenants"')
        await admin.execute("DROP DATABASE IF EXISTS ab_reap_empty WITH (FORCE)")
        await admin.close()
