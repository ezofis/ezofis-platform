"""A master read from one of the agent's own tables (its Tables list): a workflow step chooses ``agent:<table name>`` for a master such
as the matter master, and ``find_record`` reads the rows of that table at the revision the run uses.

Invented data; no database, no LLM, no network."""
import json

import pytest

from app.agent_builder.definition import DefinitionError, definition_from_dict
from app.agent_builder.overrides import apply_overrides, resolve_optional_records, validate_overrides
from app.agent_builder.tools import ToolContext, registry_for
from tests.agent_builder.runner_support import MemoryRepo, definition

AGENT = "agent-1"
TOOLS = ["submit_output", "find_record"]
MATTERS = [
    {"Matter Number": "M-1042", "Client Name": "Example Client Inc", "Status": "Open"},
    {"Matter Number": "M-1043", "Client Name": "Sample Holdings Ltd", "Status": "Closed"},
    {"Matter Number": "M-1044", "Client Name": "Demo Partners LLP", "Status": "Open", "Note": ""},
]


def with_matter_master(**matter):
    d = definition()
    d["tools"] = [*d.get("tools", []), "find_record"]
    d["records"] = [{"name": "po_master", "description": "The PO master.", "form": "PO Master"},
                    {"name": "matter_master", "description": "Matters.", "optional": True, **matter}]
    return definition_from_dict(d)


def run_definition(source="agent:table-4-matters", **matter):
    d = with_matter_master(**matter)
    return resolve_optional_records(apply_overrides(d, validate_overrides(d, {"record_sources": {"matter_master": source}})))


def ctx_for(d, repo, tables=None):
    return ToolContext(repo=repo, agent_id=AGENT, definition=d, output_schema=d.output.json_schema, tables=tables or {})


def repo_with_matters(revision=1, rows=MATTERS, status="active"):
    repo = MemoryRepo()
    repo.add_table(AGENT, "table-4-matters", ["Matter Number"], rows, revision=revision, status=status)
    return repo


async def find(ctx, **args):
    return await registry_for(TOOLS).execute("find_record", json.dumps({"source": "matter_master", **args}), ctx)


# ------------------------------------------------------------------------------ the step's choice
def test_a_step_may_point_a_master_at_one_of_the_agents_tables():
    d = with_matter_master()
    got = validate_overrides(d, {"record_sources": {"matter_master": " agent:table-4-matters "}})
    assert got == {"record_sources": {"matter_master": "agent:table-4-matters"}}
    run = resolve_optional_records(apply_overrides(d, got))
    matter = {r.name: r for r in run.records}["matter_master"]
    assert matter.lookup_table == "table-4-matters" and matter.form is None and matter.table_id is None
    assert "`matter_master`: available" in run.instructions
    assert {r.name: r.lookup_table for r in d.records}["matter_master"] is None  # the stored definition is unchanged


def test_the_choice_replaces_a_default_form():
    run = run_definition(form="Matter Master")
    matter = {r.name: r for r in run.records}["matter_master"]
    assert matter.lookup_table == "table-4-matters" and matter.form is None


@pytest.mark.parametrize("bad", ["agent:", "agent: ", "agent:../x", "agent:" + "a" * 64, "agent:bad name"])
def test_a_bad_table_name_is_refused_plainly(bad):
    with pytest.raises(ValueError, match="agent:<table name>"):
        validate_overrides(with_matter_master(), {"record_sources": {"matter_master": bad}})


def test_a_master_reads_from_one_place_only():
    with pytest.raises(DefinitionError):
        with_matter_master(lookup_table="matters", form="Matter Master")
    with pytest.raises(DefinitionError):
        with_matter_master(lookup_table="matters", table_id="85dc9cd7-63ef-4d19-a23e-b13159c87534")


def test_unset_stays_out_of_the_stored_definition():
    assert all("lookup_table" not in r for r in with_matter_master().to_dict()["records"])


# ------------------------------------------------------------------------------ find_record
async def test_finds_a_row_by_its_key_trimmed_and_case_ignored():
    res = await find(ctx_for(run_definition(), repo_with_matters()), match={"matter_number": " m-1042 "})
    assert res.ok, res.content
    assert res.content["found"] is True and res.content["count"] == 1
    assert res.content["records"] == [
        {"record_id": "M-1042", "Matter Number": "M-1042", "Client Name": "Example Client Inc", "Status": "Open"}]


async def test_punctuation_in_a_value_still_counts():
    res = await find(ctx_for(run_definition(), repo_with_matters()), match={"Matter Number": "M1042"})
    assert res.ok and res.content["found"] is False


async def test_any_column_may_be_matched_and_empty_cells_are_left_out():
    res = await find(ctx_for(run_definition(), repo_with_matters()), match={"Status": "open"}, limit=1)
    assert res.content["count"] == 1 and res.content["more"] is True
    res = await find(ctx_for(run_definition(), repo_with_matters()), match={"Client Name": "Demo Partners LLP"})
    assert "Note" not in res.content["records"][0]


async def test_reads_the_revision_the_run_pins():
    repo = repo_with_matters(revision=1, status="superseded")
    repo.add_table(AGENT, "table-4-matters", ["Matter Number"], [{"Matter Number": "M-9", "Status": "Open"}], revision=2)
    pinned = await find(ctx_for(run_definition(), repo, tables={"table-4-matters": 1}), match={"Matter Number": "M-1042"})
    assert pinned.content["found"] is True
    active = await find(ctx_for(run_definition(), repo), match={"Matter Number": "M-1042"})
    assert active.content["found"] is False


async def test_key_fields_and_fields_of_the_master_still_apply():
    d = run_definition(key_fields=["Matter Number"], fields=["Matter Number", "Status"])
    res = await find(ctx_for(d, repo_with_matters()), match={"Matter Number": "M-1043"})
    assert res.content["records"] == [{"record_id": "M-1043", "Matter Number": "M-1043", "Status": "Closed"}]
    refused = await find(ctx_for(d, repo_with_matters()), match={"Status": "Open"})
    assert not refused.ok and "may be searched only by" in str(refused.content)


async def test_an_unknown_column_or_a_missing_table_is_a_plain_tool_error():
    unknown = await find(ctx_for(run_definition(), repo_with_matters()), match={"Partner": "x"})
    assert not unknown.ok and "has no field 'Partner'" in str(unknown.content) and "Matter Number" in str(unknown.content)
    missing = await find(ctx_for(run_definition("agent:gone"), repo_with_matters()), match={"Matter Number": "M-1042"})
    assert not missing.ok and "does not exist or has no data yet" in str(missing.content)
