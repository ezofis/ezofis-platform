"""A tenant with no model selected runs on the system default; a broken selection or lookup never does."""
import pytest

from app.agent_builder.runner.model import ModelLookupUnavailable, ModelResolutionError, TenantDefaultResolver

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


async def test_unusable_selection_is_still_a_model_resolution_error(presets):
    with pytest.raises(ModelResolutionError) as ei:
        await TenantDefaultResolver(Catalog({**NONE, "default_slug": "no-key"})).resolve("t", "agent", "tenant_default")
    assert ei.value.kind == "model_resolution"


async def test_failed_lookup_is_a_temporary_failure_not_a_missing_model(presets):
    # A database refusal (for example Postgres 53300) must not read "missing selection or API key": nothing a person can fix.
    with pytest.raises(ModelLookupUnavailable) as ei:
        await TenantDefaultResolver(Catalog(error=True)).resolve("t", "agent", "tenant_default")
    assert ei.value.kind == "service_unavailable"
    assert "database down" not in str(ei.value)  # only the error type is shown


async def test_lookup_that_failed_once_then_works_is_temporary_too(presets, monkeypatch):
    # First read fails inside apply_tenant_agent_llm (answered empty), the second read finds the selection.
    calls = {"n": 0}

    class Flaky(Catalog):
        async def resolve_tenant_agent_llm_slugs(self, tenant_id, agent_slug):
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("53300")
            return {**NONE, "default_slug": "sys-model"}

    with pytest.raises(ModelLookupUnavailable):
        await TenantDefaultResolver(Flaky()).resolve("t", "agent", "tenant_default")


async def test_system_default_without_a_key_is_an_error(presets, monkeypatch):
    monkeypatch.setattr("app.llm.model_presets.DEFAULT_PRESET_ID", "also-no-key")
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver(Catalog()).resolve("t", "agent", "tenant_default")
