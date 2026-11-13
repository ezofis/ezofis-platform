"""Model resolution order: run option (preset_id) > tenant BYO default > catalog default; fail closed on key problems. No database."""
import pytest

from app.agent_builder.byo import service
from app.agent_builder.byo.crypto import SecretBox
from app.agent_builder.runner import ModelResolutionError, TenantDefaultResolver
from tests.agent_builder.byo_support import PLAIN_KEY, MemByoRepo, make_box

T = "tenant-a"
FIELDS = dict(label="Mine", provider="azure-openai", endpoint="https://acme.openai.azure.com", deployment="gpt5-prod", api_version="v1",
              api_style="responses", reasoning_effort="medium")


class FakeCatalog:
    """What apply_tenant_agent_llm needs is patched below; this object only marks 'a catalog exists'."""


@pytest.fixture
def catalog_default(monkeypatch):
    calls = []

    async def fake_apply(catalog, tenant_id, slug):
        calls.append(tenant_id)
        return {"overrides": {"model": "azure/gpt-4.1-mini", "api_base": "https://platform", "api_key": "platform-key-123456"},
                "default_slug": "gpt-4.1-mini", "fallback_chain": []}

    monkeypatch.setattr("app.catalog.tenant_llm.apply_tenant_agent_llm", fake_apply)
    return calls


def provider_for(box, rows):
    async def pool_for(tenant_id):
        return None

    p = service.make_byo_provider(pool_for, box)
    # swap the repository class for the in-memory one (same interface)
    import app.agent_builder.byo.service as svc

    svc.ByoModelRepository = lambda pool, tenant_id, b: MemByoRepo(tenant_id, b, rows)
    return p


@pytest.fixture(autouse=True)
def restore_repo():
    import app.agent_builder.byo.service as svc
    from app.agent_builder.byo.repo import ByoModelRepository

    yield
    svc.ByoModelRepository = ByoModelRepository


async def seed(box, rows, *, default=True, tenant=T, **over):
    repo = MemByoRepo(tenant, box, rows)
    m = await repo.create(actor="u", api_key=PLAIN_KEY, **{**FIELDS, **over})
    if default:
        await repo.set_default(m["id"], actor="u")
    return m


async def test_byo_default_beats_catalog_default(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows)
    r = TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows))
    for source in ("tenant_default", "tenant_byo"):
        res = await r.resolve(T, "agent", source)
        assert res.label == "tenant_byo:gpt5-prod" and res.primary.model == "azure/gpt5-prod"
        assert res.primary.api_key == PLAIN_KEY and res.primary.api_style == "responses" and res.primary.reasoning_effort == "medium"
        assert res.primary.api_base == "https://acme.openai.azure.com" and res.fallbacks == []  # no silent move to platform models
    assert catalog_default == []  # catalog not even consulted


async def test_no_byo_default_falls_back_to_catalog_default(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows, default=False)  # a BYO model exists but is not the default
    res = await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert res.label == "tenant_default:gpt-4.1-mini" and catalog_default == [T]


async def test_tenant_byo_source_requires_a_default(catalog_default):
    box, rows = make_box(), {}
    with pytest.raises(ModelResolutionError) as ei:
        await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_byo")
    assert "no default model" in str(ei.value) and catalog_default == []


async def test_run_option_preset_beats_byo_default(catalog_default, monkeypatch):
    box, rows = make_box(), {}
    await seed(box, rows)
    monkeypatch.setattr("app.llm.model_presets.resolve_preset_overrides",
                        lambda pid: {"model": "azure/gpt-4.1", "api_base": "https://x", "api_key": "preset-key-1234567"} if pid == "gpt-4.1" else None)
    res = await TenantDefaultResolver(FakeCatalog(), preset_id="gpt-4.1", byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert res.label == "preset:gpt-4.1"


async def test_other_tenants_default_is_not_used(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows, tenant="tenant-b")
    res = await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert res.label.startswith("tenant_default:")


async def test_disabled_default_is_ignored(catalog_default):
    box, rows = make_box(), {}
    m = await seed(box, rows)
    await MemByoRepo(T, box, rows).update(m["id"], actor="u", enabled=False)
    res = await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert res.label.startswith("tenant_default:")


async def test_missing_or_wrong_master_key_fails_closed_never_falls_back(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows)
    for broken in (SecretBox(), make_box("v1")):  # no key at all / a different key under the same id
        with pytest.raises(ModelResolutionError) as ei:
            await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(broken, rows)).resolve(T, "agent", "tenant_default")
        assert PLAIN_KEY not in str(ei.value)
    assert catalog_default == []  # did NOT silently use the platform model


async def test_provider_models_use_openai_prefix_for_compatible_endpoints(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows, provider="openai-compatible", endpoint="https://llm.acme.example.com/v1", deployment="qwen3", api_style="chat", reasoning_effort=None, api_version="")
    res = await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert res.primary.model == "openai/qwen3" and res.primary.api_base == "https://llm.acme.example.com/v1"


async def test_resolved_repr_and_label_hide_the_key(catalog_default):
    box, rows = make_box(), {}
    await seed(box, rows)
    res = await TenantDefaultResolver(FakeCatalog(), byo_provider=provider_for(box, rows)).resolve(T, "agent", "tenant_default")
    assert PLAIN_KEY not in repr(res) and PLAIN_KEY not in res.label
