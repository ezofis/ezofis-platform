"""Classification (POST /chat intent=classification) through EZOFIS Decide: tenant switch, threshold, LLM fallback, same contract.

Decide itself is faked (no network); the LLM is faked as in test_classification_endpoint.py.
"""
import json

import pytest

from app.classification_skills import decide_invoice
from app.config import get_settings
from app.integrations.decide import DecideResult, DecideUnavailable

TENANT = "11"
ENV = {"envType": "live", "tenantId": 11, "workflowId": 81, "repositoryId": 9, "instanceId": "INS-7f3a9c21"}
OCR = "Avenue Logistics INVOICE Invoice No 207018623801 Total USD 2,600.00"


def _settings(monkeypatch, *, tenants=TENANT, enabled=True):
    monkeypatch.setenv("DECIDE_ENABLED", "true" if enabled else "false")
    monkeypatch.setenv("DECIDE_API_KEY", "test-decide-key-not-real")
    monkeypatch.setenv("DECIDE_CLASSIFICATION_TENANTS", tenants)
    get_settings.cache_clear()


def _fake_decide(monkeypatch, outcome, seen=None):
    async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
        if seen is not None:
            seen.append({"state": state, "questions": questions, "tenant": tenant_id, "caller": caller})
        if isinstance(outcome, Exception):
            raise outcome
        return DecideResult(answers={"invoice": {"noul": outcome}}, model="typed-decisions", ms=40)
    monkeypatch.setattr(decide_invoice, "decide", fake)


def _fake_llm(monkeypatch, calls):
    async def fake_chat_completion(self, messages, **kwargs):
        calls.append(kwargs)
        return {"content": json.dumps({"label": "INVOICE", "confidence": 0.91, "reason": "LLM"}),
                "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}
    monkeypatch.setattr("app.llm.adapter.LLMAdapter.chat_completion", fake_chat_completion)


def _classify(client, tenant=TENANT):
    payload = {"ocr_text": OCR, "model": "OpenAI GPT-4.1", **ENV, "tenant_id": tenant}
    r = client.post("/chat", json={"session_id": "s-decide", "intent": "classification", "payload": payload})
    assert r.status_code == 200, r.text
    return r.json()


def test_invoice_is_decided_without_the_llm(client, monkeypatch):
    _settings(monkeypatch)
    seen, calls = [], []
    _fake_decide(monkeypatch, 0.93, seen)
    _fake_llm(monkeypatch, calls)

    body = _classify(client)
    result = body["classification_result"]
    assert calls == []
    assert result["Classification Status"] == "SUCCEEDED"
    assert result["classification"] == {"model": "EZOFIS Decide", "documentType": "INVOICE", "confidence": 0.93}
    assert result["ocr_text"] == OCR and result["ERROR CODE"] is None
    assert body["token_usage"]["total_tokens"] == 0
    assert seen[0]["state"]["attachment_text"] == OCR
    assert seen[0]["questions"] == {"invoice": {"type": "noul", "instructions": decide_invoice.INSTRUCTIONS}}
    assert seen[0]["caller"] == "classification" and seen[0]["tenant"] == TENANT


def test_low_score_is_not_an_invoice_same_failure_as_today(client, monkeypatch):
    _settings(monkeypatch)
    calls = []
    _fake_decide(monkeypatch, 0.08)
    _fake_llm(monkeypatch, calls)

    result = _classify(client)["classification_result"]
    assert calls == []
    assert result["Classification Status"] == "FAILED"
    assert result["classification"] == {"model": "EZOFIS Decide", "documentType": "OTHER", "confidence": 0.92}
    assert result["ERROR CODE"] == "No invoice detected in the document. Detected: OTHER."
    assert result["ocr_text"] == OCR


@pytest.mark.parametrize("score,label", [(0.556, "INVOICE"), (0.555, "OTHER")])
def test_threshold(client, monkeypatch, score, label):
    _settings(monkeypatch)
    _fake_decide(monkeypatch, score)
    _fake_llm(monkeypatch, [])
    assert _classify(client)["classification_result"]["classification"]["documentType"] == label


def test_decide_failure_falls_back_to_the_llm(client, monkeypatch):
    _settings(monkeypatch)
    calls = []
    _fake_decide(monkeypatch, DecideUnavailable("timeout", "slow"))
    _fake_llm(monkeypatch, calls)

    body = _classify(client)
    result = body["classification_result"]
    assert len(calls) == 1
    assert result["classification"] == {"model": "OpenAI GPT-4.1", "documentType": "INVOICE", "confidence": 0.91}
    assert body["token_usage"]["total_tokens"] == 15


def test_unexpected_error_in_decide_step_falls_back_to_the_llm(client, monkeypatch):
    _settings(monkeypatch)
    calls = []
    _fake_decide(monkeypatch, RuntimeError("bug"))
    _fake_llm(monkeypatch, calls)
    assert _classify(client)["classification_result"]["classification"]["model"] == "OpenAI GPT-4.1"
    assert len(calls) == 1


@pytest.mark.parametrize("tenants,enabled", [("", True), ("other-tenant", True), (TENANT, False)])
def test_other_tenants_and_switched_off_use_the_llm(client, monkeypatch, tenants, enabled):
    _settings(monkeypatch, tenants=tenants, enabled=enabled)
    seen, calls = [], []
    _fake_decide(monkeypatch, 0.93, seen)
    _fake_llm(monkeypatch, calls)
    assert _classify(client)["classification_result"]["classification"]["model"] == "OpenAI GPT-4.1"
    assert seen == [] and len(calls) == 1


def test_star_switches_on_every_tenant(client, monkeypatch):
    _settings(monkeypatch, tenants="*")
    calls = []
    _fake_decide(monkeypatch, 0.93)
    _fake_llm(monkeypatch, calls)
    assert _classify(client, tenant="any-tenant")["classification_result"]["classification"]["model"] == "EZOFIS Decide"
    assert calls == []
