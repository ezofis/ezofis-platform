"""Three-way merge of a newer shipped agent into a tenant's edited one."""
from __future__ import annotations

from app.agent_builder import starter_updates
from app.agent_builder.starter_updates import merge, shipped_definition

BASE = {"instructions": "a", "model": {"params": {"token_budget": 120}}, "skills": [{"name": "s", "body": "1"}]}


def test_only_shipped_changes_are_taken_and_tenant_edits_kept():
    yours = {**BASE, "instructions": "mine", "skills": BASE["skills"] + [{"name": "own", "body": "o"}]}
    shipped = {**BASE, "model": {"params": {"token_budget": 300}}, "skills": [{"name": "s", "body": "2"}]}
    merged, changes, conflicts = merge(BASE, yours, shipped)
    assert merged == {"instructions": "mine", "model": {"params": {"token_budget": 300}}, "skills": [{"name": "s", "body": "2"}, {"name": "own", "body": "o"}]}
    assert changes == ["model.params.token_budget", "skills[s].body"] and conflicts == []


def test_a_change_on_both_sides_keeps_the_tenants_unless_picked():
    yours = {**BASE, "instructions": "mine"}
    shipped = {**BASE, "instructions": "theirs"}
    merged, changes, conflicts = merge(BASE, yours, shipped)
    assert merged["instructions"] == "mine" and changes == [] and conflicts == [{"path": "instructions", "yours": "mine", "shipped": "theirs"}]
    assert merge(BASE, yours, shipped, frozenset({"instructions"}))[0]["instructions"] == "theirs"


def test_nothing_new_and_non_starters():
    assert merge(BASE, {**BASE, "instructions": "mine"}, BASE) == ({**BASE, "instructions": "mine"}, [], [])
    assert shipped_definition("toy") is None and shipped_definition("ftl-qualify")["agent"] == "ftl-qualify"


class _Versions:
    def __init__(self, *versions):
        self.versions = [{"id": str(n), "number": n, "state": state, "note": note, "definition": {"at": n}} for n, state, note in versions]

    async def list_versions(self, agent_id):
        return self.versions

    async def get_version(self, version_id):
        return next(v for v in self.versions if v["id"] == version_id)


def test_a_bundle_installed_agent_is_a_shipped_agent():
    assert shipped_definition("ftl-quote")["agent"] == "ftl-quote"


async def test_the_base_is_the_last_thing_ezofis_gave_the_tenant(monkeypatch):
    taken: list = []

    async def fake_taken(repo, agent_id):
        return taken

    monkeypatch.setattr(starter_updates, "_taken", fake_taken)
    repo = _Versions((4, "retired", "FTL Quote agent install"), (8, "published", "FTL Quote agent install"))
    assert await starter_updates._base(repo, "a", "ftl-quote") == {"at": 8}
    assert await starter_updates._base(repo, "a", "ftl-qualify") is None  # a bundle note counts only for its own agent
    taken.append({"version": 9, "definition": {"at": "taken"}})
    repo = _Versions((8, "retired", "FTL Quote agent install"), (9, "published", "Starter update"))
    assert await starter_updates._base(repo, "a", "ftl-quote") == {"at": "taken"}
    repo = _Versions((9, "retired", "Starter update"), (10, "published", "FTL Quote agent install"))
    assert await starter_updates._base(repo, "a", "ftl-quote") == {"at": 10}  # installed again after the update was taken
