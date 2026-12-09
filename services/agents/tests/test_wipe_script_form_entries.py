"""scripts/run_wipe_ezofis_tickets.py: a form shared by two workflows.

Wiping one workflow used to leave the whole shared form table in place, so its form
entries stayed without tickets and the chat assistant kept listing them. Now only the
entries this workflow's tickets point to are deleted.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "run_wipe_ezofis_tickets.py"


@pytest.fixture(scope="module")
def wipe():
    spec = importlib.util.spec_from_file_location("run_wipe_ezofis_tickets", _SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_own_form_is_cleared_completely(wipe):
    assert wipe.form_entry_target_mode(0, []) == "all"
    assert wipe.form_entry_target_mode(0, ["abc"]) == "all"


def test_shared_form_clears_only_this_workflows_entries(wipe):
    assert wipe.form_entry_target_mode(1, ["abc"]) == "match"


def test_shared_form_with_nothing_linked_is_left_alone(wipe):
    assert wipe.form_entry_target_mode(2, []) == ""


async def test_entry_ids_come_from_every_ticket_link_table_of_the_workflow(wipe, monkeypatch):
    wf = "4d70140a-edc5-40e5-ab83-55cac0bd14aa"
    tables = {
        "process_form_4d70140a": ("form_entry_id", ["A9-8B", "a98b", None]),
        "inbox_4d70140a": ("formEntryId", ["C0-07"]),
        "sent_4d70140a": ("other", ["ignored"]),  # no form entry column
        "completed_452859c2": ("formentryid", ["not-this-workflow"]),
    }

    async def table_exists(_conn, schema, name):
        return schema == "workflow" and name in tables

    async def column_map(_conn, _schema, name):
        col = tables[name][0]
        return {col.lower(): col}

    class Conn:
        async def fetch(self, sql, *args):
            for name, (col, values) in tables.items():
                if f'"{name}"' in sql and f'"{col}"' in sql:
                    return [{"id": v} for v in values if v is not None]
            return []

    monkeypatch.setattr(wipe, "table_exists", table_exists)
    monkeypatch.setattr(wipe, "_column_map", column_map)
    ids = await wipe._collect_form_entry_ids(Conn(), wf)
    assert ids == ["a98b", "c007"]
