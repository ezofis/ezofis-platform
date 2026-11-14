"""Tenant `agents` schema management inside the service (store/startup.py): lazy gate, failure confinement, startup pass.
Fake schema objects (no database) plus real-Postgres tests that skip without AGENT_BUILDER_TEST_DATABASE_URL."""
import asyncio
import logging

import pytest
from fastapi import HTTPException

from app.agent_builder.api_common import tenant_pool
from app.agent_builder.store.schema import SchemaChecksumError
from app.agent_builder.store.startup import AgentBuilderUnavailable, TenantSchemaGate, ensure_known_tenants, normalize_mode
from tests.agent_builder.conftest import DB_URL, needs_db

T1, T2 = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
SECRET_DSN = "postgresql://appuser:Sup3rS3cret@db.internal.example.com:5432/tenant"


class FakeSchema:
    def __init__(self, fail_for=None, exc=None):
        self.calls = []
        self.fail_for = fail_for or set()
        self.exc = exc or RuntimeError(f"could not connect to {SECRET_DSN} password=Sup3rS3cret")

    async def ensure(self, pool, *, force=False):
        self.calls.append(pool)
        if pool in self.fail_for:
            raise self.exc
        return ["0001_core"]


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


# ------------------------------------------------------------------ gate
async def test_lazy_gate_applies_once_per_tenant():
    schema = FakeSchema()
    gate = TenantSchemaGate("lazy", schema=schema)
    await gate.ensure("poolA", T1)
    await gate.ensure("poolA", T1)
    await gate.ensure("poolB", T2)
    assert schema.calls == ["poolA", "poolB"]
    assert gate.snapshot() == {"mode": "lazy", "tenants_ready": 2, "tenants_failing": 0}


async def test_concurrent_first_use_in_one_process_runs_one_ensure():
    started = asyncio.Event()

    class Slow(FakeSchema):
        async def ensure(self, pool, *, force=False):
            self.calls.append(pool)
            started.set()
            await asyncio.sleep(0.05)
            return []

    schema = Slow()
    gate = TenantSchemaGate("lazy", schema=schema)
    await asyncio.gather(*(gate.ensure("p", T1) for _ in range(5)))
    assert len(schema.calls) == 1


async def test_failure_is_confined_to_its_tenant_and_remembered_then_retried(caplog):
    clock = Clock()
    schema = FakeSchema(fail_for={"badpool"})
    gate = TenantSchemaGate("lazy", schema=schema, retry_after_s=60, clock=clock)
    with caplog.at_level(logging.INFO, logger="orchestrator.agent_builder"):
        with pytest.raises(AgentBuilderUnavailable) as e1:
            await gate.ensure("badpool", T1)
        await gate.ensure("goodpool", T2)  # another tenant is not affected
        n = len(schema.calls)
        with pytest.raises(AgentBuilderUnavailable):
            await gate.ensure("badpool", T1)  # inside the cool-down: no database call
        assert len(schema.calls) == n
        clock.t += 61
        schema.fail_for.clear()
        await gate.ensure("badpool", T1)  # retried after the cool-down, now fine
    assert gate.snapshot()["tenants_failing"] == 0
    everything = str(e1.value) + " " + " ".join(r.getMessage() + str(r.__dict__) for r in caplog.records)
    assert "Sup3rS3cret" not in everything and "appuser" not in everything and SECRET_DSN not in everything
    assert any(r.getMessage() == "agent_builder_schema_ensure_failed" for r in caplog.records)


async def test_checksum_error_has_its_own_safe_message():
    gate = TenantSchemaGate("lazy", schema=FakeSchema(fail_for={"p"}, exc=SchemaChecksumError("agents migration 0001_core was edited ...")))
    with pytest.raises(AgentBuilderUnavailable) as e:
        await gate.ensure("p", T1)
    assert "modified" in str(e.value) and "0001" not in str(e.value)


async def test_mode_off_never_touches_a_database():
    schema = FakeSchema()
    gate = TenantSchemaGate("off", schema=schema)
    with pytest.raises(AgentBuilderUnavailable):
        await gate.ensure("p", T1)
    assert schema.calls == []


def test_unknown_mode_falls_back_to_lazy():
    assert normalize_mode("startup") == "startup" and normalize_mode(" OFF ") == "off"
    assert normalize_mode("sometimes") == "lazy" and normalize_mode(None) == "lazy"
    assert TenantSchemaGate("nonsense").mode == "lazy"


# ------------------------------------------------------ request helper
class _State:
    pass


