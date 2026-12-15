"""Prepared documents kept in the tenant database (docprep/shared_cache.py, AGENT_BUILDER_PREPARED_CACHE).

Fake database (FakeDocPool) and synthetic files: the key (tenant, content, reader, OCR setting, version), one read when two runs
need the same new file at once, and every database problem falling back to reading the file. The real-Postgres round trip is in
test_docprep_shared_cache_pg.py."""
import asyncio
import logging
import threading
import time
from types import SimpleNamespace

import pytest

pytest.importorskip("pymupdf")

from app.agent_builder import files as F  # noqa: E402
from app.agent_builder import reaper  # noqa: E402
from app.agent_builder.docprep import PrepCache, prepare_files  # noqa: E402
from app.agent_builder.docprep import shared_cache as SC  # noqa: E402
from app.agent_builder.docprep import textlayer as tl  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402
from tests.agent_builder.test_docprep_ocr import FakeOcr  # noqa: E402

A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"


class FakeDocPool:
    """Enough of an asyncpg pool for agents.prepared_document: rows keyed like the table's primary key."""

    def __init__(self, *, fail: str = "", delay: float = 0.0, has_table: bool = True):
        self.rows: dict[tuple, dict] = {}
        self.calls: list[str] = []
        self.fail, self.delay, self.has_table = fail, delay, has_table

    async def _enter(self, op):
        self.calls.append(op)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail == op or self.fail == "all":
            raise ConnectionError("database is down")

    async def fetchrow(self, sql, tenant, content_hash, reader, ocr_tag, version):
        await self._enter("get")
        row = self.rows.get((tenant, content_hash, reader, ocr_tag, version))
        return None if row is None else {"document": row["document"], "stale": row.get("stale", False)}

    async def execute(self, sql, *args):
        if sql.startswith("INSERT"):
            await self._enter("put")
            tenant, content_hash, reader, ocr_tag, version, blob, file_bytes, pages = args
            self.rows.setdefault((tenant, content_hash, reader, ocr_tag, version), {"document": blob, "pages": pages})  # DO NOTHING
            return "INSERT 0 1"
        if sql.startswith("UPDATE"):
            await self._enter("touch")
            self.rows[tuple(args)]["stale"] = False
            return "UPDATE 1"
        if sql.startswith("DELETE"):
            await self._enter("prune")
            old = [k for k, r in self.rows.items() if r.get("old")]
            for k in old:
                del self.rows[k]
            return f"DELETE {len(old)}"
        raise AssertionError(sql)

    async def fetchval(self, sql):
        return self.has_table


def bound(pool, tenant=A, timeout_s=2.0):
    return SC.SharedDocumentCache(SC.PreparedDocumentStore(pool, tenant), asyncio.get_running_loop(), timeout_s)


async def prep(files, *, shared, cache=None, ocr=None, tenant=A):
    """Like a run start: run files and the shared cache bound, preparation in a worker thread while the loop serves the pool."""
    rf = F.RunFiles(tenant, lambda t, p, m: b"", 10_000_000)
    t1, t2 = F.current_run_files.set(rf), SC.current_shared_cache.set(shared)
    try:
        return await asyncio.to_thread(prepare_files, S.files_input(*files), cache=cache if cache is not None else PrepCache(), ocr=ocr)
    finally:
        SC.current_shared_cache.reset(t2)
        F.current_run_files.reset(t1)


class Lines(logging.Handler):
    def __init__(self):
        super().__init__(logging.INFO)
        self.records = []

    def emit(self, record):
        self.records.append(record)

    def caches(self):
        return [r.cache for r in self.records if r.getMessage() == "agent_document_prepared"]

    def failures(self):
        return [r.op for r in self.records if r.getMessage() == "agent_prepared_cache_failed"]


@pytest.fixture
def logs():
    h, log = Lines(), logging.getLogger("orchestrator.agent_builder")
    old = log.level
    log.addHandler(h)
    log.setLevel(logging.INFO)
    yield h
    log.removeHandler(h)
    log.setLevel(old)


