"""GL coding in the AP Invoice agent, and the word search it uses (``search_records``). Invented data; no LLM, no network. The last test
runs the search's SQL on a real Postgres when one is given."""
import copy
import json
import uuid

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import builtin_definition  # noqa: E402
from app.agent_builder.definition import DefinitionError, definition_from_dict  # noqa: E402
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, resolve_text_search, validate_overrides  # noqa: E402
from app.agent_builder.store.data_tables_repo import DataTablesRepository  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder.runner_support import definition  # noqa: E402
from tests.agent_builder.test_ap_invoice_definition import V, invoice_output, other_output  # noqa: E402

TABLE = "85dc9cd7-63ef-4d19-a23e-b13159c87534"
TOOLS = ["submit_output", "find_record", "search_records"]
COLUMNS = [{"key": "c_no", "label": "GL Account", "type": "NUMBER", "columns": []}, {"key": "c_name", "label": "Name", "type": "TEXT", "columns": []},
           {"key": "c_tags", "label": "Tags", "type": "MULTI_SELECT", "columns": []}, {"key": "c_sub", "label": "Sub", "type": "TABLE", "columns": []}]


def account(n, name, **more):
    return (f"row-{n}", {"c_no": n, "c_name": name, "removed": "old", "c_sub": [{"x": 1}], **more})


class FakeTables:
    def __init__(self, rows, gone=False):
        self.rows, self.gone, self.searched = rows, gone, None

    async def table(self, table_id):
        assert table_id == TABLE
        return None if self.gone else {"id": TABLE, "name": "GL", "columns": COLUMNS}

    async def find(self, table_id, match, text, limit):
        return self.rows[: limit + 1]

    async def search(self, table_id, keys, words, limit):
        self.searched = (keys, words)
        return self.rows[:limit]


async def search(tables, words, source="gl_master", **record):
    d = definition_from_dict(definition(tools=TOOLS, records=[{"name": "gl_master", "table_id": TABLE, "text_search": {}, **record}]))
    repo = type("Repo", (), {"data_tables_repository": tables, "tenant_id": "tenant"})()
    ctx = ToolContext(repo=repo, agent_id="agent-1", definition=d, output_schema=d.output.json_schema)
    return await registry_for(TOOLS).execute("search_records", json.dumps({"source": source, "words": words}), ctx)


# ------------------------------------------------------------------ the tool
async def test_a_short_master_comes_back_whole_with_text_values():
    tables = FakeTables([account(6100.0, "Office Supplies", c_tags=["paper", "ink"]), account(6200, "Travel")])
    res = await search(tables, ["printer"])
    assert res.ok, res.content
    assert res.content == {"source": "gl_master", "found": True, "count": 2, "complete": True, "records": [
        {"GL Account": "6100", "Name": "Office Supplies", "Tags": "paper, ink", "record_id": "row-6100.0"},
        {"GL Account": "6200", "Name": "Travel", "record_id": "row-6200"}]}
    assert tables.searched is None


async def test_a_long_master_is_searched_by_words_and_the_answer_stays_small():
    tables = FakeTables([account(n, f"Account {n} " + "x" * 80) for n in range(6000, 6400)])
    res = await search(tables, [" paper ", "paper", "ink"])
    assert tables.searched == (["c_no", "c_name", "c_tags"], ["paper", "ink"])
    assert res.content["complete"] is False and 0 < res.content["count"] < 150 and len(json.dumps(res.content["records"])) <= 12000


async def test_a_deleted_table_does_not_stop_the_agent_and_a_wrong_call_is_explained():
    gone = await search(FakeTables([], gone=True), ["paper"])
    assert gone.ok and gone.content["found"] is False and "no longer exists" in gone.content["note"]
    for words, source, expected in ((["  "], "gl_master", "words must list"), (["paper"], "po_master", "unknown source")):
        res = await search(FakeTables([]), words, source)
        assert not res.ok and expected in str(res.content)


# ------------------------------------------------------------------ when it is offered
def test_the_setting_and_the_tool_go_together():
    record = {"name": "gl_master", "optional": True}
    for tools, extra, required in ((["submit_output", "find_record"], {"text_search": {}}, []), (TOOLS, {}, []), (TOOLS, {"text_search": {}}, ["search_records"])):
        with pytest.raises(DefinitionError):
            definition_from_dict(definition(tools=tools, required_tools=required, records=[{**record, **extra}]))