class _App:
    def __init__(self):
        self.state = _State()


class _Req:
    def __init__(self, pools, gate):
        self.app = _App()
        self.app.state.ap_tenant_pools = pools
        self.app.state.agent_builder_schema_gate = gate


class _Pools:
    def __init__(self, bad=()):
        self.bad = set(bad)

    async def acquire(self, tenant_id):
        if tenant_id in self.bad:
            raise OSError(f"connect failed {SECRET_DSN}")
        return f"pool-{tenant_id[:2]}"


async def test_tenant_pool_maps_failures_to_503_for_that_tenant_only():
    gate = TenantSchemaGate("lazy", schema=FakeSchema(fail_for={"pool-22"}))
    req = _Req(_Pools(bad={"33333333-3333-3333-3333-333333333333"}), gate)
    assert await tenant_pool(req, T1) == "pool-11"
    for tid in (T2, "33333333-3333-3333-3333-333333333333"):
        with pytest.raises(HTTPException) as e:
            await tenant_pool(req, tid)
        assert e.value.status_code == 503 and "Sup3rS3cret" not in str(e.value.detail) and "appuser" not in str(e.value.detail)
    assert await tenant_pool(req, T1) == "pool-11"


async def test_tenant_pool_without_pools_is_503():
    req = _Req(None, TenantSchemaGate("lazy", schema=FakeSchema()))
    with pytest.raises(HTTPException) as e:
        await tenant_pool(req, T1)
    assert e.value.status_code == 503


# ------------------------------------------------- startup pass, fakes
class _CatalogConn:
    def __init__(self, rows, boom=False):
        self.rows, self.boom = rows, boom

    async def fetch(self, *a):
        if self.boom:
            raise RuntimeError(f"catalog down {SECRET_DSN}")
        return self.rows


class _CatalogPool:
    def __init__(self, rows, boom=False):
        self.conn = _CatalogConn(rows, boom)

    def acquire(self):
        conn = self.conn

        class Ctx:
            async def __aenter__(self_):
                return conn

            async def __aexit__(self_, *a):
                return False

        return Ctx()


class _TenantPool:
    def __init__(self, fail):
        self.fail, self.closed = fail, False

    def acquire(self):
        raise AssertionError("not used: FakeEnsure replaces the schema")

    async def close(self):
        self.closed = True


async def test_startup_pass_reports_each_tenant_and_never_raises(monkeypatch, caplog):
    rows = [
        {"id": T1, "name": "One", "connection_string": "Host=h1;Database=ok_db;Username=u;Password=pw1"},
        {"id": T2, "name": "Two", "connection_string": "Host=h2;Database=bad_db;Username=u;Password=pw2"},
        {"id": "not-a-uuid", "name": "Three", "connection_string": ""},
    ]

    async def connect(dsn):
        if "bad_db" in dsn:
            raise OSError(f"cannot connect {dsn}")
        return _TenantPool(False)

    class OkSchema:
        async def ensure(self, pool, *, force=False):
            return ["0001_core"]

    monkeypatch.setattr("app.agent_builder.store.provision.TenantAgentsSchema", OkSchema)
    gate = TenantSchemaGate("startup", schema=FakeSchema())
    with caplog.at_level(logging.INFO, logger="orchestrator.agent_builder"):
        counts = await ensure_known_tenants(_CatalogPool(rows), base_url="postgresql://u:p@h/db", prefix="ezofis_Tenant_", connect=connect, gate=gate)
    assert counts == {"ok": 1, "failed": 1, "skipped": 1}
    assert gate.snapshot()["tenants_ready"] == 1
    text = " ".join(r.getMessage() + str(r.__dict__) for r in caplog.records)
    assert "pw1" not in text and "pw2" not in text and "postgresql://" not in text


async def test_startup_pass_survives_a_catalog_failure(caplog):
    with caplog.at_level(logging.INFO, logger="orchestrator.agent_builder"):
        counts = await ensure_known_tenants(_CatalogPool([], boom=True), base_url="postgresql://u:p@h/db", prefix="x_", connect=None)
    assert counts == {"ok": 0, "failed": 0, "skipped": 0}
    text = " ".join(r.getMessage() + str(r.__dict__) for r in caplog.records)
    assert "Sup3rS3cret" not in text and "agent_builder_schema_startup_failed" in text


