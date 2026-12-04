"""A tenant with no model selected runs on the system default; a broken selection or lookup never does."""
import pytest

from app.agent_builder.runner.model import ModelResolutionError, TenantDefaultResolver

NONE = {"default_slug": None, "fallback_slug": None, "fallback2_slug": None}


class Catalog:
    def __init__(self, slugs=None, error=False):
        self.slugs, self.error = slugs or NONE, error

    async def resolve_tenant_agent_llm_slugs(self, tenant_id, agent_slug):
        if self.error:
            raise RuntimeError("database down")
        return self.slugs


@pytest.fixture
def presets(monkeypatch):
    monkeypatch.setattr("app.llm.model_presets.DEFAULT_PRESET_ID", "sys-model")

    def overrides(pid):
        return {"model": "azure/sys-model", "api_base": "https://x", "api_key": "k"} if pid == "sys-model" else None

    monkeypatch.setattr("app.llm.model_presets.resolve_preset_overrides", overrides)
    monkeypatch.setattr("app.catalog.tenant_llm.resolve_preset_overrides", overrides)


async def test_nothing_selected_runs_the_system_default(presets):
    res = await TenantDefaultResolver(Catalog()).resolve("t", "agent", "tenant_default")
    assert res.label == "system_default:sys-model" and res.primary.model == "azure/sys-model" and res.fallbacks == []


@pytest.mark.parametrize("catalog", [Catalog({**NONE, "default_slug": "no-key"}), Catalog(error=True)])
async def test_unusable_selection_or_failed_lookup_is_still_an_error(presets, catalog):
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver(catalog).resolve("t", "agent", "tenant_default")


async def test_system_default_without_a_key_is_an_error(presets, monkeypatch):
    monkeypatch.setattr("app.llm.model_presets.DEFAULT_PRESET_ID", "also-no-key")
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver(Catalog()).resolve("t", "agent", "tenant_default")
