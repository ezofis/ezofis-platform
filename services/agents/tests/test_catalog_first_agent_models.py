"""Ramco OCR and Classification model choice: tenant catalog models (with fallbacks) before the agent's own model; reasoning-model call settings."""
import json

from app.llm.model_presets import is_reasoning_model

TENANT = "0e7c1f52-5a4b-4c8e-9a51-3f1d2b7c9e10"
OCR_TEXT = "Ramco Test Supplier\nInvoice Number: INV-1001\nInvoice Date: 2026-11-01\nTotal: 1180.00"


def _model_id(client, slug):
    models = client.get("/console/catalog/models").json()["models"]
    return next(row["id"] for row in models if row["slug"] == slug)


def _save_ramco_models(client, default, fallback=None, fallback2=None, agent_slug="ramco_ocr"):
    saved = client.put(
        "/console/catalog/tenant-agent-models",
        json={
            "tenant_id": TENANT,
            "agent_slug": agent_slug,
            "model_id": _model_id(client, default),
            "fallback_model_id": _model_id(client, fallback) if fallback else None,
            "fallback2_model_id": _model_id(client, fallback2) if fallback2 else None,
        },
    )
    assert saved.status_code == 200, saved.text


def _ok_answer():
    return {
        "content": json.dumps({"ocrResult": [{"name": "Invoice No", "value": "INV-1001", "type": "SHORT_TEXT"}], "tableResult": []}),
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }


def _post_ramco(client, session_id):
    return client.post(
        "/chat",
        json={
            "session_id": session_id,
            "intent": "ramco_ocr",
            "payload": {"tenant_id": TENANT, "ocr_text": OCR_TEXT},
        },
    )


def test_ramco_ocr_uses_tenant_catalog_model_before_ramco_ocr_model(client, monkeypatch):
    _save_ramco_models(client, "gpt-6-luna", "gpt-5.4-mini", "gpt-4.1-mini")
    captured = []

    async def fake_completion(self, messages, **kwargs):
        captured.append(kwargs.get("model"))
        return _ok_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_ramco(client, "s-ramco-catalog-model")
    assert response.status_code == 200, response.text
    assert captured == ["azure/gpt-6-luna"]


def test_ramco_ocr_tries_catalog_fallbacks_in_order(client, monkeypatch):
    _save_ramco_models(client, "gpt-6-luna", "gpt-5.4-mini", "gpt-4.1-mini")
    captured = []

    async def fake_completion(self, messages, **kwargs):
        model = kwargs.get("model")
        captured.append(model)
        if model != "azure/gpt-4.1-mini":
            raise RuntimeError("deployment unavailable")
        return _ok_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_ramco(client, "s-ramco-catalog-fallbacks")
    assert response.status_code == 200, response.text
    assert captured == ["azure/gpt-6-luna", "azure/gpt-5.4-mini", "azure/gpt-4.1-mini"]


def test_ramco_ocr_without_catalog_model_uses_ramco_ocr_model(client, monkeypatch):
    captured = []

    async def fake_completion(self, messages, **kwargs):
        captured.append(kwargs.get("model"))
        return _ok_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_ramco(client, "s-ramco-env-model")
    assert response.status_code == 200, response.text
    assert captured and captured[0] == "azure/gpt-5-nano"  # config default for RAMCO_OCR_MODEL


def _classification_answer():
    return {
        "content": json.dumps({"label": "INVOICE", "confidence": 0.9, "reason": "An invoice with a total."}),
        "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
    }


def _post_classification(client, session_id):
    return client.post(
        "/chat",
        json={
            "session_id": session_id,
            "intent": "classification",
            "payload": {"tenant_id": TENANT, "ocr_text": OCR_TEXT},
        },
    )


def test_classification_uses_tenant_catalog_model_before_classification_model(client, monkeypatch):
    _save_ramco_models(client, "gpt-6-luna", "gpt-5.4-mini", "gpt-4.1-mini", agent_slug="classification")
    captured = []

    async def fake_completion(self, messages, **kwargs):
        captured.append(kwargs.get("model"))
        return _classification_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_classification(client, "s-classification-catalog-model")
    assert response.status_code == 200, response.text
    assert captured == ["azure/gpt-6-luna"]


def test_classification_tries_catalog_fallbacks_in_order(client, monkeypatch):
    _save_ramco_models(client, "gpt-6-luna", "gpt-5.4-mini", "gpt-4.1-mini", agent_slug="classification")
    captured = []

    async def fake_completion(self, messages, **kwargs):
        model = kwargs.get("model")
        captured.append(model)
        if model != "azure/gpt-4.1-mini":
            raise RuntimeError("deployment unavailable")
        return _classification_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_classification(client, "s-classification-catalog-fallbacks")
    assert response.status_code == 200, response.text
    assert captured == ["azure/gpt-6-luna", "azure/gpt-5.4-mini", "azure/gpt-4.1-mini"]


def test_classification_without_catalog_model_uses_classification_model(client, monkeypatch):
    captured = []

    async def fake_completion(self, messages, **kwargs):
        captured.append(kwargs.get("model"))
        return _classification_answer()

    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_completion)

    response = _post_classification(client, "s-classification-env-model")
    assert response.status_code == 200, response.text
    assert captured and captured[0] == "azure/gpt-5-nano"  # config default for CLASSIFICATION_MODEL


def test_is_reasoning_model():
    assert is_reasoning_model("azure/gpt-6-luna")
    assert is_reasoning_model("azure/gpt-5.4-mini")
    assert is_reasoning_model("openai/gpt-5-nano")
    assert not is_reasoning_model("azure/gpt-4.1-mini")
    assert not is_reasoning_model("openai/qwen3.5-9b")
    assert not is_reasoning_model("")
    assert not is_reasoning_model(None)


async def _captured_call_kwargs(monkeypatch, model):
    from app.config import Settings
    from app.llm.adapter import LLMAdapter

    captured = {}

    async def fake_acompletion(**kwargs):
        captured.update(kwargs)

        class _Choice:
            class message:
                content = "ok"

        class _Response:
            choices = [_Choice()]
            usage = None

        return _Response()

    monkeypatch.setattr("litellm.acompletion", fake_acompletion)
    adapter = LLMAdapter(Settings())
    adapter.configure(model=model, api_base="https://example/v1")
    await adapter.chat_completion([{"role": "user", "content": "hi"}], max_completion_tokens=2000, reasoning_effort="low")
    return captured


async def test_llm_adapter_gpt6_luna_gets_reasoning_settings(monkeypatch):
    captured = await _captured_call_kwargs(monkeypatch, "azure/gpt-6-luna")
    assert captured["max_completion_tokens"] == 2000
    assert captured["reasoning_effort"] == "low"
    assert "max_tokens" not in captured


async def test_llm_adapter_non_reasoning_model_keeps_max_tokens(monkeypatch):
    captured = await _captured_call_kwargs(monkeypatch, "azure/gpt-4.1-mini")
    assert captured["max_tokens"] == 2000
    assert "max_completion_tokens" not in captured
    assert "reasoning_effort" not in captured
