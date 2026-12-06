"""``search_tickets``: earlier tickets of a workflow by their form values (generic, read only).

A fake tenant database holds one workflow with invented tickets whose form has an invoice number, a vendor and an amount. The current
ticket is REQ-102. Nothing here is specific to a customer or a workflow. No database, no LLM, no network."""
import datetime as dt
import json
import re
import uuid

import pytest

from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.definition.schema import AgentDefinition
from app.agent_builder.runner import tool_turn
from app.agent_builder.step_sentences import sentence_for_step
from app.agent_builder.store.tickets_repo import TicketsRepository
from app.agent_builder.tools import IMPLEMENTED, ToolContext, registry_for
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit
from tests.agent_builder.test_find_record import TENANT, FakePool, FakeRepo

OTHER_TENANT = "99999999-2222-3333-4444-555555555555"
WF = "d1e2f3a4-0000-0000-0000-00000000000a"
OTHER_WF = "f0f0f0f0-0000-0000-0000-00000000000b"
FORM = "e5f6a7b8-0000-0000-0000-00000000000c"
SECOND_FORM = "a9a9a9a9-0000-0000-0000-00000000000d"
TOOLS = ["submit_output", "search_tickets"]
CURRENT = "00000000-0000-0000-0000-0000000000i2"
LINKS, INSTANCES, ENTRIES = "process_form_d1e2f3a4", "workflow_instances_d1e2f3a4", "ezfb_e5f6a7b8_items"


def inst(n: int) -> str:
    return f"00000000-0000-0000-0000-0000000000i{n}"


