"""EZOFIS Decide client (app/integrations/decide.py) against a fake server: no network."""
from __future__ import annotations

import json
import logging

import httpx
import pytest

from app import config
from app.integrations import decide as decide_mod
from app.integrations.decide import DecideInputError, DecideUnavailable, decide, is_enabled

KEY = "test-decide-key-not-real"
QUESTIONS = {"invoice": {"type": "noul", "instructions": "Is this an invoice?"}}


@pytest.fixture
def settings(monkeypatch):
    s = config._base_settings()
    monkeypatch.setattr(s, "decide_enabled", True, raising=False)
    monkeypatch.setattr(s, "decide_api_key", KEY, raising=False)
    monkeypatch.setattr(s, "decide_base_url", "http://127.0.0.1:9003", raising=False)
    monkeypatch.setattr(s, "decide_model", "typed-decisions", raising=False)
    monkeypatch.setattr(s, "decide_timeout_s", 5.0, raising=False)
    monkeypatch.setattr(s, "decide_max_field_chars", 300, raising=False)
    return s


def fake(answer=None, status=200, seen=None, raise_exc=None):
    def handler(request: httpx.Request) -> httpx.Response:
        if raise_exc:
            raise raise_exc
        if seen is not None:
            seen.append({"url": str(request.url), "auth": request.headers.get("authorization"), "body": json.loads(request.content)})
        body = answer if answer is not None else {"answers": {"invoice": {"noul": 0.93}}}
        return httpx.Response(status, json=body) if not isinstance(body, str) else httpx.Response(status, text=body)
    return httpx.MockTransport(handler)


async def test_sends_state_and_questions_and_reads_the_score(settings):
    seen: list = []
    result = await decide({"subject": "Invoice 77", "sender": "ap@example.com", "body": "", "attachment_text": "Total 10"}, QUESTIONS,
                          caller="test", transport=fake(seen=seen))
    assert result.score("invoice", "noul") == pytest.approx(0.93)
    assert result.score("invoice", "other") is None
    assert result.truncated == []
    req = seen[0]
    assert req["url"] == "http://127.0.0.1:9003/v1/systemone"
    assert req["auth"] == f"Bearer {KEY}"
    # empty fields are not sent; the model name comes from the settings
    assert req["body"] == {"model": "typed-decisions", "state": {"subject": "Invoice 77", "sender": "ap@example.com", "attachment_text": "Total 10"},
                           "questions": QUESTIONS}


async def test_long_text_is_cut_and_reported(settings):
    seen: list = []
    result = await decide({"attachment_text": "x" * 1000}, QUESTIONS, transport=fake(seen=seen))
    assert len(seen[0]["body"]["state"]["attachment_text"]) == 300
    assert result.truncated == ["attachment_text"]


async def test_off_means_unavailable_without_a_call(settings, monkeypatch):
    monkeypatch.setattr(settings, "decide_enabled", False)
    seen: list = []
    with pytest.raises(DecideUnavailable) as exc:
        await decide({"body": "hi"}, QUESTIONS, transport=fake(seen=seen))
    assert exc.value.reason == "off" and seen == []
    assert not is_enabled()


async def test_missing_key_means_not_configured(settings, monkeypatch):
    monkeypatch.setattr(settings, "decide_api_key", None)
    with pytest.raises(DecideUnavailable) as exc:
        await decide({"body": "hi"}, QUESTIONS, transport=fake())
    assert exc.value.reason == "not_configured"


@pytest.mark.parametrize("transport,reason", [
    (fake(status=500), "http_500"),
    (fake(status=401), "http_401"),
    (fake(answer="not json"), "bad_answer"),
    (fake(answer={"answers": {}}), "bad_answer"),
    (fake(answer={"answers": {"other_question": {"noul": 0.5}}}), "bad_answer"),
    (fake(raise_exc=httpx.ReadTimeout("slow")), "timeout"),
    (fake(raise_exc=httpx.ConnectError("down")), "unreachable"),
])
async def test_failures_are_unavailable(settings, transport, reason):
    with pytest.raises(DecideUnavailable) as exc:
        await decide({"body": "hi"}, QUESTIONS, transport=transport)
    assert exc.value.reason == reason


@pytest.mark.parametrize("state,questions", [
    ({}, QUESTIONS),
    ({"body": "   "}, QUESTIONS),
    ({"bad name": "x"}, QUESTIONS),
    ({"body": {"nested": 1}}, QUESTIONS),
    ({"body": "hi"}, {}),
    ({"body": "hi"}, {"invoice": {"type": "noul"}}),
    ({"body": "hi"}, {"invoice": {"instructions": "Is it?"}}),
    ({"body": "hi"}, {"1bad": {"type": "noul", "instructions": "x"}}),
])
async def test_wrong_requests_are_input_errors(settings, state, questions):
    with pytest.raises(DecideInputError):
        await decide(state, questions, transport=fake())


async def test_logs_never_hold_the_text_or_the_key(settings, caplog):
    caplog.set_level(logging.INFO, logger="orchestrator.decide")
    await decide({"body": "SECRET-CUSTOMER-TEXT"}, QUESTIONS, transport=fake())
    with pytest.raises(DecideUnavailable):
        await decide({"body": "SECRET-CUSTOMER-TEXT"}, QUESTIONS, transport=fake(status=500))
    for rec in caplog.records:
        dumped = json.dumps(rec.__dict__, default=str)
        assert "SECRET-CUSTOMER-TEXT" not in dumped and KEY not in dumped and "Is this an invoice" not in dumped


def test_loopback_ignores_proxy_settings():
    assert decide_mod._client("http://127.0.0.1:9003", 5, None)._trust_env is False
    assert decide_mod._client("https://decide.example.com", 5, None)._trust_env is True
