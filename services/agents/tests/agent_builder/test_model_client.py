"""OpenAI client and resolver tests. The SDK is replaced by a fake: nothing here calls a model."""
import asyncio
from types import SimpleNamespace

import pytest

from app.agent_builder.runner import (
    ModelConfig,
    ModelError,
    ModelRequest,
    ModelResolutionError,
    OpenAIChatClient,
    ResolvedModel,
    TenantDefaultResolver,
    ToolChoice,
)
from app.agent_builder.runner.model import capabilities_for

KEY = "sk-very-secret-key-1"
TOOLS = [{"type": "function", "function": {"name": "submit_output", "description": "d", "parameters": {"type": "object"}}}]


class APIError(Exception):
    def __init__(self, status, msg="boom"):
        super().__init__(msg)
        self.status_code = status


def raw(content=None, calls=(), pt=10, ct=5):
    tcs = [SimpleNamespace(id=f"c{i}", function=SimpleNamespace(name=n, arguments=a)) for i, (n, a) in enumerate(calls)]
    return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=content, tool_calls=tcs or None), finish_reason="tool_calls" if tcs else "stop")],
                           usage=SimpleNamespace(prompt_tokens=pt, completion_tokens=ct), system_fingerprint="fp_1")


class FakeSDK:
    """Per-model scripted behaviour: a list of results/exceptions, consumed in order."""

    def __init__(self, plan):
        self.plan = plan
        self.sent = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **kw):
        self.sent.append(kw)
        r = self.plan.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def client(plans: dict, models, **kw):
    sdks = {}

    def factory(cfg, timeout):
        sdks.setdefault(cfg.model, FakeSDK(plans[cfg.model]))
        return sdks[cfg.model]

    resolved = ResolvedModel("x", models[0], models[1:])

    async def nosleep(_):
        return None

    return OpenAIChatClient(resolved, sdk_factory=factory, sleep=nosleep, **kw), sdks


def cfg(model, key=KEY):
    return ModelConfig(model=model, api_base="https://example.invalid", api_key=key)


async def test_tool_call_parsed_and_usage_returned():
    c, sdks = client({"azure/gpt-4.1": [raw(calls=[("submit_output", '{"output": {}}')], pt=120, ct=30)]}, [cfg("azure/gpt-4.1")])
    r = await c.complete(ModelRequest(messages=[{"role": "user", "content": "hi"}], tools=TOOLS, temperature=0.3, seed=9, max_tokens=500))
    assert [(t.name, t.arguments) for t in r.tool_calls] == [("submit_output", '{"output": {}}')]
    assert (r.usage.prompt_tokens, r.usage.completion_tokens, r.usage.total) == (120, 30, 150) and r.model == "azure/gpt-4.1" and r.system_fingerprint == "fp_1"
    sent = sdks["azure/gpt-4.1"].sent[0]
    assert sent["model"] == "gpt-4.1" and sent["temperature"] == 0.3 and sent["seed"] == 9 and sent["max_tokens"] == 500 and sent["tool_choice"] == "auto"
    assert r.assistant_message()["tool_calls"][0]["function"]["name"] == "submit_output"


async def test_reasoning_model_drops_temperature_and_uses_max_completion_tokens():
    c, sdks = client({"azure/gpt-5.4-nano": [raw("ok")]}, [cfg("azure/gpt-5.4-nano")])
    r = await c.complete(ModelRequest(messages=[], temperature=0.0, seed=1, max_tokens=8000))
    sent = sdks["azure/gpt-5.4-nano"].sent[0]
    assert "temperature" not in sent and sent["seed"] == 1 and sent["max_completion_tokens"] == 8000 and "max_tokens" not in sent
    assert r.dropped_params == ["temperature (not accepted by this model family)"]


async def test_forced_tool_choice():
    c, sdks = client({"azure/gpt-4.1": [raw(calls=[("submit_output", "{}")])]}, [cfg("azure/gpt-4.1")])
    await c.complete(ModelRequest(messages=[], tools=TOOLS, tool_choice=ToolChoice("tool", "submit_output")))
    assert sdks["azure/gpt-4.1"].sent[0]["tool_choice"] == {"type": "function", "function": {"name": "submit_output"}}


async def test_transient_error_is_retried_then_succeeds():
    c, sdks = client({"azure/gpt-4.1": [APIError(429), APIError(503), raw("done")]}, [cfg("azure/gpt-4.1")], attempts_per_model=3)
    r = await c.complete(ModelRequest(messages=[]))
    assert r.content == "done" and r.attempts == 3 and r.fell_back is False


