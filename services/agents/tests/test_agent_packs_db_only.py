"""agent_packs_db_only: the start-up sync leaves the listed agents' packs in the Catalog alone."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.agent_packs import store as pack_store


class _FakeStore:
    calls: list[tuple[str, str]] = []

    def __init__(self, _catalog):
        pass

    async def upsert_platform_skill(self, *, agent_slug, **_):
        _FakeStore.calls.append(("skill", agent_slug))

    async def upsert_platform_rule(self, *, agent_slug, **_):
        _FakeStore.calls.append(("rule", agent_slug))

    async def deactivate_platform_rows_except(self, *, agent_slug, **_):
        _FakeStore.calls.append(("deactivate", agent_slug))


@pytest.fixture(autouse=True)
def fake_store(monkeypatch):
    _FakeStore.calls = []
    monkeypatch.setattr(pack_store, "AgentPackStore", _FakeStore)


def _agents(kind: str) -> set[str]:
    return {agent for call, agent in _FakeStore.calls if call == kind}


def test_db_only_agents_parses_the_setting():
    assert pack_store.db_only_agents(SimpleNamespace(agent_packs_db_only=" OCR, summary ,")) == {"ocr", "summary"}
    assert pack_store.db_only_agents(SimpleNamespace(agent_packs_db_only="")) == frozenset()
    assert pack_store.db_only_agents(SimpleNamespace()) == frozenset()


async def test_db_only_agent_is_not_synced_or_switched_off():
    counts = await pack_store.seed_platform_packs_from_disk(object(), settings=SimpleNamespace(agent_packs_db_only="ocr"))

    assert counts["ocr"] == 0
    assert "ocr" not in _agents("skill") | _agents("rule") | _agents("deactivate")
    # Other agents are synced as before.
    assert "summary" in _agents("skill")


async def test_without_the_setting_every_pack_is_synced():
    await pack_store.seed_platform_packs_from_disk(object(), settings=SimpleNamespace(agent_packs_db_only=""))

    assert "ocr" in _agents("skill")
    assert "ocr" in _agents("rule")
