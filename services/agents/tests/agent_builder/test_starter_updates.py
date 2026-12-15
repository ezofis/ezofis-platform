"""Three-way merge of a newer shipped agent into a tenant's edited one."""
from __future__ import annotations

import pytest

from app.agent_builder import starter_updates
from app.agent_builder.builtin import builtin_definition
from app.agent_builder.draft_api import _checks_that_do_not_compile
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


def _definition(properties, **extra):
    return {"agent": "ftl-quote", "output_schema": {"properties": properties}, "skills": [], **extra}


class _History(_Versions):
    """Versions with real definitions: (number, state, note, definition, restored from)."""

    def __init__(self, *rows):
        self.versions = [{"id": f"id{n}", "number": n, "state": state, "note": note, "definition": d, "meta": {"rolled_back_from": back} if back else {}}
                         for n, state, note, d, back in rows]


OLD = _definition({"outcome": 1})
NEW = _definition({"outcome": 1, "unit_groups": 2}, skills=[{"name": "s", "body": "new"}])


async def _offered(monkeypatch, repo, taken):
    async def fake_taken(repo, agent_id):
        return taken

    async def fake_shipped(repo, agent):
        return NEW

    monkeypatch.setattr(starter_updates, "_taken", fake_taken)
    monkeypatch.setattr(starter_updates, "shipped_for", fake_shipped)
    monkeypatch.setattr(starter_updates, "_canonical", lambda d: d)
    head = repo.versions[-1]["definition"]
    return (await starter_updates.compare(repo, {"id": "a", "slug": "ftl-quote"}, head))[0]


INSTALL = (8, "retired", "FTL Quote agent install", OLD, None)


async def test_an_update_that_was_rolled_back_is_offered_again(monkeypatch):
    repo = _History(INSTALL, (9, "retired", "Edited limits", NEW, None), (13, "published", "Rolled back to version 8", OLD, 8))
    assert await _offered(monkeypatch, repo, [{"version": 9, "definition": NEW}]) == NEW


async def test_parts_lost_under_an_already_wrong_record_are_offered_again(monkeypatch):
    # A later update was taken on top of the rollback and recorded everything as given, though the field never arrived.
    repo = _History(INSTALL, (9, "retired", "Edited limits", NEW, None), (13, "retired", "Rolled back to version 8", OLD, 8),
                    (14, "published", "Starter update", OLD, None))
    merged = await _offered(monkeypatch, repo, [{"version": 9, "definition": NEW}, {"version": 14, "definition": NEW}])
    assert merged["output_schema"] == NEW["output_schema"] and merged["skills"] == NEW["skills"]


async def test_a_thrown_away_draft_does_not_count_even_when_its_number_is_used_again(monkeypatch):
    repo = _History(INSTALL, (9, "published", "Edited limits", {**OLD, "instructions": "a"}, None))
    repo.versions[0]["definition"] = {**OLD, "instructions": "a"}
    base = await _base_of(monkeypatch, repo, [{"id": "gone", "version": 9, "definition": {"at": "thrown away"}}])
    assert base == repo.versions[0]["definition"]


async def _base_of(monkeypatch, repo, taken):
    async def fake_taken(repo, agent_id):
        return taken

    monkeypatch.setattr(starter_updates, "_taken", fake_taken)
    return await starter_updates._base(repo, "a", "ftl-quote")


async def test_what_the_tenant_removed_stays_removed(monkeypatch):
    repo = _History((8, "retired", "FTL Quote agent install", NEW, None), (9, "published", "Edited skills", {**NEW, "skills": []}, None))
    assert await _offered(monkeypatch, repo, []) is not None
    assert (await _offered(monkeypatch, repo, []))["skills"] == []


def test_a_check_naming_a_field_the_output_lacks_is_found():
    pytest.importorskip("cel_expr_python")
    d = builtin_definition("ftl-quote").to_dict()
    assert _checks_that_do_not_compile(d) == []
    d["output"]["json_schema"]["properties"].pop("unit_groups")
    assert any("unit_groups" in line for line in _checks_that_do_not_compile(d))

