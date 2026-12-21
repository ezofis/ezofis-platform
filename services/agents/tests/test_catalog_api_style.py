"""Catalog models carry api_style (chat | responses) and a default reasoning_effort, and both reach the LLM client.

Precedence for the effort: run/definition option > catalog row > (no catalog) hardcoded preset default.
"""
from __future__ import annotations

import pytest

from app.agent_builder.runner.model import ModelRequest, ResolvedModel, _config_from_overrides
from app.agent_builder.runner.openai_client import OpenAIChatClient, client_for
from app.catalog import store as store_mod
from app.catalog.store import CatalogStore, validate_api_style, validate_reasoning_effort
from app.llm import model_presets
from app.llm.model_presets import MODEL_PRESETS, resolve_preset_overrides, set_runtime_presets


# ---------------------------------------------------------------- migration file
def test_migration_is_idempotent_statements_and_registered():
    path = next(p for p in store_mod._MIGRATIONS if p.name == "0014_add_catalog_model_api_style.sql")
    stmts = store_mod._split_sql(path.read_text(encoding="utf-8"))
    joined = "\n".join(stmts)
    assert "ADD COLUMN IF NOT EXISTS api_style TEXT NOT NULL DEFAULT 'chat'" in joined
    assert "ADD COLUMN IF NOT EXISTS reasoning_effort TEXT" in joined
    # every ADD CONSTRAINT is preceded by a DROP ... IF EXISTS for the same name, so re-running is safe
    assert joined.count("ADD CONSTRAINT") == joined.count("DROP CONSTRAINT IF EXISTS") == 2
    assert all(s.rstrip().endswith(";") is False for s in stmts)  # splitter strips the semicolons; no DO $$ blocks
    assert "$$" not in joined


# ---------------------------------------------------------------- validators
def test_validators():
    assert validate_api_style(None) == "chat"
    assert validate_api_style(" Responses ") == "responses"
    with pytest.raises(ValueError):
        validate_api_style("completions")
    assert validate_reasoning_effort("") is None
    assert validate_reasoning_effort(None) is None
    assert validate_reasoning_effort("HIGH") == "high"
    with pytest.raises(ValueError):
        validate_reasoning_effort("extreme")


# ---------------------------------------------------------------- seed (fake DB)
@pytest.mark.asyncio
async def test_seed_writes_luna_as_responses_low_and_others_as_chat():
    from tests.fakes import FakeDBPool

    store = CatalogStore(FakeDBPool())
    await store.seed_defaults(MODEL_PRESETS, None)
    by_slug = {m["slug"]: m for m in await store.list_models()}
    assert by_slug["gpt-6-luna"]["api_style"] == "responses"
    assert by_slug["gpt-6-luna"]["reasoning_effort"] == "low"
    assert by_slug["gpt-6-sol"]["api_style"] == "responses"
    assert by_slug["gpt-6-sol"]["reasoning_effort"] == "medium"
    for slug, row in by_slug.items():
        if slug not in ("gpt-6-luna", "gpt-6-sol"):
            assert row["api_style"] == "chat" and row["reasoning_effort"] is None


@pytest.mark.asyncio
async def test_seed_fixes_untouched_legacy_row_but_keeps_admin_edits():
    from tests.fakes import FakeDBPool

    db = FakeDBPool()
    store = CatalogStore(db)
    await store.seed_defaults(MODEL_PRESETS, None)
    luna = next(r for r in db.catalog_models.values() if r["slug"] == "gpt-6-luna")
    # a row created before the columns existed: defaults, never edited
    luna["api_style"], luna["reasoning_effort"] = "chat", None
    await store.seed_defaults(MODEL_PRESETS, None)
    assert (luna["api_style"], luna["reasoning_effort"]) == ("responses", "low")
    # an admin edit (updated_at moves) is not overwritten by the next restart
    await store.update_model(str(luna["id"]), api_style="chat")
    luna["updated_at"] = luna["created_at"].__class__.fromtimestamp(luna["created_at"].timestamp() + 5, tz=luna["created_at"].tzinfo)
    await store.seed_defaults(MODEL_PRESETS, None)
    assert luna["api_style"] == "chat"


# ---------------------------------------------------------------- endpoints
def test_create_patch_and_clear_api_style_and_effort(client):
    created = client.post("/console/catalog/models", json={
        "slug": "luna-copy", "label": "luna-copy", "model": "azure/gpt-6-luna", "api_base": "https://example.openai.azure.com",
        "api_key": "k-123456", "api_style": "responses", "reasoning_effort": "medium"})
    assert created.status_code == 200
    body = created.json()
    assert (body["api_style"], body["reasoning_effort"]) == ("responses", "medium")
    # PATCH without the fields leaves them alone
    keep = client.patch(f"/console/catalog/models/{body['id']}", json={"label": "luna-copy 2"}).json()
    assert (keep["api_style"], keep["reasoning_effort"]) == ("responses", "medium")
    changed = client.patch(f"/console/catalog/models/{body['id']}", json={"reasoning_effort": "high"}).json()
    assert changed["reasoning_effort"] == "high"
    cleared = client.patch(f"/console/catalog/models/{body['id']}", json={"clear_reasoning_effort": True}).json()
    assert cleared["reasoning_effort"] is None
    back = client.patch(f"/console/catalog/models/{body['id']}", json={"api_style": "chat"}).json()
    assert back["api_style"] == "chat"


