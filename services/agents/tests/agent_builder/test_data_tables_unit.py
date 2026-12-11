"""Dynamic tables: a link to a shared table of Settings > Tables, read with ``find_rows``."""
import asyncio

import pytest
from fastapi import HTTPException

from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.store.data_tables_repo import require_admin_for_new_links
from app.agent_builder.tools.base import ToolContext, ToolError
from app.agent_builder.tools.data_tables import find_rows

LINK = {"name": "price_list", "table_id": "11111111-1111-1111-1111-111111111111"}
RAW = {"agent": "toy", "instructions": "Do it.", "tools": ["find_rows", "submit_output"], "data_tables": [LINK]}


class Shared:
    def __init__(self, rows, gone=False):
        self.rows_, self.gone, self.asked = rows, gone, None

    async def table(self, table_id):
        columns = [{"key": "c1", "label": "Part Number", "type": "text"}, {"key": "c2", "label": "Price", "type": "number"}]
        return None if self.gone else {"id": table_id, "name": "Price list", "columns": columns}

    async def rows(self, table_id, match, text, limit):
        self.asked = (match, text, limit)
        return self.rows_


def run(args, shared):
    ctx = ToolContext(repo=type("R", (), {"data_tables_repository": shared})(), agent_id="a", definition=definition_from_dict(RAW))
    return asyncio.run(find_rows(args, ctx))


def test_the_link_and_the_tool_go_together():
    assert definition_from_dict(RAW).data_tables[0].name == "price_list"
    for broken in ({**RAW, "tools": ["submit_output"]}, {**RAW, "data_tables": []}):
        with pytest.raises(DefinitionError):
            definition_from_dict(broken)


def test_rows_come_back_under_the_column_names_and_more_says_there_are_more():
    shared = Shared([{"c1": "A1", "c2": 5, "old": "x"}, {"c1": "A2", "c2": 6}])
    out = run({"table": "price_list", "match": {"part number": "a1"}, "limit": 1}, shared)
    assert out["rows"] == [{"Part Number": "A1", "Price": 5}] and out["more"] is True
    assert shared.asked == ([("c1", "a1")], None, 1)


def test_only_linked_tables_and_real_columns_can_be_named():
    for args in ({"table": "other"}, {"table": "price_list", "match": {"colour": "red"}}):
        with pytest.raises(ToolError):
            run(args, Shared([]))
    with pytest.raises(ToolError, match="no longer exists"):
        run({"table": "price_list"}, Shared([], gone=True))


def test_only_an_administrator_adds_a_link():
    with pytest.raises(HTTPException):
        require_admin_for_new_links({}, RAW, "tenant_user")
    require_admin_for_new_links({}, RAW, "tenant_admin")
    require_admin_for_new_links(RAW, RAW, "tenant_user")  # an unrelated edit of an agent that already has one
