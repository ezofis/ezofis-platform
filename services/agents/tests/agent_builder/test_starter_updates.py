"""Three-way merge of a newer shipped agent into a tenant's edited one."""
from __future__ import annotations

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
