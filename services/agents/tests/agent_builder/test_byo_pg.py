"""BYO models on a REAL PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): migration 0002, ciphertext at rest,
constraints, tenant isolation, row binding, rotation, the resolver provider end to end."""
import pytest

from app.agent_builder.byo import service
from app.agent_builder.byo.crypto import SecretDecryptError, SecretKeyUnavailable
from app.agent_builder.byo.repo import ByoConflict, ByoModelRepository, ByoNotFound
from app.agent_builder.runner import ModelResolutionError, TenantDefaultResolver
from app.agent_builder.store import ensure_schema
from tests.agent_builder.byo_support import PLAIN_KEY, make_box
from tests.agent_builder.conftest import needs_db

pytestmark = needs_db
F = dict(label="Mine", provider="azure-openai", endpoint="https://acme.openai.azure.com", deployment="gpt5-prod", api_version="v1", api_style="responses", reasoning_effort="low")


@pytest.fixture
def box():
    return make_box("v1")


@pytest.fixture
def repo(pool, box):
    return ByoModelRepository(pool, "tenant-a", box)


async def test_migration_is_idempotent_and_recorded(pool):
    await ensure_schema(pool, force=True)
    await pool.execute(open("db/tenant/agents/0002_tenant_model.sql").read())  # manual re-run is harmless
    assert await pool.fetchval("SELECT count(*) FROM agents.schema_migrations WHERE version = '0002_tenant_model'") == 1


async def test_key_is_ciphertext_at_rest_and_never_in_public_reads(pool, repo):
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    raw = await pool.fetchrow("SELECT * FROM agents.tenant_model WHERE id = $1::uuid", m["id"])
    assert PLAIN_KEY.encode() not in bytes(raw["api_key_enc"]) and raw["api_key_kid"] == "v1" and raw["api_key_last4"] == PLAIN_KEY[-4:]
    dump = " ".join(str(v) for v in raw.values())
    assert PLAIN_KEY not in dump and PLAIN_KEY[:-4] not in dump
    for view in (m, await repo.get(m["id"]), (await repo.list())[0]):
        assert PLAIN_KEY not in str(view) and "api_key_enc" not in view and view["has_key"] is True and view["key_hint"].endswith(PLAIN_KEY[-4:])
    secret = await repo.get_for_resolution(m["id"])
    assert secret.api_key == PLAIN_KEY and PLAIN_KEY not in repr(secret)


async def test_partial_update_keeps_key_and_replace_key(repo):
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    u = await repo.update(m["id"], actor="u2", reasoning_effort="high")
    assert u["reasoning_effort"] == "high" and u["has_key"] and u["updated_by"] == "u2"
    assert (await repo.get_for_resolution(m["id"])).api_key == PLAIN_KEY
    await repo.update(m["id"], actor="u", api_key="sk-replaced-key-000000")
    assert (await repo.get_for_resolution(m["id"])).api_key == "sk-replaced-key-000000"
    c = await repo.update(m["id"], actor="u", clear_key=True)
    assert c["has_key"] is False and (await repo.get_for_resolution(m["id"])).api_key == ""


async def test_reasoning_flag_roundtrip_and_migration_adds_column_to_old_table(pool, repo):
    m = await repo.create(actor="u", api_key=PLAIN_KEY, is_reasoning_model=True, **F)
    assert m["is_reasoning_model"] is True and (await repo.get_for_resolution(m["id"])).is_reasoning_model is True
    assert (await repo.update(m["id"], actor="u", is_reasoning_model=None))["is_reasoning_model"] is None
    await pool.execute("ALTER TABLE agents.tenant_model DROP COLUMN is_reasoning_model")
    await pool.execute(open("db/tenant/agents/0003_tenant_model_reasoning_flag.sql").read())
    await pool.execute(open("db/tenant/agents/0003_tenant_model_reasoning_flag.sql").read())  # idempotent
    assert (await repo.get(m["id"]))["is_reasoning_model"] is None


async def test_one_default_per_tenant_enforced_by_the_database(pool, repo):
    a = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    b = await repo.create(actor="u", api_key=PLAIN_KEY, **{**F, "label": "B"})
    await repo.set_default(a["id"], actor="u")
    await repo.set_default(b["id"], actor="u")
    assert [m["label"] for m in await repo.list() if m["is_default"]] == ["B"]
    import asyncpg

    with pytest.raises(asyncpg.UniqueViolationError):  # bypassing the repo cannot create a second default
        await pool.execute("UPDATE agents.tenant_model SET is_default = TRUE WHERE id = $1::uuid", a["id"])
    with pytest.raises(ByoConflict):
        await repo.create(actor="u", api_key=PLAIN_KEY, **F)  # duplicate label
    nokey = await repo.create(actor="u", api_key=None, **{**F, "label": "nokey"})
    with pytest.raises(ByoConflict):
        await repo.set_default(nokey["id"], actor="u")


