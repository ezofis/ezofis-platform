"""Responses API client, reasoning effort, the gpt-6-luna preset and bounded retries with Retry-After. The SDK is replaced by a
fake with recorded-shape responses: nothing here calls a model or sleeps."""
import asyncio
import json
from types import SimpleNamespace

import pytest

from app.agent_builder.definition import definition_from_dict
from app.agent_builder.runner import ModelConfig, ModelError, ModelRequest, OpenAIChatClient, ResolvedModel, TenantDefaultResolver, ToolChoice
from app.agent_builder.runner import openai_responses as R
from app.agent_builder.runner.model import ModelResponse, capabilities_for
from app.agent_builder.runner.openai_client import OpenAIResponsesClient, retry_after_s
from tests.agent_builder.runner_support import definition

KEY = "sk-very-secret-key-2"
TOOLS = [{"type": "function", "function": {"name": "lookup", "description": "d", "parameters": {"type": "object", "properties": {"k": {"type": "string"}}}}}]


class Dumpable(SimpleNamespace):
    def model_dump(self, exclude_none=False):
        return {k: v for k, v in self.__dict__.items() if not (exclude_none and v is None)}


def out_reasoning():
    return Dumpable(type="reasoning", id="rs_1", summary=[], encrypted_content="ENC==")


def out_call(call_id="call_1", name="lookup", args='{"k":"a"}'):
    return Dumpable(type="function_call", id="fc_1", call_id=call_id, name=name, arguments=args, status="completed")


def out_message(text="done"):
    return Dumpable(type="message", id="msg_1", role="assistant", content=[{"type": "output_text", "text": text}])


def raw(*items, inp=100, out=30, reasoning=12, status="completed", incomplete=None):
    return SimpleNamespace(output=list(items), usage=SimpleNamespace(input_tokens=inp, output_tokens=out, output_tokens_details=SimpleNamespace(reasoning_tokens=reasoning)),
                           status=status, incomplete_details=SimpleNamespace(reason=incomplete) if incomplete else None)


class ApiError(Exception):
    def __init__(self, status, msg="boom", headers=None):
        super().__init__(msg)
        self.status_code = status
        self.response = SimpleNamespace(headers=headers or {})


class FakeSDK:
    def __init__(self, plan):
        self.plan, self.sent = plan, []
        self.responses = SimpleNamespace(create=self._create)
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._chat))

    async def _create(self, **kw):
        self.sent.append(kw)
        r = self.plan.pop(0)
        if isinstance(r, Exception):
            raise r
        return r

    async def _chat(self, **kw):
        raise AssertionError("the chat endpoint must not be used for a responses-style model")


def luna(effort=None, style="responses"):
    return ModelConfig(model="azure/gpt-6-luna", api_base="https://example.openai.azure.com", api_key=KEY, api_style=style, reasoning_effort=effort)


def make(plan, cfg=None, **kw):
    sdk = FakeSDK(plan)
    sleeps = []

    async def sleep(s):
        sleeps.append(s)

    c = OpenAIChatClient(ResolvedModel("x", cfg or luna()), sdk_factory=lambda c_, t: sdk, sleep=sleep, **kw)
    return c, sdk, sleeps


# ----------------------------------------------------------------- the preset
def test_luna_preset_is_data_with_settings_not_hardcoded_endpoint(monkeypatch):
    from app.llm import model_presets as P

    preset = P.get_preset("gpt-6-luna")
    assert preset["model"] == "azure/gpt-6-luna" and preset["model_version"] == "2026-09-22"
    assert preset["api_style"] == "responses" and preset["reasoning_effort"] == "low"
    assert preset["api_base_attr"] == "azure_south_india_api_base" and preset["api_key_attr"] == "azure_south_india_api_key"
    assert "api_base" not in preset and "api_key" not in preset  # nothing hard-coded: both come from Settings
    monkeypatch.setattr(P, "resolve_api_key", lambda p: "k-from-settings")
    monkeypatch.setattr(P, "resolve_api_base", lambda p: "https://from-settings.example")
    monkeypatch.setattr(P, "preset_has_api_key", lambda pid: True)
    ov = P.resolve_preset_overrides("gpt-6-luna")
    assert ov["api_style"] == "responses" and ov["reasoning_effort"] == "low" and ov["api_base"] == "https://from-settings.example"
    # other presets are untouched (no extra keys)
    other = P.resolve_preset_overrides("gpt-5.4-nano")
    assert "api_style" not in other and "reasoning_effort" not in other


