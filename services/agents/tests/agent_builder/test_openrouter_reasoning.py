"""OpenRouter models: reasoning effort, and reasoning kept between tool rounds. The SDK is a fake; the last test uses the real SDK against a
transport that never leaves the process."""
import json
from types import SimpleNamespace

import httpx
import pytest

from app.agent_builder.runner import ModelConfig, ModelRequest, OpenAIChatClient, ResolvedModel
from app.agent_builder.runner.model import _sent_chars
from tests.agent_builder.test_model_client import APIError, client, raw

OR = "https://openrouter.ai/api/v1"
QWEN = "openai/qwen/qwen4-35b-a3b"
DETAILS = [{"type": "reasoning.text", "text": "the clutch is found, next the freight", "index": 0}]
CALLS = [("calculate", "{}")]


def cfg(model=QWEN, base=OR, effort=None):
    return ModelConfig(model=model, api_base=base, api_key="k", reasoning_effort=effort)


def thinking(calls=CALLS, **fields):
    r = raw(calls=calls)
    for k, v in fields.items():
        setattr(r.choices[0].message, k, v)
    r.usage.completion_tokens_details = SimpleNamespace(reasoning_tokens=4)
    return r


@pytest.mark.parametrize("agent, model, sent", [(None, None, "low"), (None, "medium", "medium"), ("high", "medium", "high"), ("none", None, "none")])
async def test_effort_agent_then_model_then_default(agent, model, sent):
    c, sdks = client({QWEN: [thinking()]}, [cfg(effort=model)])
    r = await c.complete(ModelRequest(messages=[], temperature=0, reasoning_effort=agent))
    kw = sdks[QWEN].sent[0]
    assert kw["extra_body"] == {"reasoning": {"effort": sent}} and "reasoning_effort" not in kw and kw["temperature"] == 0
    assert r.reasoning_effort == sent and r.reasoning_tokens == 4


async def test_other_providers_get_no_openrouter_fields():
    m = "openai/some-model"
    for base in ("https://example.invalid/v1", "https://openrouter.ai.example.com/v1"):
        c, sdks = client({m: [thinking(reasoning_details=DETAILS)]}, [cfg(m, base)])
        r = await c.complete(ModelRequest(messages=[]))
        assert "extra_body" not in sdks[m].sent[0] and "_reasoning" not in r.assistant_message() and r.reasoning_effort is None


@pytest.mark.parametrize("fields", [{"reasoning_details": DETAILS, "reasoning": "text"}, {"reasoning": "text"}])
async def test_reasoning_goes_back_unchanged_to_the_same_model(fields):
    c, sdks = client({QWEN: [thinking(**fields), raw("done")]}, [cfg()])
    turn = (await c.complete(ModelRequest(messages=[]))).assistant_message()
    await c.complete(ModelRequest(messages=[turn, {"role": "tool", "tool_call_id": "c0", "content": "1"}]))
    sent = sdks[QWEN].sent[1]["messages"][0]
    name = next(iter(fields))
    assert sent[name] == fields[name] and sent["tool_calls"][0]["function"]["name"] == "calculate"
    assert not [k for k in sent if k.startswith("_")] and len({"reasoning", "reasoning_details"} & set(sent)) == 1
    assert _sent_chars(turn) > _sent_chars({k: v for k, v in turn.items() if k != "_reasoning"})  # counted in the request size


async def test_a_fallback_model_never_sees_the_first_models_reasoning_or_private_keys():
    c, sdks = client({QWEN: [thinking(reasoning_details=DETAILS), APIError(400)], "azure/gpt-4.1": [raw("ok")]},
                     [cfg(), cfg("azure/gpt-4.1", "https://example.invalid")])
    turn = (await c.complete(ModelRequest(messages=[]))).assistant_message()
    turn["_provider_items"] = [{"type": "reasoning"}]  # what a Responses API model leaves on the turn
    r = await c.complete(ModelRequest(messages=[turn]))
    assert r.fell_back and set(sdks["azure/gpt-4.1"].sent[0]["messages"][0]) == {"role", "content", "tool_calls"}


async def test_a_turn_without_a_tool_call_keeps_no_reasoning():
    c, _ = client({QWEN: [thinking(calls=(), reasoning_details=DETAILS)]}, [cfg()])
    assert "_reasoning" not in (await c.complete(ModelRequest(messages=[]))).assistant_message()  # a cut-off reply can hold 32k tokens of it


async def test_with_the_real_sdk_the_fields_are_read_and_sent():
    from openai import AsyncOpenAI

    bodies = []

    def handler(request):
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json={"id": "x", "object": "chat.completion", "created": 1, "model": "m", "choices": [{
            "index": 0, "finish_reason": "tool_calls", "message": {"role": "assistant", "content": None, "reasoning": "text", "reasoning_details": DETAILS,
            "tool_calls": [{"id": "c0", "type": "function", "function": {"name": "calculate", "arguments": "{}"}}]}}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 9, "total_tokens": 10, "completion_tokens_details": {"reasoning_tokens": 7}}})

    sdk = AsyncOpenAI(base_url=OR, api_key="k", http_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    c = OpenAIChatClient(ResolvedModel("x", cfg(), []), sdk_factory=lambda *_: sdk)
    r = await c.complete(ModelRequest(messages=[{"role": "user", "content": "hi"}]))
    await c.complete(ModelRequest(messages=[r.assistant_message(), {"role": "tool", "tool_call_id": "c0", "content": "1"}]))
    assert bodies[0]["model"] == "qwen/qwen4-35b-a3b" and bodies[0]["reasoning"] == {"effort": "low"} and r.reasoning_tokens == 7
    assert bodies[1]["messages"][0]["reasoning_details"] == DETAILS