class TicketPool(FakePool):
    def __init__(self):
        super().__init__()
        self.workflows = [
            {"id": uuid.UUID(WF), "name": "Invoice Process", "tenant_id": uuid.UUID(TENANT)},
            {"id": uuid.UUID(OTHER_WF), "name": "Invoice Process", "tenant_id": uuid.UUID(OTHER_TENANT)},
        ]
        self.forms.append({"id": uuid.UUID(FORM), "name": "Invoice Form", "tenant_id": uuid.UUID(TENANT)})
        self.controls[FORM] = [
            {"name": "Invoice Number", "column_name": "Invoice Number", "json_id": "f1"},
            {"name": "Vendor", "column_name": "Vendor", "json_id": "f2"},
            {"name": "Amount", "column_name": "Amount", "json_id": "f3"},
        ]
        self.tables[ENTRIES] = ["item_id", "Invoice Number", "Vendor", "Amount", "is_deleted"]
        self.rows[ENTRIES] = [
            {"item_id": "e1", "Invoice Number": "INV-77", "Vendor": "Acme Supplies", "Amount": 100},
            {"item_id": "e2", "Invoice Number": "INV-77", "Vendor": "Acme Supplies", "Amount": 100},  # the current ticket
            {"item_id": "e3", "Invoice Number": "INV-78", "Vendor": "Acme Supplies", "Amount": 40},
            {"item_id": "e4", "Invoice Number": "INV-77", "Vendor": "Acme Supplies", "Amount": 100},  # its link is deleted
            {"item_id": "e5", "Invoice Number": "inv-77 ", "Vendor": "Acme Supplies", "Amount": 100},
        ]
        self.links = [
            {"id": 1, "workflow_instance_id": inst(1), "w_form_id": FORM, "form_entry_id": "e1", "is_deleted": False},
            {"id": 2, "workflow_instance_id": CURRENT, "w_form_id": FORM, "form_entry_id": "e2", "is_deleted": False},
            {"id": 3, "workflow_instance_id": inst(3), "w_form_id": FORM, "form_entry_id": "e3", "is_deleted": False},
            {"id": 4, "workflow_instance_id": inst(4), "w_form_id": FORM, "form_entry_id": "e4", "is_deleted": True},
            {"id": 5, "workflow_instance_id": inst(5), "w_form_id": FORM, "form_entry_id": "e5", "is_deleted": False},
        ]
        day = lambda d: dt.datetime(2026, 11, d, 9, 0, tzinfo=dt.timezone.utc)  # noqa: E731
        self.instances = {
            inst(1): {"reference_number": "REQ-101", "status": 3, "created_at_utc": day(1)},
            CURRENT: {"reference_number": "REQ-102", "status": 1, "created_at_utc": day(20)},
            inst(3): {"reference_number": "REQ-103", "status": 1, "created_at_utc": day(21)},
            inst(4): {"reference_number": "REQ-104", "status": 5, "created_at_utc": day(22)},
            inst(5): {"reference_number": "REQ-099", "status": 5, "created_at_utc": dt.datetime(2026, 10, 1, tzinfo=dt.timezone.utc)},
        }
        self.has_instances_table = True

    async def fetch(self, sql, *args):
        if 'FROM workflow."Workflows"' in sql:
            self.sql.append(sql)
            needle = str(args[0]).strip().lower()
            key = "id" if 'CAST("Id" AS text)' in sql else "name"
            return [w for w in self.workflows if str(w[key]).strip().lower() == needle]
        if "SELECT DISTINCT w_form_id" in sql:
            self.sql.append(sql)
            return [{"w_form_id": f} for f in sorted({ln["w_form_id"] for ln in self.links if not ln["is_deleted"]})]
        if f'"{LINKS}" pf' in sql:
            self.sql.append(sql)
            assert sql.lstrip().upper().startswith("SELECT"), sql
            where = sql.split(" WHERE ", 1)[1]
            limit = int(re.search(r"LIMIT (\d+)$", sql).group(1))
            cols = re.findall(r'lower\(btrim\(CAST\(e\."([^"]+)" AS text\)\)\) = lower\(btrim\(\$(\d+)\)\)', where)
            form_arg = int(re.search(r"lower\(CAST\(pf\.w_form_id AS text\)\) = lower\(\$(\d+)\)", where).group(1))
            excl = re.search(r"lower\(CAST\(pf\.workflow_instance_id AS text\)\) <> lower\(\$(\d+)\)", where)
            entries = {e["item_id"]: e for e in self.rows[ENTRIES]}
            out = []
            for ln in self.links:
                e = entries.get(ln["form_entry_id"])
                if e is None or ln["is_deleted"] or ln["w_form_id"].lower() != str(args[form_arg - 1]).lower():
                    continue
                if excl and ln["workflow_instance_id"].lower() == str(args[int(excl.group(1)) - 1]).lower():
                    continue
                if not all(str(e.get(c, "")).strip().lower() == str(args[int(i) - 1]).strip().lower() for c, i in cols):
                    continue
                wi = self.instances.get(ln["workflow_instance_id"], {}) if self.has_instances_table else {}
                out.append({**e, "__ticket_instance": ln["workflow_instance_id"], "__ticket_number": wi.get("reference_number"),
                            "__ticket_status": wi.get("status"), "__ticket_created": wi.get("created_at_utc"), "_order": wi.get("created_at_utc")})
            out.sort(key=lambda r: r.pop("_order") or dt.datetime.min.replace(tzinfo=dt.timezone.utc), reverse=True)
            return out[:limit]
        return await super().fetch(sql, *args)

    async def fetchrow(self, sql, *args):
        if "information_schema.tables" in sql and args and args[0] == "workflow":
            self.sql.append(sql)
            name = str(args[1]).lower()
            known = {LINKS} | ({INSTANCES} if self.has_instances_table else set())
            return {"table_schema": "workflow", "table_name": name} if name in known else None
        return await super().fetchrow(sql, *args)


SOURCES = [{"name": "same_workflow", "key_fields": ["Invoice Number", "Vendor"], "description": "Earlier invoices of this workflow"}]


def make_ctx(tickets=None, pool=None, *, workflow_id=WF, instance_id=CURRENT):
    d = definition_from_dict(definition(tools=TOOLS, tickets=tickets or SOURCES))
    return ToolContext(repo=FakeRepo(pool or TicketPool()), agent_id="agent-1", definition=d, output_schema=d.output.json_schema,
                       workflow_id=workflow_id, instance_id=instance_id)