# ------------------------------------------------------------------ found again after a restart
async def test_a_document_read_once_is_found_in_the_database_after_the_memory_cache_is_gone(logs):
    pool, spec = FakeDocPool(), S.text_pdf()
    first = await prep([("spec.pdf", spec)], shared=bound(pool))
    assert [k[2:] for k in pool.rows] == [("pdf", "", SC.PREP_VERSION)] and list(pool.rows)[0][0] == A
    restarted = PrepCache()  # a new process: nothing in memory
    again = await prep([("renamed.pdf", spec)], shared=bound(pool), cache=restarted)
    assert restarted.parses == 0 and logs.caches() == ["miss", "shared"]
    d1, d2 = first["documents"]["file"], again["documents"]["file"]
    assert d2["name"] == "renamed.pdf" and d2["pages"] == d1["pages"] and d2["status"] == "ok"


async def test_the_key_has_the_tenant_the_content_the_reader_the_ocr_setting_and_the_version(logs, monkeypatch):
    pool, spec = FakeDocPool(), S.text_pdf()
    await prep([("spec.pdf", spec)], shared=bound(pool, A))
    # another tenant (same database in this fake) never gets tenant A's row
    await prep([("spec.pdf", spec)], shared=bound(pool, B), cache=PrepCache(), tenant=B)
    assert sorted(k[0] for k in pool.rows) == [A, B]
    # OCR on is another key than OCR off
    await prep([("spec.pdf", spec)], shared=bound(pool, A), cache=PrepCache(), ocr=FakeOcr())
    assert len({k for k in pool.rows if k[0] == A}) == 2
    # a new reader version does not use the old rows
    monkeypatch.setattr(SC, "PREP_VERSION", SC.PREP_VERSION + 1)
    fresh = PrepCache()
    await prep([("spec.pdf", spec)], shared=bound(pool, A), cache=fresh)
    assert fresh.parses == 1 and logs.caches()[-1] == "miss"


async def test_the_memory_cache_is_kept_apart_per_tenant_too():
    spec, cache = S.text_pdf(), PrepCache()
    await prep([("spec.pdf", spec)], shared=None, cache=cache, tenant=A)
    await prep([("spec.pdf", spec)], shared=None, cache=cache, tenant=B)
    await prep([("again.pdf", spec)], shared=None, cache=cache, tenant=A)
    assert cache.parses == 2 and cache.hits == 1


async def test_an_ocr_outage_is_not_kept():
    pool = FakeDocPool()
    doc = (await prep([("scan.pdf", S.scanned_pdf(2))], shared=bound(pool), ocr=FakeOcr(fail=True)))["documents"]["file"]
    assert doc["status"] == "needs_ocr" and pool.rows == {} and "put" not in pool.calls


async def test_a_row_unused_for_a_day_is_touched_once_on_use():
    pool, spec = FakeDocPool(), S.text_pdf()
    await prep([("spec.pdf", spec)], shared=bound(pool))
    next(iter(pool.rows.values()))["stale"] = True
    await prep([("spec.pdf", spec)], shared=bound(pool), cache=PrepCache())
    await prep([("spec.pdf", spec)], shared=bound(pool), cache=PrepCache())
    assert pool.calls.count("touch") == 1


# ------------------------------------------------------------------ two runs at once
async def test_two_runs_needing_the_same_new_file_at_once_read_it_once(monkeypatch):
    pool, spec, cache = FakeDocPool(), S.text_pdf(), PrepCache()
    reads, real = [], tl.read_bytes

    def slow_read(*a, **k):
        reads.append(threading.get_ident())
        time.sleep(0.3)  # the second run arrives while the first is still reading
        return real(*a, **k)

    monkeypatch.setattr(tl, "read_bytes", slow_read)
    results = await asyncio.gather(*(prep([("spec.pdf", spec)], shared=bound(pool), cache=cache) for _ in range(3)))
    assert len(reads) == 1 and cache.parses == 1 and pool.calls.count("put") == 1 and len(pool.rows) == 1
    assert all(r["documents"]["file"]["status"] == "ok" for r in results)


async def test_two_processes_saving_the_same_document_keep_one_row():
    pool, spec = FakeDocPool(), S.text_pdf()
    await prep([("spec.pdf", spec)], shared=bound(pool), cache=PrepCache())
    store = SC.PreparedDocumentStore(pool, A)
    (key,) = pool.rows
    before = pool.rows[key]["document"]
    await store.put(key[1], key[2], key[3], {"content_hash": key[1], "status": "ok", "pages": []}, 1)  # the other process, later
    assert len(pool.rows) == 1 and pool.rows[key]["document"] == before


