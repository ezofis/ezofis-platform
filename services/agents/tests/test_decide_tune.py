"""Custom email category tuning (app/integrations/decide_tune.py) and POST /internal/decide/tune. The LLM and Decide are faked."""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config, decide_api
from app.integrations import decide_tune
from app.integrations.decide import DecideResult, DecideUnavailable

GATEWAY_KEY = "gateway-key-for-tests-0123456789"


class FakeLlm:
    """Writes 'delay' examples and look-alikes; never a real model."""

    def __init__(self, content: str | None = None):
        self.calls = 0
        self._content = content

    async def chat_completion(self, messages, **_):
        self.calls += 1
        if self._content is not None:
            return {"content": self._content}
        positives = [{"subject": f"Order {i} not arrived", "body": f"DELAY: my order {i} has still not arrived."} for i in range(6)]
        negatives = [{"subject": f"Order {i} delivered", "body": f"Thanks, order {i} arrived today."} for i in range(4)]
        return {"content": json.dumps({"positives": positives, "negatives": negatives,
                                       "wordings": ["Is the sender saying an order has not arrived?"], "kinds": []})}


def _fake_decide(monkeypatch):
    """Scores 0.9 for emails that say DELAY, 0.1 otherwise, for every question (exclusions stay low)."""
    async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
        yes = "DELAY" in str(state.get("body", ""))
        answers = {q: {"noul": (0.9 if yes and i < len(questions) - len(decide_tune.EXCLUSION_BANK) else 0.1)}
                   for i, q in enumerate(questions)}
        return DecideResult(answers=answers, model="typed-decisions", ms=1)
    monkeypatch.setattr(decide_tune, "decide", fake)


def test_threshold_and_auc_helpers():
    assert decide_tune.auc([0.9, 0.8], [0.1, 0.2]) == 1.0
    t, missed, fa = decide_tune.best_threshold([0.9, 0.8], [0.1, 0.2])
    assert 0.2 < t <= 0.8 and missed == 0 and fa == 0


def test_candidate_wordings_fit_in_one_decide_call():
    qs = decide_tune.candidate_wordings("Delivery delay", "A customer says the order has not arrived.", [f"Q{i}?" for i in range(30)])
    assert len(qs) + len(decide_tune.EXCLUSION_BANK) <= decide_tune.MAX_QUESTIONS


@pytest.mark.asyncio
async def test_tune_picks_a_question_that_separates_and_a_threshold(monkeypatch):
    _fake_decide(monkeypatch)
    out = await decide_tune.tune(FakeLlm(), "Delivery delay", "A customer says their order has not arrived yet.")
    assert out["question"]
    assert 0.1 < out["threshold"] <= 0.9
    assert out["report"]["missed"] == 0 and out["report"]["false_alarms_after"] == 0


@pytest.mark.asyncio
async def test_tune_fails_clearly_without_examples(monkeypatch):
    _fake_decide(monkeypatch)
    with pytest.raises(decide_tune.TuneError):
        await decide_tune.tune(FakeLlm(content="not json"), "Delivery delay", "A customer says their order has not arrived yet.")


@pytest.mark.asyncio
async def test_tune_fails_clearly_when_decide_is_off(monkeypatch):
    async def off(*_, **__):
        raise DecideUnavailable("off", "Decide is switched off")
    monkeypatch.setattr(decide_tune, "decide", off)
    with pytest.raises(decide_tune.TuneError):
        await decide_tune.tune(FakeLlm(), "Delivery delay", "A customer says their order has not arrived yet.")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(decide_api.router)
    app.state.llm_adapter = FakeLlm()
    return TestClient(app)


def test_tune_endpoint_needs_the_key(client):
    r = client.post("/internal/decide/tune", json={"label": "Delay", "description": "An order that has not arrived."})
    assert r.status_code == 401


def test_tune_endpoint_returns_the_tuned_category(client, monkeypatch):
    _fake_decide(monkeypatch)
    r = client.post("/internal/decide/tune", headers={"X-Gateway-Key": GATEWAY_KEY},
                    json={"label": "Delivery delay", "description": "A customer says their order has not arrived yet."})
    assert r.status_code == 200
    body = r.json()
    assert body["question"] and "threshold" in body and isinstance(body["excludes"], list)