async def test_tenant_isolation(pool, box, repo):
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    other = ByoModelRepository(pool, "tenant-b", box)
    assert await other.list() == []
    for call in (other.get(m["id"]), other.get_for_resolution(m["id"]), other.delete(m["id"]), other.set_default(m["id"], actor="x")):
        with pytest.raises(ByoNotFound):
            await call
    with pytest.raises(ByoNotFound):
        await other.update(m["id"], actor="x", label="hijack")
    assert (await repo.get(m["id"]))["label"] == "Mine"


async def test_ciphertext_copied_to_another_row_or_tenant_does_not_decrypt(pool, box, repo):
    a = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    b = await repo.create(actor="u", api_key="sk-other-key-1234567", **{**F, "label": "B"})
    await pool.execute("UPDATE agents.tenant_model SET api_key_enc = (SELECT api_key_enc FROM agents.tenant_model WHERE id = $1::uuid) WHERE id = $2::uuid", a["id"], b["id"])
    with pytest.raises(SecretDecryptError):
        await repo.get_for_resolution(b["id"])
    # and a copy of the whole row into another tenant
    await pool.execute("INSERT INTO agents.tenant_model (tenant_id, label, provider, endpoint, deployment, api_key_enc, api_key_kid, api_key_last4) "
                       "SELECT 'tenant-b', 'copy', provider, endpoint, deployment, api_key_enc, api_key_kid, api_key_last4 FROM agents.tenant_model WHERE id = $1::uuid", a["id"])
    other = ByoModelRepository(pool, "tenant-b", box)
    (row,) = await other.list()
    with pytest.raises(SecretDecryptError):
        await other.get_for_resolution(row["id"])


async def test_wrong_or_missing_master_key_on_read(pool, repo):
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    with pytest.raises(SecretDecryptError):
        await ByoModelRepository(pool, "tenant-a", make_box("v1")).get_for_resolution(m["id"])
    from app.agent_builder.byo.crypto import SecretBox

    with pytest.raises(SecretKeyUnavailable):
        await ByoModelRepository(pool, "tenant-a", SecretBox()).get_for_resolution(m["id"])
    with pytest.raises(SecretKeyUnavailable):
        await ByoModelRepository(pool, "tenant-a", SecretBox()).create(actor="u", api_key=PLAIN_KEY, **{**F, "label": "x"})
    assert await pool.fetchval("SELECT count(*) FROM agents.tenant_model WHERE label = 'x'") == 0  # nothing written


async def test_rotation_reencrypts_under_the_active_key(pool):
    import os

    from app.agent_builder.byo.crypto import SecretBox

    k1, k2 = os.urandom(32), os.urandom(32)
    old = ByoModelRepository(pool, "tenant-a", SecretBox({"v1": k1}, "v1"))
    m = await old.create(actor="u", api_key=PLAIN_KEY, **F)
    new_box = SecretBox({"v1": k1, "v2": k2}, "v2")
    new = ByoModelRepository(pool, "tenant-a", new_box)
    assert (await new.get_for_resolution(m["id"])).api_key == PLAIN_KEY  # old row readable during the transition
    assert await new.reencrypt_all() == {"reencrypted": 1, "already_current": 0}
    assert await new.reencrypt_all() == {"reencrypted": 0, "already_current": 1}  # idempotent
    assert await pool.fetchval("SELECT api_key_kid FROM agents.tenant_model WHERE id = $1::uuid", m["id"]) == "v2"
    only_v2 = ByoModelRepository(pool, "tenant-a", SecretBox({"v2": k2}, "v2"))  # v1 can now be retired
    assert (await only_v2.get_for_resolution(m["id"])).api_key == PLAIN_KEY


async def test_resolver_provider_end_to_end(pool, box, repo, monkeypatch):
    async def pool_for(tenant_id):
        return pool

    prov = service.make_byo_provider(pool_for, box)
    assert await prov("tenant-a") is None  # no default yet
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **F)
    assert await prov("tenant-a") is None
    await repo.set_default(m["id"], actor="u")
    res = await TenantDefaultResolver(preset_id=None, byo_provider=prov).resolve("tenant-a", "agent", "tenant_default")
    assert res.primary.api_key == PLAIN_KEY and res.primary.model == "azure/gpt5-prod" and res.label == "tenant_byo:gpt5-prod"
    assert await prov("tenant-b") is None
    wrong = service.make_byo_provider(pool_for, make_box("v1"))
    with pytest.raises(ModelResolutionError):
        await wrong("tenant-a")