# ------------------------------------------------------------------ problems fall back to reading the file
@pytest.mark.parametrize("fail", ["get", "put", "all"])
async def test_a_database_error_reads_the_file_as_before(logs, fail):
    pool = FakeDocPool(fail=fail)
    cache = PrepCache()
    doc = (await prep([("spec.pdf", S.text_pdf())], shared=bound(pool), cache=cache))["documents"]["file"]
    assert doc["status"] == "ok" and cache.parses == 1
    assert set(logs.failures()) <= {"get", "put"} and logs.failures()


async def test_a_slow_database_is_given_up_on_and_the_file_is_read(logs):
    pool = FakeDocPool(delay=1.0)
    start = time.perf_counter()
    doc = (await prep([("spec.pdf", S.text_pdf())], shared=bound(pool, timeout_s=0.2)))["documents"]["file"]
    assert doc["status"] == "ok" and time.perf_counter() - start < 1.5
    assert "get" in logs.failures()


async def test_a_damaged_or_foreign_row_is_ignored_and_the_file_is_read(logs):
    pool, spec = FakeDocPool(), S.text_pdf()
    await prep([("spec.pdf", spec)], shared=bound(pool))
    (key,) = pool.rows
    pool.rows[key]["document"] = b"not zlib"
    cache = PrepCache()
    assert (await prep([("spec.pdf", spec)], shared=bound(pool), cache=cache))["documents"]["file"]["status"] == "ok"
    pool.rows[key]["document"] = SC.encode({"content_hash": "sha256:other", "status": "ok", "pages": []})
    cache2 = PrepCache()
    assert (await prep([("spec.pdf", spec)], shared=bound(pool), cache=cache2))["documents"]["file"]["status"] == "ok"
    assert cache.parses == 1 and cache2.parses == 1 and "check" in logs.failures()


async def test_with_the_setting_off_nothing_is_bound_and_the_database_is_not_used():
    pool = FakeDocPool()
    assert SC.shared_cache_for(pool, A, SimpleNamespace(agent_builder_prepared_cache=False)) is None
    assert SC.shared_cache_for(None, A, SimpleNamespace(agent_builder_prepared_cache=True)) is None
    on = SC.shared_cache_for(pool, A, SimpleNamespace(agent_builder_prepared_cache=True, agent_builder_prepared_cache_timeout_s=3))
    assert isinstance(on, SC.SharedDocumentCache)
    await prep([("spec.pdf", S.text_pdf())], shared=None)
    assert pool.calls == []


def test_a_document_too_big_to_keep_is_not_saved(monkeypatch):
    monkeypatch.setattr(SC, "MAX_STORED_BYTES", 10)
    pool = FakeDocPool()
    assert asyncio.run(SC.PreparedDocumentStore(pool, A).put("h", "pdf", "", {"pages": [{"text": "x" * 500}]}, 1)) is False
    assert pool.rows == {}


# ------------------------------------------------------------------ clean-up
async def test_the_reaper_deletes_unused_rows_and_never_creates_the_table():
    pool = FakeDocPool()
    pool.rows[(A, "h1", "pdf", "", 1)] = {"document": b"", "old": True}
    pool.rows[(A, "h2", "pdf", "", 1)] = {"document": b""}
    assert await reaper.prune_pool(pool, A, 30) == 1 and list(pool.rows) == [(A, "h2", "pdf", "", 1)]
    assert await reaper.prune_pool(FakeDocPool(has_table=False), A, 30) == 0
    assert await reaper.prune_pool(FakeDocPool(fail="prune"), A, 30) == 0  # logged, never raised


async def test_prune_known_goes_over_the_tenants_this_process_used():
    pools = {A: FakeDocPool(), B: FakeDocPool()}
    pools[A].rows[(A, "h", "pdf", "", 1)] = {"document": b"", "old": True}

    class Pools:
        async def acquire(self, tid):
            if tid not in pools:
                raise KeyError(tid)
            return pools[tid]

    gate = SimpleNamespace(ready_tenant_ids=lambda: [A, B, "gone"])
    assert await reaper.prune_known(Pools(), gate, 30) == 1