async def call(ctx, **args):
    return await registry_for(TOOLS).execute("search_tickets", json.dumps(args), ctx)


# ------------------------------------------------------------------ the tool
def test_search_tickets_is_a_builtin_tool():
    assert "search_tickets" in IMPLEMENTED


async def test_finds_earlier_tickets_newest_first_without_the_current_one():
    res = await call(make_ctx(), source="same_workflow", match={"Invoice Number": "INV-77", "Vendor": "acme supplies"})
    assert res.ok, res.content
    assert res.content["found"] is True and res.content["count"] == 2 and res.content["more"] is False
    first, second = res.content["tickets"]
    assert first == {"ticket": "REQ-101", "instance_id": inst(1), "status": "Completed", "created_at": "2026-11-01T09:00:00+00:00",
                     "fields": {"Invoice Number": "INV-77", "Vendor": "Acme Supplies", "Amount": 100}}
    assert second["ticket"] == "REQ-099" and second["status"] == "Cancelled"
    assert all(t["ticket"] not in ("REQ-102", "REQ-104") for t in res.content["tickets"])  # current ticket, deleted link


async def test_only_the_current_ticket_matching_means_no_duplicate():
    pool = TicketPool()
    pool.rows[ENTRIES][1]["Invoice Number"] = "INV-500"
    res = await call(make_ctx(pool=pool), source="same_workflow", match={"Invoice Number": "INV-500"})
    assert res.ok and res.content["found"] is False and res.content["tickets"] == []


async def test_a_named_workflow_of_this_tenant_only():
    ctx = make_ctx([{"name": "invoices", "workflow": "Invoice Process"}], workflow_id=None, instance_id=None)
    res = await call(ctx, source="invoices", match={"Invoice Number": "INV-78"})
    assert res.ok and [t["ticket"] for t in res.content["tickets"]] == ["REQ-103"]  # the same-named workflow of another tenant is ignored
    other = make_ctx([{"name": "invoices", "workflow_id": OTHER_WF}], workflow_id=None)
    bad = await call(other, source="invoices", match={"Invoice Number": "INV-78"})
    assert not bad.ok and "was not found" in bad.content["error"]


async def test_current_workflow_without_a_ticket_finds_nothing():
    # A test or evaluation run has no ticket: an empty answer, not an error, so required_tools: [search_tickets] can still be met.
    res = await call(make_ctx(workflow_id=None, instance_id=None), source="same_workflow", match={"Invoice Number": "INV-77"})
    assert res.ok and res.content["tickets"] == [] and res.content["count"] == 0
    assert "not part of a ticket" in res.content["note"]


async def test_key_fields_and_returned_fields_are_limited():
    tickets = [{"name": "same_workflow", "key_fields": ["Invoice Number"], "fields": ["Invoice Number"]}]
    ctx = make_ctx(tickets)
    refused = await call(ctx, source="same_workflow", match={"Amount": "100"})
    assert not refused.ok and "may be searched only by" in refused.content["error"]
    res = await call(ctx, source="same_workflow", match={"Invoice Number": "INV-78"}, limit=1)
    assert res.ok and res.content["tickets"][0]["fields"] == {"Invoice Number": "INV-78"}


async def test_limit_and_more_flag():
    res = await call(make_ctx(), source="same_workflow", match={"Invoice Number": "INV-77"}, limit=1)
    assert res.ok and res.content["count"] == 1 and res.content["more"] is True and res.content["tickets"][0]["ticket"] == "REQ-101"


async def test_no_tickets_yet_is_not_an_error():
    pool = TicketPool()
    pool.links = []
    res = await call(make_ctx(pool=pool), source="same_workflow", match={"Invoice Number": "INV-77"})
    assert res.ok and res.content["found"] is False


