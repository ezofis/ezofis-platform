"""Agent Builder sends Qwen 3.5's thinking-off setting, as LLMAdapter does. The SDK is a fake: nothing here calls a model."""
from types import SimpleNamespace

from app.agent_builder.runner import (
    ModelConfig,
    ModelRequest,
    OpenAIChatClient,
    ResolvedModel,
)
from app.agent_builder.runner.openai_client import OpenAIResponsesClient

THINKING_OFF = {"chat_template_kwargs": {"enable_thinking": False}}


def _raw():
    msg = SimpleNamespace(content="ok", tool_calls=None)
    return SimpleNamespace(choices=[SimpleNamespace(message=msg, finish_reason="stop")],
                           usage=SimpleNamespace(prompt_tokens=1, completion_tokens=1), system_fingerprint=None)


class _FakeSDK:
    def __init__(self):
        self.sent = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **kw):
        self.sent.append(kw)
        return _raw()


async def _sent_for(model: str) -> dict:
    sdk = _FakeSDK()
    cfg = ModelConfig(model=model, api_base="http://127.0.0.1:9001/v1", api_key="test-key")
    client = OpenAIChatClient(ResolvedModel("x", cfg, []), sdk_factory=lambda c, t: sdk)
    await client.complete(ModelRequest(messages=[{"role": "user", "content": "hi"}]))
    return sdk.sent[0]


async def test_qwen35_chat_call_sends_thinking_off():
    sent = await _sent_for("openai/qwen3.5-27b")
    assert sent["model"] == "qwen3.5-27b"
    assert sent["extra_body"] == THINKING_OFF


async def test_gpt_chat_call_sends_no_extra_body():
    assert "extra_body" not in await _sent_for("azure/gpt-4.1-mini")


def test_each_call_gets_its_own_copy():
    cfg = ModelConfig(model="qwen3.5-9b", api_base="http://127.0.0.1:9002/v1", api_key="test-key")
    client = OpenAIChatClient(ResolvedModel("x", cfg, []), sdk_factory=lambda c, t: None)
    req = ModelRequest(messages=[{"role": "user", "content": "hi"}])
    first, _ = client._kwargs(cfg, req)
    first["extra_body"]["chat_template_kwargs"]["enable_thinking"] = True
    second, _ = client._kwargs(cfg, req)
    assert second["extra_body"] == THINKING_OFF


def test_responses_style_is_left_alone():
    cfg = ModelConfig(model="qwen3.5-9b", api_base="http://127.0.0.1:9001/v1", api_key="test-key")
    client = OpenAIResponsesClient(ResolvedModel("x", cfg, []), sdk_factory=lambda c, t: None)
    style, kw, _ = client._build(cfg, ModelRequest(messages=[{"role": "user", "content": "hi"}]))
    assert style == "responses" and "extra_body" not in kw
