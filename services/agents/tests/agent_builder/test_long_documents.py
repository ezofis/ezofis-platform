"""Long documents: searching inside them, refusing an answer while the pages that name the wanted items are unread, and saying how much was read."""
import time

import pytest

from app.agent_builder import run_facts
from app.agent_builder.run_facts import RunFacts, unread_mentions
from app.agent_builder.runner.engine import partial_reads
from app.agent_builder.tools import builtin
from app.agent_builder.tools.base import ToolContext, ToolError
from app.agent_builder.tools.builtin import read_document
from app.agent_builder.validators.engine import EvalContext, ExpressionSchema
from app.agent_builder.validators.integration import get_default_engine

DOC = {"pages": [{"page": 1, "text": "General conditions of the contract."}, {"page": 2, "text": "Contents"},
                 {"page": 3, "text": "Provide new roller\nguides."}, {"page": 4, "text": "Provide a new brake."}]}
TERMS = ["roller guide", "brake: brake | braking"]


def facts(read=None):
    return RunFacts(documents={"spec": DOC}, by_reference={"spec"}, pages_read={} if read is None else {"spec": set(read)})


def test_pages_that_name_an_item_must_be_read():
    assert unread_mentions(facts(), TERMS) == ["spec page 3-4 (roller guide, brake)"]
    assert unread_mentions(facts([1, 2, 3]), TERMS) == ["spec page 4 (brake)"]
    assert unread_mentions(facts([3, 4]), TERMS) == []  # the other pages name nothing wanted
    assert unread_mentions(RunFacts(documents={"spec": DOC}), TERMS) == []  # included in the prompt: already read


async def test_find_lists_pages_without_counting_them_as_read():
    ctx = ToolContext(repo=None, agent_id="a", definition=None, output_schema={}, documents={"spec": DOC})
    got = await read_document({"doc_id": "spec", "find": "roller guide | brake"}, ctx)
    assert got["pages_with_match"] == [3, 4] and "roller guides" in got["matches"][0]["snippet"] and got["page_count"] == 4
    assert ctx.pages_read == {}
    assert (await read_document({"doc_id": "spec", "find": "escalator"}, ctx))["pages_with_match"] == []


def test_a_partial_read_is_said_on_the_result():
    def step(pages):
        return {"kind": "tool_call", "request": {"name": "read_document"}, "response": {"ok": True, "doc_id": "spec", "pages": pages, "page_count": 4}}

    assert partial_reads([step([1, 2])])[0]["msg"].startswith("Read 2 of 4 pages of spec.")
    assert partial_reads([step([1, 2]), step([3, 4])]) == [] and partial_reads([]) == []


def test_the_document_is_scanned_once_in_a_run():
    f = facts()
    first = unread_mentions(f, TERMS)
    kept = dict(f.scans)
    f.pages_read["spec"] = {3, 4}
    assert first and unread_mentions(f, TERMS) == [] and f.scans == kept


def test_a_slow_scan_does_not_use_up_the_time_of_the_other_checks(monkeypatch):
    pytest.importorskip("cel_expr_python")
    engine = get_default_engine()
    compiled = engine.compile('named_pages_read(["brake"])', ExpressionSchema({}))
    monkeypatch.setattr(run_facts, "unread_mentions", lambda *_: time.sleep(0.3) or [])
    act = engine.activation({}, EvalContext(run=facts()))
    for _ in range(3):  # three checks share one time limit of 0.5 s
        assert engine.evaluate(compiled, act).value is True



async def test_one_read_takes_several_ranges_and_counts_only_those_pages():
    ctx = ToolContext(repo=None, agent_id="a", definition=None, output_schema={}, documents={"spec": DOC})
    got = await read_document({"doc_id": "spec", "pages": "1, 3-4"}, ctx)
    assert got["pages"] == "1, 3-4" and "[page 3]" in got["text"] and "[page 2]" not in got["text"]
    assert ctx.pages_read == {"spec": {1, 3, 4}}
    said = partial_reads([{"kind": "tool_call", "request": {"name": "read_document"}, "response": {"ok": True, **got}}])
    assert said[0]["msg"].startswith("Read 3 of 4 pages of spec.")
    for bad in ("three", "4-2", "9"):
        with pytest.raises(ToolError):
            await read_document({"doc_id": "spec", "pages": bad}, ctx)


async def test_listed_pages_that_do_not_fit_are_named_for_the_next_call(monkeypatch):
    monkeypatch.setattr(builtin, "MAX_DOC_CHARS", 60)
    ctx = ToolContext(repo=None, agent_id="a", definition=None, output_schema={}, documents={"spec": DOC})
    got = await read_document({"doc_id": "spec", "pages": "1, 3-4"}, ctx)
    assert got["pages"] == "1" and got["remaining_pages"] == "3-4" and ctx.pages_read == {"spec": {1}}