async def test_resolver_carries_style_and_default_effort_into_the_model_config(monkeypatch):
    from app.llm import model_presets as P

    monkeypatch.setattr(P, "preset_has_api_key", lambda pid: True)
    monkeypatch.setattr(P, "resolve_api_key", lambda p: "k")
    monkeypatch.setattr(P, "resolve_api_base", lambda p: "https://x.example")
    res = await TenantDefaultResolver(preset_id="gpt-6-luna").resolve("t", "a", "tenant_default")
    assert res.primary.api_style == "responses" and res.primary.reasoning_effort == "low" and res.label == "preset:gpt-6-luna"
    chat = await TenantDefaultResolver(preset_id="gpt-5.4-nano").resolve("t", "a", "tenant_default")
    assert chat.primary.api_style == "chat" and chat.primary.reasoning_effort is None


def test_gpt6_is_a_reasoning_family_and_the_definition_accepts_an_effort():
    assert capabilities_for("azure/gpt-6-luna").reasoning is True and capabilities_for("azure/gpt-6-luna").temperature is False
    d = definition_from_dict(definition(params={"reasoning_effort": "medium"}))
    assert d.model.params.reasoning_effort == "medium"
    with pytest.raises(Exception):
        definition_from_dict(definition(params={"reasoning_effort": "extreme"}))
    assert "reasoning_effort" not in definition_from_dict(definition()).to_dict()["model"]["params"]  # unset: content hash of old versions unchanged


