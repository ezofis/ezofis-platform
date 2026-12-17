"""POST /internal/decide (app/decide_api.py): key check, status codes, error shape. The Decide call itself is faked."""
from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config, decide_api
from app.integrations.decide import DecideInputError, DecideResult, DecideUnavailable

GATEWAY_KEY = "gateway-key-for-tests-0123456789"
BODY = {"state": {"subject": "Invoice 77"}, "questions": {"invoice": {"type": "noul", "instructions": "Is this an invoice?"}}, "caller": "email_type"}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(decide_api.router)
    return TestClient(app)


def _fake(monkeypatch, outcome, seen=None):
    async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
        if seen is not None:
            seen.append({"tenant": tenant_id, "caller": caller})
        if isinstance(outcome, Exception):
            raise outcome
        return outcome
    monkeypatch.setattr(decide_api, "decide", fake)


def test_answers_with_the_scores(client, monkeypatch):
    seen: list = []
    _fake(monkeypatch, DecideResult(answers={"invoice": {"noul": 0.93}}, model="typed-decisions", ms=12), seen)
    r = client.post("/internal/decide", json=BODY, headers={"X-Gateway-Key": GATEWAY_KEY, "X-Tenant-Id": "tenant-a"})
    assert r.status_code == 200
    assert r.json() == {"answers": {"invoice": {"noul": 0.93}}, "model": "typed-decisions", "ms": 12, "truncated": []}
    assert seen == [{"tenant": "tenant-a", "caller": "api:email_type"}]


def test_needs_the_gateway_key(client, monkeypatch):
    _fake(monkeypatch, DecideResult(answers={}, model="m", ms=0))
    assert client.post("/internal/decide", json=BODY).status_code == 401
    assert client.post("/internal/decide", json=BODY, headers={"X-Gateway-Key": "wrong"}).status_code == 401


def test_hidden_when_no_gateway_key_is_set(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", None, raising=False)
    app = FastAPI()
    app.include_router(decide_api.router)
    assert TestClient(app).post("/internal/decide", json=BODY, headers={"X-Gateway-Key": "anything"}).status_code == 404


@pytest.mark.parametrize("exc,status,code", [
    (DecideUnavailable("off", "off"), 503, "decide_off"),
    (DecideUnavailable("not_configured", "no key"), 503, "decide_not_configured"),
    (DecideUnavailable("timeout", "slow"), 502, "decide_timeout"),
    (DecideUnavailable("http_500", "boom"), 502, "decide_http_500"),
    (DecideInputError("questions must be an object"), 400, "bad_request"),
])
def test_errors(client, monkeypatch, exc, status, code):
    _fake(monkeypatch, exc)
    r = client.post("/internal/decide", json=BODY, headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == status
    assert r.json()["error"] == code


def test_body_must_have_state_and_questions(client):
    r = client.post("/internal/decide", json={"state": {"body": "x"}}, headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == 422
