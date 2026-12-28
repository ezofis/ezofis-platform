"""An invoice with a PO number may not be answered "no PO" until the PO master was searched. Invented data; no database, no LLM."""
import json

import pytest

from app.agent_builder.runner import tool_turn
from app.agent_builder.tools import ToolContext, registry_for
from app.agent_builder.tools.builtin import po_lookup_missing
from tests.agent_builder.runner_support import MemoryRepo, definition, make_runner, submit

SCHEMA = {"type": "object", "properties": {"doc_type": {"type": "string"}, "invoice": {"type": "object"}, "po": {"type": "object"}}}
NO_PO = {"doc_type": "invoice", "invoice": {"po_number": "PO-500"}, "po": {"found": False}}
FIND = ("find_record", {"source": "po_master", "match": {"PO Number": "PO-500"}})
TOY = {"tools": ["submit_output", "find_record"], "records": [{"name": "po_master", "form": "PO Master"}],
       "output": {"json_schema": SCHEMA}}


async def run(script, **params):
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(params=params or None, **TOY))
    runner, fake = make_runner(repo, script)
    env = await runner.run_version(vid, {"ticket": {"subject": "Invoice", "body": "PO-500"}})
    asked = [s for s in repo.steps[env["run_id"]] if (s["request"] or {}).get("event") == "po_lookup"]
    return env, fake, asked


async def test_not_found_without_a_search_is_sent_back_once_and_accepted_after_one():
    # MemoryRepo has no form to read, so the search itself fails: having tried is what counts, as with a removed master
    env, fake, asked = await run([submit(NO_PO), tool_turn(FIND), submit(NO_PO)])
    assert env["status"] == "succeeded" and env["output"] == NO_PO and len(asked) == 1
    assert "call find_record" in json.loads(fake.requests[1].messages[-1]["content"])["instruction"].lower().replace("`", "")


async def test_the_last_forced_round_still_offers_find_record():
    bad = tool_turn(("find_record", {"source": "po_master", "match": {}}))  # refused: not a search, but it uses up the round
    env, fake, _ = await run([bad, submit(NO_PO), tool_turn(FIND), submit(NO_PO)], max_tool_rounds=1)
    assert env["status"] == "succeeded"
    assert "find_record" in [t["function"]["name"] for t in fake.requests[2].tools]


async def test_an_answer_that_never_searches_goes_to_a_person():
    env, _, _ = await run([submit(NO_PO)] * 8)
    assert env["status"] == "review"


@pytest.mark.parametrize("out", [
    {**NO_PO, "po": {"found": True}},
    {**NO_PO, "invoice": {"po_number": " "}},
    {**NO_PO, "doc_type": "other"},
])
def test_other_answers_are_left_alone(out):
    from app.agent_builder.definition import definition_from_dict

    d = definition_from_dict(definition(**TOY))
    ctx = ToolContext(repo=MemoryRepo(), agent_id="a", definition=d)
    assert po_lookup_missing(NO_PO, ctx) and not po_lookup_missing(out, ctx)