async def test_startup_pass_is_cancellable():
    async def connect(dsn):
        await asyncio.sleep(30)

    rows = [{"id": T1, "name": "One", "connection_string": "Host=h1;Database=d;Username=u;Password=p"}]
    task = asyncio.create_task(ensure_known_tenants(_CatalogPool(rows), base_url="postgresql://u:p@h/db", prefix="x_", connect=connect))
    await asyncio.sleep(0.05)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


# ---------------------------------------------------- real Postgres
def _admin_and_url(dbname):
    from urllib.parse import urlsplit, urlunsplit

    p = urlsplit(DB_URL)
    return urlunsplit((p.scheme, p.netloc, f"/{dbname}", "", ""))


@needs_db
async def test_two_instances_starting_together_apply_once_and_converge():
    import asyncpg

    from app.agent_builder.store.schema import TenantAgentsSchema, load_migrations

    admin = await asyncpg.connect(DB_URL)
    await admin.execute("DROP DATABASE IF EXISTS ab_gate_race WITH (FORCE)")
    await admin.execute("CREATE DATABASE ab_gate_race")
    url = _admin_and_url("ab_gate_race")
    pools = [await asyncpg.create_pool(url, min_size=1, max_size=3) for _ in range(4)]
    try:
        gates = [TenantSchemaGate("lazy", schema=TenantAgentsSchema()) for _ in pools]
        await asyncio.gather(*(g.ensure(p, T1) for g, p in zip(gates, pools)))
        rows = await pools[0].fetch("SELECT version FROM agents.schema_migrations ORDER BY version")
        assert [r["version"] for r in rows] == [m.version for m in load_migrations()]
    finally:
        for p in pools:
            await p.close()
        await admin.execute("DROP DATABASE IF EXISTS ab_gate_race WITH (FORCE)")
        await admin.close()


@needs_db
async def test_startup_pass_on_scratch_databases_is_idempotent_and_confined():
    import asyncpg

    from app.agent_builder.store.schema import load_migrations

    admin = await asyncpg.connect(DB_URL)
    names = ["ab_gate_t1", "ab_gate_t2"]
    for n in names:
        await admin.execute(f"DROP DATABASE IF EXISTS {n} WITH (FORCE)")
        await admin.execute(f"CREATE DATABASE {n}")
    cat_url = _admin_and_url("agentbuilder_test")
    catalog = await asyncpg.create_pool(cat_url, min_size=1, max_size=2)
    await catalog.execute('CREATE SCHEMA IF NOT EXISTS catalog')
    await catalog.execute('DROP TABLE IF EXISTS catalog."Tenants"')
    await catalog.execute('CREATE TABLE catalog."Tenants" ("Id" uuid PRIMARY KEY, "Name" text, "ConnectionString" text, "IsActive" boolean)')
    from urllib.parse import urlsplit

    u = urlsplit(DB_URL)

    def cs(db):
        return f"Host={u.hostname};Port={u.port};Database={db};Username={u.username};Password={u.password}"

    await catalog.execute('INSERT INTO catalog."Tenants" VALUES ($1,$2,$3,true),($4,$5,$6,true),($7,$8,$9,false)',
                          T1, "One", cs(names[0]), T2, "Two", cs(names[1]),
                          "33333333-3333-3333-3333-333333333333", "Inactive", cs("does_not_exist"))
    await catalog.execute('INSERT INTO catalog."Tenants" VALUES ($1,$2,$3,true)', "44444444-4444-4444-4444-444444444444", "Broken", cs("does_not_exist"))

    async def connect(dsn):
        return await asyncpg.create_pool(dsn, min_size=1, max_size=2)

    try:
        gate = TenantSchemaGate("startup")
        kw = dict(base_url=cat_url, prefix="ab_nomatch_", connect=connect, gate=gate)
        counts = await ensure_known_tenants(catalog, **kw)
        assert counts == {"ok": 2, "failed": 1, "skipped": 0}  # the broken tenant fails alone; the inactive one is not touched
        again = await ensure_known_tenants(catalog, **kw)
        assert again["ok"] == 2
        for n in names:
            conn = await asyncpg.connect(_admin_and_url(n))
            try:
                got = [r["version"] for r in await conn.fetch("SELECT version FROM agents.schema_migrations ORDER BY version")]
            finally:
                await conn.close()
            assert got == [m.version for m in load_migrations()]
    finally:
        await catalog.execute('DROP TABLE IF EXISTS catalog."Tenants"')
        await catalog.close()
        for n in names:
            await admin.execute(f"DROP DATABASE IF EXISTS {n} WITH (FORCE)")
        await admin.close()
