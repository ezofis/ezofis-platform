"""agent_packs_db_only: the start-up sync only adds missing rows for the listed agents (the OCR agent by default)."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.agent_packs import store as pack_store


class _FakeStore:
    calls: list[tuple[str, str, bool]] = []

    def __init__(self, _catalog):
        pass

    async def upsert_platform_skill(self, *, agent_slug, only_if_missing=False, **_):
        _FakeStore.calls.append(("skill", agent_slug, only_if_missing))

    async def upsert_platform_rule(self, *, agent_slug, only_if_missing=False, **_):
        _FakeStore.calls.append(("rule", agent_slug, only_if_missing))

    async def deactivate_platform_rows_except(self, *, agent_slug, **_):
        _FakeStore.calls.append(("deactivate", agent_slug, False))


@pytest.fixture(autouse=True)
def fake_store(monkeypatch):
    _FakeStore.calls = []
    monkeypatch.setattr(pack_store, "AgentPackStore", _FakeStore)


def _calls(agent: str, kind: str) -> list[bool]:
    return [missing for call, slug, missing in _FakeStore.calls if slug == agent and call == kind]


def test_db_only_agents_parses_the_setting():
    assert pack_store.db_only_agents(SimpleNamespace(agent_packs_db_only=" OCR, summary ,")) == {"ocr", "summary"}
    assert pack_store.db_only_agents(SimpleNamespace(agent_packs_db_only="")) == frozenset()
    assert pack_store.db_only_agents(SimpleNamespace()) == frozenset()


def test_ocr_is_db_only_by_default():
    from app.config import Settings

    assert "ocr" in pack_store.db_only_agents(Settings())


async def test_db_only_agent_only_adds_missing_rows_and_is_never_switched_off():
    await pack_store.seed_platform_packs_from_disk(object(), settings=SimpleNamespace(agent_packs_db_only="ocr"))

    # OCR rows are written only when the Catalog does not have them (ON CONFLICT DO NOTHING).
    assert _calls("ocr", "skill") == [True]
    assert _calls("ocr", "rule") and all(_calls("ocr", "rule"))
    assert _calls("ocr", "deactivate") == []
    # Other agents are synced as before: overwrite from disk, rows without a file switched off.
    assert _calls("summary", "skill") == [False]
    assert _calls("summary", "deactivate") == [False]


async def test_without_the_setting_every_pack_is_synced_from_disk():
    await pack_store.seed_platform_packs_from_disk(object(), settings=SimpleNamespace(agent_packs_db_only=""))

    assert _calls("ocr", "skill") == [False]
    assert _calls("ocr", "rule") and not any(_calls("ocr", "rule"))
    assert _calls("ocr", "deactivate") == [False]