async def test_non_retryable_error_moves_to_fallback_and_records_it():
    c, sdks = client({"azure/gpt-5.4-nano": [APIError(400, "unsupported")], "azure/gpt-4.1-mini": [raw("from fallback")]},
                     [cfg("azure/gpt-5.4-nano"), cfg("azure/gpt-4.1-mini", "k2-secret-key")])
    r = await c.complete(ModelRequest(messages=[]))
    assert r.content == "from fallback" and r.fell_back is True and r.model == "azure/gpt-4.1-mini"
    assert len(sdks["azure/gpt-5.4-nano"].sent) == 1  # a 400 is not retried on the same model
    assert r.skipped == [{"model": "gpt-5.4-nano", "error": "APIError(400)", "attempts": 1}]


async def test_fallback_is_logged_once_with_the_reason_and_no_key(caplog):
    plans = {"openai/first": [APIError(404, f"bad {KEY}"), APIError(404, f"bad {KEY}")], "azure/gpt-4.1": [raw("a"), raw("b")]}
    c, _ = client(plans, [cfg("openai/first"), cfg("azure/gpt-4.1")])
    with caplog.at_level("WARNING", logger="orchestrator.agent_builder"):
        await c.complete(ModelRequest(messages=[]))
        await c.complete(ModelRequest(messages=[]))
    rows = [x for x in caplog.records if x.getMessage() == "agent_builder_model_fell_back"]
    assert len(rows) == 1 and rows[0].model == "first" and rows[0].model_used == "gpt-4.1"
    assert rows[0].skipped[0]["error"] == "APIError(404)" and KEY not in str(rows[0].__dict__)


async def test_no_fallback_reports_nothing_skipped():
    c, _ = client({"azure/gpt-4.1": [APIError(503), raw("ok")]}, [cfg("azure/gpt-4.1")])
    assert (await c.complete(ModelRequest(messages=[]))).skipped == []  # a retry on the same model is not a fallback


async def test_exhaustion_raises_model_error_without_leaking_keys():
    c, _ = client({"azure/gpt-4.1": [APIError(500, f"bad key {KEY}"), APIError(500, f"bad key {KEY}")]}, [cfg("azure/gpt-4.1")], attempts_per_model=2)
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[]))
    assert KEY not in str(ei.value) and "2 attempt" in str(ei.value)


async def test_timeout_is_enforced_per_call():
    class Slow(FakeSDK):
        async def _create(self, **kw):
            await asyncio.sleep(5)

    resolved = ResolvedModel("x", cfg("azure/gpt-4.1"))
    c = OpenAIChatClient(resolved, sdk_factory=lambda cfg_, t: Slow([]), attempts_per_model=1)
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[], timeout_s=0.05))
    assert ei.value.retryable is True


async def test_model_without_tool_support_is_a_clear_error():
    c, _ = client({"openai/qwen2.5-7b": []}, [cfg("openai/qwen2.5-7b")])
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[], tools=TOOLS))
    assert "tool calling" in str(ei.value)


def test_capabilities_by_family():
    assert capabilities_for("azure/gpt-5.4-nano").temperature is False and capabilities_for("azure/gpt-5.4-nano").reasoning
    c41 = capabilities_for("azure/gpt-4.1-mini")
    assert c41.temperature and c41.seed and c41.tools and not c41.reasoning
    assert capabilities_for("openai/qwen2.5-7b").tools is False
    q35 = capabilities_for("openai/qwen3.5-9b")
    assert q35.tools and q35.temperature and not q35.reasoning
    q4 = capabilities_for("openrouter/qwen/qwen4-35b-a3b")
    assert q4.tools and q4.temperature and not q4.reasoning


def test_config_repr_hides_key():
    assert KEY not in repr(cfg("azure/gpt-4.1")) and KEY not in repr(ResolvedModel("x", cfg("azure/gpt-4.1"), [cfg("m", "other-secret-key")]))


# ------------------------------------------------------------------ resolver
async def test_byo_without_a_configured_default_fails():
    with pytest.raises(ModelResolutionError) as ei:
        await TenantDefaultResolver().resolve("t", "a", "tenant_byo")
    assert "no default model" in str(ei.value)


async def test_resolver_requires_explicit_preset_or_catalog():
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver().resolve("t", "a", "tenant_default")  # never silently use the console default
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver().resolve("t", "a", "something-else")


async def test_resolver_preset_through_existing_mechanism(monkeypatch):
    monkeypatch.setenv("AZURE_SOUTH_INDIA_API_KEY", "preset-secret-key")
    from app.config import get_settings

    get_settings.cache_clear()
    try:
        r = await TenantDefaultResolver(preset_id="gpt-4.1-mini").resolve("t", "a", "tenant_default")
    finally:
        get_settings.cache_clear()
    assert r.label == "preset:gpt-4.1-mini" and r.primary.model == "azure/gpt-4.1-mini" and r.primary.api_key == "preset-secret-key"
    assert "preset-secret-key" not in repr(r)
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver(preset_id="no-such-preset").resolve("t", "a", "tenant_default")


