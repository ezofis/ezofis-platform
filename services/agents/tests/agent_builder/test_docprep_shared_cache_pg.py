"""agents.prepared_document on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): the migration applies, a document
read for a run is saved and found again after the memory cache is gone, duplicates keep one row, tenants stay apart, old rows are
pruned."""
import asyncio

import pytest

pytest.importorskip("pymupdf")

from app.agent_builder import files as F  # noqa: E402
from app.agent_builder import reaper  # noqa: E402
from app.agent_builder.docprep import PrepCache, prepare_files  # noqa: E402
from app.agent_builder.docprep import shared_cache as SC  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402

pytestmark = needs_db

A, B = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"


async def prep(pool, data, *, tenant=A, cache=None):
    shared = SC.SharedDocumentCache(SC.PreparedDocumentStore(pool, tenant), asyncio.get_running_loop(), 10)
    t1, t2 = F.current_run_files.set(F.RunFiles(tenant, lambda t, p, m: b"", 10_000_000)), SC.current_shared_cache.set(shared)
    try:
        return await asyncio.to_thread(prepare_files, S.files_input(("spec.pdf", data)), cache=cache or PrepCache())
    finally:
        SC.current_shared_cache.reset(t2)
        F.current_run_files.reset(t1)


async def test_round_trip_one_row_per_key_tenants_apart_and_prune(pool):
    spec = S.text_pdf()
    first = await prep(pool, spec)
    assert await pool.fetchval("SELECT count(*) FROM agents.prepared_document") == 1
    row = await pool.fetchrow("SELECT tenant_id, reader, ocr_tag, prep_version, pages, file_bytes FROM agents.prepared_document")
    assert dict(row) == {"tenant_id": A, "reader": "pdf", "ocr_tag": "", "prep_version": SC.PREP_VERSION, "pages": 2, "file_bytes": len(spec)}

    restarted = PrepCache()
    again = await prep(pool, spec, cache=restarted)
    assert restarted.parses == 0 and again["documents"]["file"]["pages"] == first["documents"]["file"]["pages"]

    # two runs saving at the same time keep one row; another tenant gets its own
    await asyncio.gather(prep(pool, spec, cache=PrepCache()), prep(pool, spec, cache=PrepCache()))
    await prep(pool, spec, tenant=B)
    assert await pool.fetchval("SELECT count(*) FROM agents.prepared_document WHERE tenant_id = $1", A) == 1
    assert await pool.fetchval("SELECT count(*) FROM agents.prepared_document WHERE tenant_id = $1", B) == 1

    # a row unused for longer than the limit is deleted, a recent one stays
    await pool.execute("UPDATE agents.prepared_document SET last_used_at = now() - interval '40 days' WHERE tenant_id = $1", B)
    assert await reaper.prune_pool(pool, A, 30) == 1
    assert await pool.fetchval("SELECT count(*) FROM agents.prepared_document") == 1
