"""Dynamic tables: a link to a shared table of Settings > Tables, read with ``find_rows``."""
import asyncio

import pytest
from fastapi import HTTPException

from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.store.data_tables_repo import require_admin_for_new_links
from app.agent_builder.tools.base import ToolContext, ToolError
from app.agent_builder.tools.data_tables import change_rows, find_rows, proposed_changes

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


def test_the_tenant_administrator_flag_comes_only_from_the_api_and_only_with_a_tenant_user():
    from starlette.requests import Request

    from app.agent_builder.api_common import authorize_route

    tenant = "11111111-1111-1111-1111-111111111111"

    def actor(role, flag):
        headers = [(b"x-actor-role", role.encode()), (b"x-actor", b"u1"), (b"x-tenant-id", tenant.encode()), (b"x-actor-perms", b"view")]
        if flag:
            headers.append((b"x-actor-tenant-admin", flag.encode()))
        return authorize_route(Request({"type": "http", "headers": headers}), tenant, "agent_read")

    assert actor("tenant_user", "true").tenant_admin is True
    assert actor("tenant_user", None).tenant_admin is False
    assert actor("tenant_user", "yes").tenant_admin is False
    assert actor("staff", "true").tenant_admin is False


WRITABLE = {**RAW, "tools": ["find_rows", "change_rows", "submit_output"], "data_tables": [{**LINK, "write": {"key": "c1"}}]}


def change(args, definition=WRITABLE, shared=None):
    ctx = ToolContext(repo=type("R", (), {"data_tables_repository": shared or Shared([])})(), agent_id="a",
                      definition=definition_from_dict(definition))
    return asyncio.run(change_rows(args, ctx))


def step(response):
    return {"kind": "tool_call", "request": {"name": "change_rows"}, "response": {"ok": True, **response}}


def test_writing_needs_the_key_column_and_the_tool():
    for broken in ({**WRITABLE, "tools": ["find_rows", "submit_output"]}, {**RAW, "tools": ["find_rows", "change_rows", "submit_output"]}):
        with pytest.raises(DefinitionError):
            definition_from_dict(broken)
    assert "write" not in definition_from_dict(RAW).to_dict()["data_tables"][0]  # agents already saved keep their content hash


def test_a_change_is_recorded_and_not_saved():
    out = change({"table": "price_list", "changes": [{"action": "update", "values": {"Part Number": "A1", "price": 7}}]})
    assert out["saved"] is False
    assert out["recorded"] == [{"table_id": LINK["table_id"], "table": "price_list", "action": "update", "key": "c1", "key_value": "A1",
                                "values": {"c1": "A1", "c2": "7"}}]


def test_a_change_without_its_key_a_delete_or_a_read_only_table_is_refused():
    for args in ({"table": "price_list", "changes": [{"action": "add", "values": {"Price": 1}}]},
                 {"table": "price_list", "changes": [{"action": "delete", "values": {"Part Number": "A1"}}]},
                 {"table": "price_list", "changes": []}):
        with pytest.raises(ToolError):
            change(args)
    with pytest.raises(ToolError, match="unknown table"):
        change({"table": "price_list", "changes": []}, definition=RAW)


def test_the_last_request_for_a_row_wins():
    first = change({"table": "price_list", "changes": [{"action": "add", "values": {"Part Number": "A1", "Price": 1}}]})
    second = change({"table": "price_list", "changes": [{"action": "add", "values": {"Part Number": " a1 ", "Price": 2}}]})
    assert [c["values"]["c2"] for c in proposed_changes([step(first), step(second)])] == ["2"]


def test_letting_an_agent_write_needs_an_administrator():
    with pytest.raises(HTTPException):
        require_admin_for_new_links(RAW, WRITABLE, "tenant_user")
    require_admin_for_new_links(WRITABLE, RAW, "tenant_user")  # taking the right away is open to whoever edits the agent