async def test_resolver_tenant_default_via_catalog(monkeypatch):
    seen = {}

    async def fake_apply(catalog, tenant_id, agent_slug):
        seen.update(tenant=tenant_id, slug=agent_slug)
        return {"default_slug": "gpt-5.4-nano", "overrides": {"model": "azure/gpt-5.4-nano", "api_base": "https://x", "api_key": "k1-secret", "api_version": "v"},
                "fallback_chain": [{"model": "azure/gpt-4.1-mini", "api_base": "https://y", "api_key": "k2-secret", "api_version": "v"}]}

    import app.catalog.tenant_llm as tl

    monkeypatch.setattr(tl, "apply_tenant_agent_llm", fake_apply)
    r = await TenantDefaultResolver(catalog=object()).resolve("tenant-9", "toy", "tenant_default")
    assert seen == {"tenant": "tenant-9", "slug": "agent-builder"}
    assert r.label == "tenant_default:gpt-5.4-nano" and [f.model for f in r.fallbacks] == ["azure/gpt-4.1-mini"]

    async def none(*a):
        return {"overrides": None, "fallback_chain": []}

    monkeypatch.setattr(tl, "apply_tenant_agent_llm", none)
    with pytest.raises(ModelResolutionError):
        await TenantDefaultResolver(catalog=object()).resolve("t", "a", "tenant_default")


# ---- the failure names every model tried (a fallback's 404 must not hide the primary's failure)
MISSING = "Error code: 404 - {'error': {'code': 'DeploymentNotFound', 'message': 'The API deployment for this resource does not exist.'}}"


async def test_chain_failure_names_each_model_and_flags_a_missing_deployment():
    c, sdks = client(
        {"azure/gpt-6-luna": [APIError(429)] * 4, "azure/gpt-5-nano": [APIError(404, MISSING)]},
        [cfg("azure/gpt-6-luna"), cfg("azure/gpt-5-nano", "k2-secret-key")],
    )
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[]))
    e = ei.value
    assert e.kind == "model_deployment_missing" and "5 attempt" in str(e)
    assert "gpt-6-luna: APIError(429) x4" in str(e) and "gpt-5-nano: APIError(404) DeploymentNotFound" in str(e)
    assert [(t["model"], t["attempts"]) for t in e.tried] == [("gpt-6-luna", 4), ("gpt-5-nano", 1)]
    assert len(sdks["azure/gpt-5-nano"].sent) == 1  # 404 is never retried
    assert "k2-secret-key" not in str(e) and KEY not in str(e)


async def test_plain_failure_keeps_the_generic_kind_and_lists_the_model():
    c, _ = client({"azure/gpt-4.1": [APIError(500), APIError(500)]}, [cfg("azure/gpt-4.1")], attempts_per_model=2)
    with pytest.raises(ModelError) as ei:
        await c.complete(ModelRequest(messages=[]))
    assert ei.value.kind == "model_error" and "gpt-4.1: APIError(500) x2" in str(ei.value)


async def test_missing_deployment_on_the_primary_still_falls_back_and_logs_an_error(caplog):
    c, _ = client({"azure/gpt-6-luna": [APIError(404, MISSING)], "azure/gpt-5.4-nano": [raw("ok")]},
                  [cfg("azure/gpt-6-luna"), cfg("azure/gpt-5.4-nano")])
    with caplog.at_level("ERROR", logger="orchestrator.agent_builder"):
        r = await c.complete(ModelRequest(messages=[]))
    assert r.content == "ok" and r.fell_back is True
    assert any(rec.message == "agent_builder_model_deployment_missing" and rec.model == "gpt-6-luna" for rec in caplog.records)


# ---- request size numbers (numbers only) and the 429 warning
async def test_request_stats_are_numbers_only_and_flag_a_missing_cap():
    from app.agent_builder.runner.model import request_stats

    st = request_stats(ModelRequest(messages=[{"role": "user", "content": "x" * 400}], tools=TOOLS, max_tokens=None, reasoning_effort="none"))
    assert st["n_messages"] == 1 and st["tools"] == 1 and st["max_output_tokens"] is None and st["reasoning_effort"] == "none"
    assert st["input_chars"] > 400 and st["input_tokens_estimate"] == st["input_chars"] // 4
    assert "x" * 50 not in str(st)  # no content
    assert request_stats(ModelRequest(messages=[], max_tokens=8000))["max_output_tokens"] == 8000


async def test_a_429_is_logged_with_the_request_size(caplog):
    c, _ = client({"azure/gpt-6-luna": [APIError(429)] * 2}, [cfg("azure/gpt-6-luna")], attempts_per_model=2)
    with caplog.at_level("WARNING", logger="orchestrator.agent_builder"), pytest.raises(ModelError):
        await c.complete(ModelRequest(messages=[{"role": "user", "content": "hello"}], max_tokens=12000))
    recs = [r for r in caplog.records if r.message == "agent_builder_model_rate_limited"]
    assert len(recs) == 2 and recs[0].model == "gpt-6-luna" and recs[0].max_output_tokens == 12000 and recs[0].n_messages == 1