# --------------------------------------------------------------- conversions
def test_messages_become_responses_items_with_function_call_pairs():
    msgs = [{"role": "system", "content": "S"}, {"role": "user", "content": "U"},
            {"role": "assistant", "content": None, "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "lookup", "arguments": '{"k":"a"}'}}]},
            {"role": "tool", "tool_call_id": "c1", "content": '{"found":true}'}, {"role": "assistant", "content": "ok"}]
    assert R.to_input(msgs) == [{"role": "system", "content": "S"}, {"role": "user", "content": "U"},
                                {"type": "function_call", "call_id": "c1", "name": "lookup", "arguments": '{"k":"a"}'},
                                {"type": "function_call_output", "call_id": "c1", "output": '{"found":true}'}, {"role": "assistant", "content": "ok"}]
    assert R.to_tools(TOOLS) == [{"type": "function", "name": "lookup", "description": "d", "parameters": TOOLS[0]["function"]["parameters"]}]
    assert R.to_tool_choice(ModelRequest(messages=[], tool_choice=ToolChoice("tool", "lookup"))) == {"type": "function", "name": "lookup"}
    assert R.to_tool_choice(ModelRequest(messages=[], tool_choice=ToolChoice("required"))) == "required"


async def test_request_shape_effort_priority_and_dropped_params():
    c, sdk, _ = make([raw(out_message("hi"), reasoning=0), raw(out_message("hi"), reasoning=0), raw(out_message("hi"), reasoning=0)], luna("low"))
    base = dict(messages=[{"role": "user", "content": "U"}], tools=TOOLS, temperature=0, seed=7, max_tokens=900)
    await c.complete(ModelRequest(**base))                                  # the preset's effort
    await c.complete(ModelRequest(**base, reasoning_effort="high"))         # the run option wins
    await c.complete(ModelRequest(**base, reasoning_effort="none"))
    k0, k1, k2 = sdk.sent
    assert k0["reasoning"] == {"effort": "low"} and k1["reasoning"] == {"effort": "high"} and k2["reasoning"] == {"effort": "none"}
    assert k0["model"] == "gpt-6-luna" and k0["store"] is False and k0["include"] == ["reasoning.encrypted_content"]
    assert k0["max_output_tokens"] == 900 and "temperature" not in k0 and "seed" not in k0 and k0["tool_choice"] == "auto"
    assert k0["tools"][0]["name"] == "lookup"


async def test_no_effort_anywhere_sends_no_reasoning_block_and_dropped_params_are_reported():
    c, sdk, _ = make([raw(out_message("x"), reasoning=0)], luna(None))
    resp = await c.complete(ModelRequest(messages=[{"role": "user", "content": "U"}], temperature=0, seed=1))
    assert "reasoning" not in sdk.sent[0]
    assert any(d.startswith("temperature") for d in resp.dropped_params) and any(d.startswith("seed") for d in resp.dropped_params)


# ------------------------------------------------------------------ responses
async def test_function_call_with_reasoning_is_parsed_and_sent_back_verbatim_next_round():
    c, sdk, _ = make([raw(out_reasoning(), out_call(), inp=500, out=80, reasoning=40), raw(out_message("final"), inp=700, out=10, reasoning=3)], luna("medium"))
    r1 = await c.complete(ModelRequest(messages=[{"role": "user", "content": "U"}], tools=TOOLS))
    assert isinstance(r1, ModelResponse) and r1.finish_reason == "tool_calls" and [(t.id, t.name, t.arguments) for t in r1.tool_calls] == [("call_1", "lookup", '{"k":"a"}')]
    assert r1.usage.prompt_tokens == 500 and r1.usage.completion_tokens == 80 and r1.reasoning_tokens == 40
    assert [i["type"] for i in r1.provider_items] == ["reasoning", "function_call"]
    msgs = [{"role": "user", "content": "U"}, r1.assistant_message(), {"role": "tool", "tool_call_id": "call_1", "content": "{}"}]
    r2 = await c.complete(ModelRequest(messages=msgs, tools=TOOLS))
    sent = sdk.sent[1]["input"]
    assert [i.get("type") or i.get("role") for i in sent] == ["user", "reasoning", "function_call", "function_call_output"]
    assert sent[1]["encrypted_content"] == "ENC==" and sent[2]["id"] == "fc_1"  # the model's own items, unchanged
    assert r2.content == "final" and r2.tool_calls == [] and r2.finish_reason == "stop" and r2.provider_items is None


async def test_assistant_message_without_provider_items_is_rebuilt_from_tool_calls():
    msg = {"role": "assistant", "content": None, "tool_calls": [{"id": "c9", "type": "function", "function": {"name": "lookup", "arguments": "{}"}}]}
    assert R.to_input([msg]) == [{"type": "function_call", "call_id": "c9", "name": "lookup", "arguments": "{}"}]


async def test_truncated_response_is_reported_as_length():
    c, _, _ = make([raw(out_reasoning(), inp=10, out=900, status="incomplete", incomplete="max_output_tokens")], luna("high"))
    r = await c.complete(ModelRequest(messages=[], max_tokens=900))
    assert r.finish_reason == "length" and r.content is None and r.tool_calls == []


async def test_responses_client_class_forces_the_style_and_chat_style_is_unchanged():
    sdk = FakeSDK([raw(out_message("x"), reasoning=0)])
    c = OpenAIResponsesClient(ResolvedModel("x", luna(style="chat")), sdk_factory=lambda c_, t: sdk)
    await c.complete(ModelRequest(messages=[{"role": "user", "content": "U"}]))
    assert sdk.sent and "input" in sdk.sent[0]
    # a chat-style config still goes to chat completions
    class ChatSDK(FakeSDK):
        async def _chat(self, **kw):
            self.sent.append(kw)
            return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content="c", tool_calls=None), finish_reason="stop")], usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1), system_fingerprint=None)
    csdk = ChatSDK([])
    c2 = OpenAIChatClient(ResolvedModel("x", ModelConfig(model="azure/gpt-5.4-nano", api_key=KEY)), sdk_factory=lambda c_, t: csdk)
    out = await c2.complete(ModelRequest(messages=[{"role": "user", "content": "U"}], reasoning_effort="low"))
    assert out.content == "c" and "messages" in csdk.sent[0] and csdk.sent[0]["reasoning_effort"] == "low"