def for_run(**sources):
    d = builtin_definition("ap-invoice")
    return resolve_text_search(resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": sources})) if sources else d))


@pytest.mark.parametrize("sources", [{}, {"gl_master": "3c1f8e52-6a7b-4c9d-8e0f-1a2b3c4d5e6f"}, {"po_master": f"table:{TABLE}"}])
def test_without_a_gl_table_there_is_no_search_and_no_gl_text(sources):
    run = for_run(**sources)
    assert "search_records" not in run.tools and "## GL coding" not in run.instructions
    spec = run.output.json_schema["properties"]["gl_searches"]
    assert spec["computed"] == "null" and "from_tool" not in spec
    assert not check_definition_validators(run)


def test_a_chosen_gl_table_switches_it_on_and_leaves_the_stored_definition():
    run = for_run(gl_master=f"table:{TABLE}")
    assert "search_records" in run.tools and "## GL coding" in run.instructions and "`gl_master`: available" in run.instructions
    assert run.output.json_schema["properties"]["gl_searches"]["from_tool"] == "search_records"
    assert "## GL coding" not in builtin_definition("ap-invoice").instructions


# ------------------------------------------------------------------ the answer
MASTER = [{"record_id": "r1", "GL Account": "6100", "Name": "Office Supplies"}, {"record_id": "r2", "GL Account": "6200", "Name": "Freight"}]


def gl(line, record, account_no, name, why="fits"):
    return {"line": line, "record_id": record, "account": account_no, "account_name": name, "why": why}


def coded(*lines, searched=True):
    calls = [{"arguments": {"source": "gl_master", "words": ["paper"]}, "result": {"records": MASTER}}] if searched else []
    return {**invoice_output(), "gl_lines": list(lines), "gl_searches": calls}


PAPER, FREIGHT = gl(1, "r1", "6100", "Office Supplies", "Copy paper"), gl(2, "r2", "6200", "Freight")


@pytest.mark.parametrize("lines, status, account_text, reason", [
    ([PAPER, FREIGHT], "MATCHED", "6100 +1", "2 of 2 lines have a GL account."),
    ([PAPER, gl(2, "r1", "6100", "")], "MATCHED", "6100", "2 of 2 lines have a GL account."),
    ([FREIGHT], "PARTIALLY_MATCHED", "6200", "1 of 2 lines have a GL account."),
    ([], "NOT_MATCHED", "", "0 of 2 lines have a GL account."),
])
async def test_the_result_shows_each_line_and_leaves_the_decision(lines, status, account_text, reason):
    out = coded(*lines)
    done = await V.finalized(out)
    assert await V.issues(done) == []
    block = done["ap_result"]["gl_matching"]
    assert (block["status"], block["account"], block["reason"]) == (status, account_text, reason)
    by_line = {g["line"]: g for g in lines}
    assert [(x["line_no"], x["gl_account"], x["gl_name"]) for x in block["lines"]] == [
        (n, by_line.get(n, {}).get("account", ""), by_line.get(n, {}).get("account_name", "")) for n in (1, 2)]
    assert done["decision"] == "MATCHED" and done["ap_score"] == 100.0


@pytest.mark.parametrize("vid, out", [
    ("A5-GL-FROM-MASTER", coded(gl(1, "r1", "9999", "Office Supplies"))),  # an invented account
    ("A5-GL-FROM-MASTER", coded(gl(1, "r1", "6200", "Freight"))),  # another entry's account
    ("A5-GL-FROM-MASTER", coded(gl(1, "r1", "6100", "Stationery"))),
    ("A5-GL-FROM-MASTER", coded(gl(1, "r1", "r1", ""))),  # the entry's id is not an account
    ("A5-GL-LINE-ONCE", coded(PAPER, PAPER)),
    ("A5-GL-LINE-ONCE", coded(gl(3, "r1", "6100", ""))),
    ("A5-GL-SEARCHED", coded(searched=False)),
    ("A5-NO-GL-MASTER-IS-EMPTY", {**invoice_output(), "gl_lines": [PAPER], "gl_searches": None}),
    ("A5-NO-GL-MASTER-IS-EMPTY", {**other_output(), "gl_lines": [PAPER], "gl_searches": []}),
])
async def test_each_gl_check_catches_its_mistake(vid, out):
    assert vid in await V.issues(copy.deepcopy(out))


async def test_a_document_that_is_not_an_invoice_needs_no_gl_search():
    out = {**other_output(), "gl_searches": []}
    assert await V.issues(out) == [] and (await V.finalized(out))["ap_result"]["gl_matching"] is None


# ------------------------------------------------------------------ the SQL
async def test_the_word_search_on_postgres(pool):
    tenant, table = str(uuid.uuid4()), str(uuid.uuid4())
    await pool.execute(
        "CREATE SCHEMA IF NOT EXISTS workflow;"
        "CREATE TABLE IF NOT EXISTS workflow.data_tables (id uuid PRIMARY KEY, tenant_id uuid, name text, columns_json jsonb, "
        "source_type varchar(32) NOT NULL DEFAULT 'MANUAL', is_deleted boolean DEFAULT false);"
        "CREATE TABLE IF NOT EXISTS workflow.data_table_rows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), table_id uuid, data jsonb, "
        "created_at_utc timestamptz DEFAULT now())")
    await pool.execute("INSERT INTO workflow.data_tables (id, tenant_id, name, columns_json) VALUES ($1::uuid, $2::uuid, 'GL', '[]')", table, tenant)
    for data in ({"no": 1, "name": "Paper"}, {"no": 2, "name": "Office paper"}, {"no": 3, "name": "Travel", "removed": "paper"}, {"no": 4, "name": "50% off"}):
        await pool.execute("INSERT INTO workflow.data_table_rows (table_id, data) VALUES ($1::uuid, $2::jsonb)", table, json.dumps(data))
    mine, other = (DataTablesRepository(type("Repo", (), {"_pool": pool, "tenant_id": t})()) for t in (tenant, str(uuid.uuid4())))

    async def numbers(repo, *words, limit=10):
        return [d["no"] for _, d in await repo.search(table, ["no", "name"], list(words), limit)]

    assert await numbers(mine, "paper", "office") == [2, 1]  # most words first; a removed column is not searched
    assert await numbers(mine, "paper", "office", limit=1) == [2]
    assert await numbers(mine, "%") == [4] and await numbers(mine, "_") == []
    assert await numbers(other, "paper") == []
