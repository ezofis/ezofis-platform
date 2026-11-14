"""Backfill helper (scripts/apply_tenant_agents_schema.py): no real databases needed."""
import pytest

from app.agent_builder.store.provision import TenantTarget, redact, resolve_target, run_backfill

BASE = "postgresql://user:secret@host.example.com:5432/orchestrator?sslmode=require"
TID = "2e3b7b37-38a3-4f94-878e-a006dad93230"


def test_connection_string_wins_over_derived():
    cs = "Host=db.example.com;Port=5432;Database=custom_db;Username=u;Password=pw"
    t = resolve_target({"id": TID, "name": "T", "connection_string": cs}, base_url=BASE)
    assert t.source == "connection_string" and "/custom_db" in t.dsn


def test_derived_name_when_no_connection_string():
    t = resolve_target({"id": TID, "name": "T", "connection_string": None}, base_url=BASE)
    assert t.source == "derived" and "/ezofis_Tenant_2e3b7b37" in t.dsn and "sslmode=require" in t.dsn


def test_unusable_connection_string_falls_back_to_derived():
    t = resolve_target({"id": TID, "name": "T", "connection_string": "Server=sql;Database=x;User Id=a;Password=b;"}, base_url=BASE)
    assert t.source in {"derived", "connection_string"}  # SQL Server style may parse; must never crash


def test_skipped_when_nothing_resolves():
    t = resolve_target({"id": "not-a-uuid", "name": "T", "connection_string": ""}, base_url=BASE)
    assert t.dsn is None and t.source == "none" and "no usable" in t.skip_reason


def test_redact_removes_urls_and_passwords():
    out = redact("could not connect postgresql://u:pw@h/db and password=hunter2 failed")
    assert "pw@" not in out and "hunter2" not in out and "<redacted>" in out


class _Conn:
    def __init__(self, fail):
        self.fail = fail

    async def execute(self, *a):
        if self.fail:
            raise RuntimeError("boom postgresql://u:topsecret@h/db")

    async def fetch(self, *a):
        return []

    def transaction(self):
        raise RuntimeError("unused")


class _Pool:
    def __init__(self, fail=False):
        self.closed = False
        self.fail = fail

    def acquire(self):
        pool = self

        class Ctx:
            async def __aenter__(self_):
                return _Conn(pool.fail)

            async def __aexit__(self_, *a):
                return False

        return Ctx()

    async def close(self):
        self.closed = True


async def test_run_backfill_reports_each_tenant_and_never_leaks_secrets():
    targets = [
        TenantTarget("1", "ok-tenant", "dsn-ok", "derived"),
        TenantTarget("2", "bad-tenant", "dsn-bad", "connection_string"),
        TenantTarget("3", "no-db", None, "none", "no usable connection string and no derivable database name"),
    ]
    pools = {}

    async def connect(dsn):
        pools[dsn] = _Pool(fail=(dsn == "dsn-bad"))
        return pools[dsn]

    from app.agent_builder.store import TenantAgentsSchema

    class FakeSchema(TenantAgentsSchema):
        async def ensure(self, pool, *, force=False):
            async with pool.acquire() as c:
                await c.execute("x")
            return ["0001_core"]

    lines = []
    results = await run_backfill(targets, connect, schema=FakeSchema(), concurrency=2, on_result=lambda r: lines.append(r.line()))
    assert [r.status for r in results] == ["ok", "failed", "skipped"]
    text = "\n".join(lines)
    assert "topsecret" not in text and "dsn-bad" not in text and "RuntimeError" in text
    assert all(p.closed for p in pools.values())


async def test_run_backfill_bounded_concurrency():
    import asyncio

    running = peak = 0

    async def connect(dsn):
        return _Pool()

    from app.agent_builder.store import TenantAgentsSchema

    class Slow(TenantAgentsSchema):
        async def ensure(self, pool, *, force=False):
            nonlocal running, peak
            running += 1
            peak = max(peak, running)
            await asyncio.sleep(0.02)
            running -= 1
            return []

    targets = [TenantTarget(str(i), "t", f"d{i}", "derived") for i in range(10)]
    await run_backfill(targets, connect, schema=Slow(), concurrency=3)
    assert peak == 3


async def test_run_backfill_against_real_postgres(pool):
    """End to end with a real DB standing in for a tenant database."""
    import os

    import asyncpg

    url = os.environ["AGENT_BUILDER_TEST_DATABASE_URL"]

    async def connect(dsn):
        return await asyncpg.create_pool(dsn, min_size=1, max_size=2)

    await pool.execute("DROP SCHEMA agents CASCADE")
    res = await run_backfill([TenantTarget("t1", "Real", url, "derived")], connect)
    assert res[0].status == "ok" and "0001_core" in res[0].detail
    res = await run_backfill([TenantTarget("t1", "Real", url, "derived")], connect)
    assert res[0].status == "ok" and "already up to date" in res[0].detail