async def test_two_ticket_forms_ask_which_one():
    pool = TicketPool()
    pool.links.append({"id": 9, "workflow_instance_id": inst(9), "w_form_id": SECOND_FORM, "form_entry_id": "x", "is_deleted": False})
    res = await call(make_ctx(pool=pool), source="same_workflow", match={"Invoice Number": "INV-77"})
    assert not res.ok and "name the one to search with 'form'" in res.content["error"]
    named = await call(make_ctx([{"name": "same_workflow", "form": "Invoice Form"}], pool), source="same_workflow", match={"Invoice Number": "INV-78"})
    assert named.ok and named.content["count"] == 1


async def test_without_the_instances_table_tickets_still_come_back():
    pool = TicketPool()
    pool.has_instances_table = False
    res = await call(make_ctx(pool=pool), source="same_workflow", match={"Invoice Number": "INV-78"})
    assert res.ok and res.content["tickets"] == [{"instance_id": inst(3), "fields": {"Invoice Number": "INV-78", "Vendor": "Acme Supplies", "Amount": 40}}]


async def test_bad_arguments_are_refused_before_any_query():
    pool = TicketPool()
    ctx = make_ctx(pool=pool)
    for args in ({"source": "nope", "match": {"a": "1"}}, {"source": "same_workflow", "match": {"Invoice Number": " "}},
                 {"source": "same_workflow", "match": {"a": "1", "b": "2", "c": "3", "d": "4"}}):
        assert not (await call(ctx, **args)).ok
    assert pool.sql == []


async def test_only_selects_and_values_are_bound():
    pool = TicketPool()
    await call(make_ctx(pool=pool), source="same_workflow", match={"Invoice Number": "x'; DELETE FROM y; --"})
    assert pool.sql and all(s.lstrip().upper().startswith("SELECT") for s in pool.sql)
    assert not any("DELETE FROM" in s for s in pool.sql)


# ------------------------------------------------------------------ through the runner: the run's own ticket reaches the tool
async def test_a_workflow_run_searches_its_own_workflow_and_skips_its_own_ticket():
    repo = MemoryRepo(tenant_id=TENANT)
    repo.tickets_repository = TicketsRepository(FakeRepo(TicketPool()))
    vid = repo.add_agent_version(definition(tools=TOOLS, tickets=SOURCES))
    script = [tool_turn(("search_tickets", {"source": "same_workflow", "match": {"Invoice Number": "INV-77"}})), submit(GOOD)]
    runner, fake = make_runner(repo, script)
    env = await runner.run_version(vid, {}, workflow_id=WF, instance_id=CURRENT, activity_id="act-1")
    assert env["status"] == "succeeded", env
    fed = json.loads(fake.requests[1].messages[-1]["content"])
    assert [t["ticket"] for t in fed["tickets"]] == ["REQ-101", "REQ-099"]


# ------------------------------------------------------------------ the definition and the run record
def test_search_tickets_needs_tickets_and_tickets_need_the_tool():
    with pytest.raises(DefinitionError, match="needs at least one entry in 'tickets'"):
        definition_from_dict(definition(tools=TOOLS))
    with pytest.raises(DefinitionError, match="add it to tools"):
        definition_from_dict(definition(tickets=SOURCES))
    with pytest.raises(DefinitionError, match="duplicate ticket source name"):
        definition_from_dict(definition(tools=TOOLS, tickets=[{"name": "a"}, {"name": "a"}]))


def test_existing_definitions_keep_their_content_hash():
    plain = definition()
    assert "tickets" not in definition_from_dict(plain).to_dict()
    assert definition_from_dict(plain).content_hash() == AgentDefinition.model_validate({**plain, "tickets": []}).content_hash()


def test_the_run_record_says_what_was_searched():
    step = {"kind": "tool_call", "request": {"name": "search_tickets", "arguments": {"source": "same_workflow", "match": {"Invoice Number": "INV-77"}}},
            "response": {"ok": True, "found": True, "count": 2, "more": False}}
    assert sentence_for_step(step) == "Searched earlier tickets in same_workflow for INV-77: 2 found"
    step["response"] = {"ok": True, "found": False, "count": 0}
    assert sentence_for_step(step) == "Searched earlier tickets in same_workflow for INV-77: none found"
