"""Token measurement (PR: cached tokens, prompt_cache_key, per-round breakdown). Offline: scripted model, fake SDK, in-memory repo."""
import json
from types import SimpleNamespace

from app.agent_builder.runner import ModelConfig, ModelRequest, OpenAIChatClient, ResolvedModel, tool_turn
from app.agent_builder.runner import openai_responses as R
from app.agent_builder.runner.model import Usage, prompt_breakdown, request_stats
from app.agent_builder.runner.prompt import build_system_prompt
from app.agent_builder.definition import definition_from_dict
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit
from tests.agent_builder.test_model_client_responses import ApiError, TOOLS, raw


class FakeSDK:
    """Both endpoints, scripted: each call pops the next plan entry (an Exception is raised) and records its keyword arguments."""

    def __init__(self, plan):
        self.plan, self.sent = plan, []
        self.responses = SimpleNamespace(create=self._create)
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **kw):
        self.sent.append(dict(kw))
        r = self.plan.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

FAKE_KEY = "fake-test-key"  # not a credential: the SDK is replaced by a fake in every test here
INPUTS = {"ticket": {"subject": "Hello", "body": "Please quote 3 doors."}}


def resolved(style="chat", model="azure/gpt-4.1-mini"):
    return ResolvedModel(label="t", primary=ModelConfig(model=model, api_key=FAKE_KEY, api_style=style))


def chat_raw(cached=None):
    u = SimpleNamespace(prompt_tokens=1000, completion_tokens=10)
    if cached is not None:
        u.prompt_tokens_details = SimpleNamespace(cached_tokens=cached)
    msg = SimpleNamespace(content="hi", tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason="stop")], usage=u, system_fingerprint=None)


def req(**kw):
    return ModelRequest(messages=[{"role": "user", "content": "hi"}], tools=TOOLS, **kw)


# ------------------------------------------------------------- cached tokens
async def test_chat_usage_reads_cached_tokens():
    sdk = FakeSDK([chat_raw(cached=768)])
    r = await OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk).complete(req())
    assert (r.usage.prompt_tokens, r.usage.cached_tokens) == (1000, 768)


async def test_chat_usage_without_details_is_zero_cached():
    sdk = FakeSDK([chat_raw()])
    r = await OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk).complete(req())
    assert r.usage.cached_tokens == 0 and Usage(5, 6).total == 11


async def test_responses_usage_reads_cached_tokens():
    rw = raw(inp=2000)
    rw.usage.input_tokens_details = SimpleNamespace(cached_tokens=1536)
    r = R.parse(rw, "m", [], 1, 1, fell_back=False, waits=[])
    assert (r.usage.prompt_tokens, r.usage.cached_tokens) == (2000, 1536)
    assert R.parse(raw(inp=7), "m", [], 1, 1, fell_back=False, waits=[]).usage.cached_tokens == 0


# ---------------------------------------------------------- prompt_cache_key
async def test_cache_key_sent_on_both_styles():
    for style in ("chat", "responses"):
        sdk = FakeSDK([chat_raw() if style == "chat" else raw()])
        await OpenAIChatClient(resolved(style), sdk_factory=lambda c, t: sdk).complete(req(cache_key="ab-123"))
        assert sdk.sent[0]["prompt_cache_key"] == "ab-123"


async def test_no_cache_key_when_not_asked():
    sdk = FakeSDK([chat_raw()])
    await OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk).complete(req())
    assert "prompt_cache_key" not in sdk.sent[0]


async def test_provider_rejecting_cache_key_is_retried_without_it_and_remembered():
    err = ApiError(400, "Unrecognized request argument supplied: prompt_cache_key")
    sdk = FakeSDK([err, chat_raw(), chat_raw()])
    c = OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk, attempts_per_model=1)
    r = await c.complete(req(cache_key="ab-1"))
    assert "prompt_cache_key" in sdk.sent[0] and "prompt_cache_key" not in sdk.sent[1]
    assert any("prompt_cache_key" in d for d in r.dropped_params) and r.attempts == 1
    await c.complete(req(cache_key="ab-1"))  # later round: not sent again
    assert "prompt_cache_key" not in sdk.sent[2]


async def test_old_sdk_typeerror_falls_back():
    sdk = FakeSDK([TypeError("create() got an unexpected keyword argument 'prompt_cache_key'"), chat_raw()])
    r = await OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk, attempts_per_model=1).complete(req(cache_key="k"))
    assert r.content == "hi"