def test_defaults_for_existing_style_payload_and_validation(client):
    created = client.post("/console/catalog/models", json={"slug": "plain", "label": "plain", "model": "azure/gpt-4.1-mini", "api_key": "k-123456"})
    assert created.status_code == 200
    assert (created.json()["api_style"], created.json()["reasoning_effort"]) == ("chat", None)
    for bad in ({"api_style": "completions"}, {"reasoning_effort": "extreme"}):
        r = client.post("/console/catalog/models", json={"slug": "bad", "label": "bad", "model": "m", **bad})
        assert r.status_code == 422
    listed = {m["slug"]: m for m in client.get("/console/catalog/models").json()["models"]}
    assert listed["gpt-6-luna"]["api_style"] == "responses" and listed["gpt-6-luna"]["reasoning_effort"] == "low"
    assert "api_key" not in listed["gpt-6-luna"]


# ---------------------------------------------------------------- catalog -> overrides -> client
def _catalog_row(**over):
    row = {"id": "luna", "label": "luna", "model": "azure/gpt-6-luna", "api_base": "https://example.openai.azure.com",
           "api_key": "sk-test-123456", "api_version": "2025-04-01-preview", "api_style": "responses", "reasoning_effort": "high"}
    row.update(over)
    return row


@pytest.fixture
def runtime_presets():
    yield set_runtime_presets
    set_runtime_presets(None)


def test_catalog_row_reaches_overrides_and_model_config(runtime_presets):
    runtime_presets([_catalog_row()])
    ov = resolve_preset_overrides("luna")
    assert ov["api_style"] == "responses" and ov["reasoning_effort"] == "high"
    cfg = _config_from_overrides(ov, "luna")
    assert (cfg.api_style, cfg.reasoning_effort) == ("responses", "high")


def test_chat_row_keeps_chat_style(runtime_presets):
    runtime_presets([_catalog_row(id="old", model="azure/gpt-4.1-mini", api_style="chat", reasoning_effort=None)])
    cfg = _config_from_overrides(resolve_preset_overrides("old"), "old")
    assert cfg.api_style == "chat" and cfg.reasoning_effort is None
    path, kw, _ = OpenAIChatClient(ResolvedModel("t", cfg))._build(cfg, ModelRequest(messages=[{"role": "user", "content": "hi"}]))
    assert path == "chat" and "reasoning_effort" not in kw


def _built(cfg, request_effort=None):
    client = client_for(ResolvedModel("t", cfg))
    return client._build(cfg, ModelRequest(messages=[{"role": "user", "content": "hi"}], reasoning_effort=request_effort))


def test_factory_picks_responses_and_effort_precedence(runtime_presets):
    runtime_presets([_catalog_row()])
    cfg = _config_from_overrides(resolve_preset_overrides("luna"), "luna")
    path, kw, _ = _built(cfg)
    assert path == "responses"
    assert kw["reasoning"]["effort"] == "high"  # catalog value
    _, kw, _ = _built(cfg, request_effort="none")
    assert kw["reasoning"]["effort"] == "none"  # run/definition option wins over the catalog


def test_catalog_overrides_hardcoded_preset_default(runtime_presets, monkeypatch):
    monkeypatch.setenv("AZURE_SOUTH_INDIA_API_KEY", "sk-env-123456")
    from app.config import get_settings

    get_settings.cache_clear()
    try:
        # no catalog: the preset default (low)
        set_runtime_presets(None)
        cfg = _config_from_overrides(resolve_preset_overrides("gpt-6-luna"), "gpt-6-luna")
        assert (cfg.api_style, cfg.reasoning_effort) == ("responses", "low")
        # catalog row for the same slug: the catalog value (medium) replaces the preset default
        runtime_presets([_catalog_row(id="gpt-6-luna", reasoning_effort="medium", api_key="")])
        cfg = _config_from_overrides(resolve_preset_overrides("gpt-6-luna"), "gpt-6-luna")
        assert cfg.reasoning_effort == "medium"
    finally:
        get_settings.cache_clear()


# ------------------------------------------------- shared LLMAdapter with catalog overrides
# OCR, Classification and Ramco OCR pass preset overrides straight into LLMAdapter.chat_completion(**overrides).
# Catalog rows always carry api_style, so the adapter must accept it (and ignore it) instead of raising TypeError.
@pytest.fixture
def fake_litellm(monkeypatch):
    from types import SimpleNamespace

    from app.llm import adapter as adapter_module
    from app.llm import burgr_route

    calls = []

    async def fake_acompletion(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content="ok"), finish_reason="stop")],
            usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1, total_tokens=2),
        )

    monkeypatch.setattr(adapter_module.litellm, "acompletion", fake_acompletion)
    token = burgr_route.suppress_routing.set(True)
    yield calls
    burgr_route.suppress_routing.reset(token)


@pytest.mark.parametrize("style", ["chat", "responses"])
async def test_shared_adapter_accepts_catalog_overrides_with_api_style(runtime_presets, fake_litellm, style):
    from app.config import get_settings
    from app.llm.adapter import LLMAdapter

    runtime_presets([_catalog_row(id="nano", model="azure/gpt-5.4-nano", api_style=style, reasoning_effort=None)])
    overrides = model_presets.preset_call_overrides("nano")
    assert overrides["api_style"] == style  # the Agent Builder still gets it

    out = await LLMAdapter(get_settings()).chat_completion([{"role": "user", "content": "hi"}], **overrides)

    assert out["content"] == "ok"
    assert fake_litellm and fake_litellm[-1]["model"] == "azure/gpt-5.4-nano"
    assert "api_style" not in fake_litellm[-1]  # never sent to the provider
