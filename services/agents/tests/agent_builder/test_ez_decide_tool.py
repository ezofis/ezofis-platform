"""Agent Builder built-in tool ``ez_decide`` (app/agent_builder/tools/decide.py). The Decide call is faked."""
from __future__ import annotations

import json

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.step_sentences import sentence_for_step
from app.agent_builder.tools import IMPLEMENTED, ToolContext, registry_for
from app.agent_builder.tools import decide as tool_mod
from app.integrations.decide import DecideInputError, DecideResult, DecideUnavailable
from tests.agent_builder.runner_support import MemoryRepo, definition

ARGS = {"state": {"subject": "Invoice 77", "body": "Please pay"}, "questions": {"invoice": {"type": "noul", "instructions": "Is this an invoice?"}}}


def _ctx():
    d = definition_from_dict(definition(tools=["submit_output", "ez_decide"]))
    return ToolContext(repo=MemoryRepo("tenant-a"), agent_id="agent-1", definition=d, output_schema=d.output.json_schema)


def _fake(monkeypatch, outcome, seen=None):
    async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
        if seen is not None:
            seen.append({"state": state, "questions": questions, "tenant": tenant_id, "caller": caller})
        if isinstance(outcome, Exception):
            raise outcome
        return outcome
    monkeypatch.setattr(tool_mod, "decide", fake)


def test_is_a_known_builtin_tool():
    assert "ez_decide" in IMPLEMENTED
    d = definition_from_dict(definition(tools=["submit_output", "ez_decide"]))
    assert "ez_decide" in d.tools


async def test_returns_the_scores(monkeypatch):
    seen: list = []
    _fake(monkeypatch, DecideResult(answers={"invoice": {"noul": 0.93}}, model="typed-decisions", ms=40), seen)
    ctx = _ctx()
    res = await registry_for(["ez_decide"]).execute("ez_decide", json.dumps(ARGS), ctx)
    assert res.ok, res.error
    assert res.content == {"answers": {"invoice": {"noul": 0.93}}, "ms": 40, "truncated": []}
    assert seen[0]["tenant"] == "tenant-a" and seen[0]["caller"] == "agent_builder"
    assert seen[0]["state"] == ARGS["state"]


async def test_unavailable_is_a_tool_error_and_the_run_goes_on(monkeypatch):
    _fake(monkeypatch, DecideUnavailable("off", "EZOFIS Decide is switched off"))
    res = await registry_for(["ez_decide"]).execute("ez_decide", json.dumps(ARGS), _ctx())
    assert not res.ok
    assert "switched off" in res.error and "decide from the text yourself" in res.error


async def test_wrong_arguments_are_a_tool_error(monkeypatch):
    _fake(monkeypatch, DecideInputError("questions must be an object with at least one question"))
    res = await registry_for(["ez_decide"]).execute("ez_decide", json.dumps({"state": {"body": "x"}, "questions": {}}), _ctx())
    assert not res.ok and "at least one question" in res.error


def test_the_run_record_says_what_was_asked():
    step = {"kind": "tool_call", "request": {"name": "ez_decide", "arguments": ARGS}, "response": {"ok": True, "answers": {}}}
    assert sentence_for_step(step) == "Asked EZOFIS Decide: invoice"
    step["response"] = {"ok": False, "error": "off"}
    assert sentence_for_step(step) == "Asked EZOFIS Decide: invoice (did not work: off)"