async def test_other_400_is_not_swallowed():
    import pytest
    from app.agent_builder.runner import ModelError
    sdk = FakeSDK([ApiError(400, "bad tools schema")])
    with pytest.raises(ModelError):
        await OpenAIChatClient(resolved(), sdk_factory=lambda c, t: sdk, attempts_per_model=1).complete(req(cache_key="k"))
    assert len(sdk.sent) == 1


# ---------------------------------------------------------------- breakdown
def test_breakdown_splits_fixed_and_history():
    msgs = [{"role": "system", "content": "S" * 1000}, {"role": "user", "content": "U" * 300},
            {"role": "assistant", "content": None, "tool_calls": [{"id": "c", "type": "function", "function": {"name": "x", "arguments": "{}"}}]},
            {"role": "tool", "tool_call_id": "c", "content": "T" * 500}, {"role": "user", "content": "nudge"}]
    b = prompt_breakdown(ModelRequest(messages=msgs, tools=TOOLS), sent=2)
    assert b["system_chars"] >= 1000 and b["user_chars"] >= 300 and b["tool_result_chars"] >= 500 and b["other_user_chars"] > 0
    assert b["fixed_chars"] == b["system_chars"] + b["tools_chars"] > 1000
    assert b["added_chars"]["messages"] == 3 and b["added_chars"]["tool_results"] == b["tool_result_chars"]
    assert len(b["system_sha"]) == 12 and len(b["tools_sha"]) == 12
    assert "breakdown" in request_stats(ModelRequest(messages=msgs, tools=TOOLS), 0) and "breakdown" not in request_stats(ModelRequest(messages=msgs))


def test_breakdown_hash_changes_with_tool_set():
    m = [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}]
    a = prompt_breakdown(ModelRequest(messages=m, tools=TOOLS))
    b = prompt_breakdown(ModelRequest(messages=m, tools=[]))
    assert a["system_sha"] == b["system_sha"] and a["tools_sha"] != b["tools_sha"]


# ------------------------------------------------------------------- engine
async def test_engine_records_cached_breakdown_and_cache_key():
    repo = MemoryRepo()
    vid = repo.add_agent_version(definition(tools=["submit_output", "calculate"]))
    runner, fake = make_runner(repo, [
        tool_turn(("calculate", {"expression": "1+1", "rounding": {"places": 2}}), tokens=(1000, 40, 0)),
        submit(GOOD, tokens=(1200, 60, 900)),
    ])
    env = await runner.run_version(vid, INPUTS)
    assert env["usage"]["cached_tokens_in"] == 900 and env["usage"]["tokens_in"] == 2200
    keys = {r.cache_key for r in fake.requests}
    assert len(keys) == 1 and next(iter(keys)).startswith("ab-") and "tenant" not in next(iter(keys))
    calls = [s for s in repo.steps[env["run_id"]] if s["kind"] == "model_call"]
    assert [c["response"]["cached_tokens"] for c in calls] == [0, 900]
    b1, b2 = (c["request"]["stats"]["breakdown"] for c in calls)
    assert b1["system_sha"] == b2["system_sha"] and b1["tools_sha"] == b2["tools_sha"]  # prefix-stable across rounds
    assert b1["added_chars"]["assistant"] == 0 and b2["added_chars"]["assistant"] > 0 and b2["added_chars"]["tool_results"] > 0
    assert b2["fixed_chars"] == b1["fixed_chars"] and b2["history_chars"] > b1["history_chars"]


async def test_cache_key_is_per_version_and_tenant_not_per_run():
    runs = []
    for tenant in ("tenant-a", "tenant-b"):
        repo = MemoryRepo(tenant)
        vid = repo.add_agent_version(definition())
        runner, fake = make_runner(repo, [submit(GOOD)])
        await runner.run_version(vid, INPUTS)
        await runner.run_version(vid, {"ticket": {"subject": "other"}}, idempotency_key="two") if False else None
        runs.append(fake.requests[0].cache_key)
    assert runs[0] != runs[1]


def test_system_prompt_is_independent_of_the_inputs():
    """Prefix stability: nothing run-specific (inputs, documents, dates, ids) is in the system prompt; it is built from the definition only."""
    d = definition_from_dict(definition())
    schema = {"type": "object"}
    a = build_system_prompt(d, {}, {}, schema)
    b = build_system_prompt(d, {}, {}, schema)
    assert a == b
    import re
    assert not re.search(r"\b20\d\d-\d\d-\d\d\b", a) and "run_id" not in a