# ---------------------------------------------------------------------- retries
def test_retry_after_is_read_from_headers_then_from_the_message():
    assert retry_after_s(ApiError(429, headers={"retry-after": "12"})) == 12.0
    assert retry_after_s(ApiError(429, headers={"retry-after-ms": "1500"})) == 1.5
    assert retry_after_s(ApiError(429, "Please retry after 7 seconds.")) == 7.0
    assert retry_after_s(ApiError(429, "no hint")) is None
    assert retry_after_s(ValueError("x")) is None


async def test_429_waits_at_least_retry_after_and_backs_off_exponentially_without_it():
    c, sdk, sleeps = make([ApiError(429, headers={"retry-after": "5"}), ApiError(503), ApiError(429), raw(out_message("ok"), reasoning=0)], luna(),
                          attempts_per_model=4, backoff_s=1.0, rate_limit_backoff_s=1.0)
    r = await c.complete(ModelRequest(messages=[], timeout_s=300))
    assert r.content == "ok" and r.attempts == 4 and sleeps == [5.0, 2.0, 4.0] and r.retry_waits_s == [5.0, 2.0, 4.0]


async def test_a_rate_limit_waits_longer_than_other_errors_so_a_full_minute_can_pass():
    # Azure tokens-per-minute: one-second retries all hit the same full minute (evaluations lost cases with 429 x4).
    c, _, sleeps = make([ApiError(429), ApiError(429), ApiError(503), raw(out_message("ok"), reasoning=0)], luna(), attempts_per_model=4)
    r = await c.complete(ModelRequest(messages=[], timeout_s=300))
    assert r.content == "ok" and sleeps == [10.0, 20.0, 4.0]  # 429: 10 s x 2^n; 503: the normal 1 s x 2^n


async def test_wait_is_capped_and_retries_are_bounded_by_the_attempts():
    c, _, sleeps = make([ApiError(429, headers={"retry-after": "500"})] * 3, luna(), attempts_per_model=3, max_delay_s=30)
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[], timeout_s=1000))
    assert sleeps == [30.0, 30.0] and "3 attempt" in str(ei.value) and KEY not in str(ei.value)


async def test_it_gives_up_instead_of_sleeping_past_the_calls_own_deadline():
    c, sdk, sleeps = make([ApiError(429, headers={"retry-after": "50"}), raw(out_message("never"))], luna(), attempts_per_model=4)
    with pytest.raises(ModelError):
        await c.complete(ModelRequest(messages=[], timeout_s=20))  # a 50 s wait does not fit in 20 s
    assert sleeps == [] and len(sdk.sent) == 1


async def test_non_transient_errors_are_not_retried_and_keys_are_redacted():
    c, sdk, sleeps = make([ApiError(400, f"bad request {KEY}")], luna())
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[]))
    assert sleeps == [] and len(sdk.sent) == 1 and KEY not in str(ei.value)


# --------------------------------------------------------- evaluation option
def test_evaluation_settings_validate_and_apply_the_effort_override():
    from app.agent_builder.evaluation.runner import EvalSetupError, EvalSettings

    EvalSettings(reasoning_effort="medium").validate()
    with pytest.raises(EvalSetupError):
        EvalSettings(reasoning_effort="extreme").validate()
    from app.agent_builder.evaluation.cli import main

    with pytest.raises(SystemExit):
        main(["run", "--cases", "x", "--definition", "y", "--tenant", "t", "--reasoning-effort", "extreme"])
