"""Document classification (app/integrations/decide_documents.py), its endpoint and document tuning. Decide and the LLM are faked."""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config, decide_api
from app.integrations import decide_documents, decide_tune
from app.integrations.decide import DecideInputError, DecideResult, DecideUnavailable

GATEWAY_KEY = "gateway-key-for-tests-0123456789"
INVOICE = {"id": "invoice", "label": "Invoice"}
LEASE = {"id": "custom:lease", "label": "Lease", "description": "A rental agreement.", "threshold": 0.6}


@pytest.fixture
def decide_with(monkeypatch):
    """Fake Decide with fixed scores per question name; returns the calls it got."""
    def install(scores):
        calls: list = []

        async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
            calls.append((dict(state), dict(questions), tenant_id))
            if isinstance(scores, Exception):
                raise scores
            return DecideResult(answers={q: {"noul": scores[q]} for q in questions if q in scores}, model="m", ms=1)
        monkeypatch.setattr(decide_documents, "decide", fake)
        return calls
    return install


@pytest.mark.parametrize("scores,outcome,reason,category", [
    ({"c0": 0.93, "c1": 0.1}, "matched", "matched", "invoice"),
    ({"c0": 0.1, "c1": 0.8}, "matched", "matched", "custom:lease"),
    ({"c0": 0.1, "c1": 0.2}, "other", "no_match", None),
    ({"c0": 0.1, "c1": 0.55}, "unsure", "near_miss", None),
    ({"c0": 0.9, "c1": 0.91}, "unsure", "tie", None),
    ({"c0": 0.1}, "unsure", "no_score", None),
])
async def test_outcomes(decide_with, scores, outcome, reason, category):
    decide_with(scores)
    out = await decide_documents.classify([INVOICE, LEASE], document_text="some text")
    assert (out["outcome"], out["reason"]) == (outcome, reason)
    assert (out["category"] or {}).get("id") == category


async def test_an_exclusion_rules_a_category_out(decide_with):
    decide_with({"c0": 0.95, "c0x0": 0.7})
    out = await decide_documents.classify([{**LEASE, "excludes": [{"question": "Is this an invoice?", "threshold": 0.6}]}], document_text="x")
    assert out["outcome"] == "other"


async def test_no_text_is_unsure_and_decide_is_not_asked(decide_with):
    calls = decide_with({"c0": 0.9})
    out = await decide_documents.classify([INVOICE], document_text="  ", form_fields=[{"label": "Name", "value": ""}])
    assert (out["outcome"], out["reason"]) == ("unsure", "no_text")
    assert calls == []


async def test_form_fields_are_sent_as_lines_with_the_tenant(decide_with):
    calls = decide_with({"c0": 0.9})
    await decide_documents.classify([INVOICE], form_fields=[{"label": "Type", "value": "Refund"}, {"label": "Count", "value": 0},
                                                            {"label": "Empty", "value": None}], tenant_id="t1")
    assert calls[0][0] == {"form_fields": "Type: Refund\nCount: 0"}
    assert calls[0][2] == "t1"


async def test_many_questions_are_split_into_calls_decide_accepts(decide_with):
    calls = decide_with({"c19": 0.9})
    excludes = [{"question": f"E{i}?"} for i in range(3)]
    cats = [{"id": f"k{i}", "label": f"Kind {i}", "excludes": excludes} for i in range(20)]
    out = await decide_documents.classify(cats, document_text="x")
    assert all(len(c[1]) <= 20 for c in calls)
    assert sum(len(c[1]) for c in calls) == 80
    assert out["category"]["id"] == "k19"


@pytest.mark.parametrize("cats", [[], [INVOICE, INVOICE], [{"id": "", "label": "x"}], [{**LEASE, "threshold": 2}]])
async def test_wrong_categories_are_refused(cats):
    with pytest.raises(DecideInputError):
        await decide_documents.classify(cats, document_text="x")


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(decide_api.router)
    return TestClient(app)


def test_endpoint(client, decide_with):
    decide_with({"c0": 0.93})
    body = {"categories": [INVOICE], "document_text": "INVOICE 1"}
    assert client.post("/internal/decide/classify", json=body).status_code == 401
    r = client.post("/internal/decide/classify", json=body, headers={"X-Gateway-Key": GATEWAY_KEY})
    assert r.status_code == 200
    assert r.json()["category"] == {"id": "invoice", "label": "Invoice"}


@pytest.mark.parametrize("reason,status", [("off", 503), ("timeout", 502)])
def test_endpoint_when_decide_cannot_answer(client, decide_with, reason, status):
    decide_with(DecideUnavailable(reason, "no"))
    r = client.post("/internal/decide/classify", json={"categories": [INVOICE], "document_text": "x"}, headers={"X-Gateway-Key": GATEWAY_KEY})
    assert (r.status_code, r.json()["error"]) == (status, f"decide_{reason}")


async def test_tuning_a_document_category_scores_sample_documents(monkeypatch):
    states: list = []

    async def fake(state, questions, *, tenant_id=None, caller="unknown", transport=None):
        states.append((state, caller))
        yes = "LEASE" in state["document_text"]
        n = len(questions) - len(decide_tune.DOCUMENT_EXCLUSION_BANK)
        return DecideResult(answers={q: {"noul": 0.9 if yes and i < n else 0.1} for i, q in enumerate(questions)}, model="m", ms=1)
    monkeypatch.setattr(decide_tune, "decide", fake)

    class Llm:
        async def chat_completion(self, messages, **_):
            return {"content": json.dumps({"positives": [{"body": f"LEASE {i} for a flat"} for i in range(5)],
                                           "negatives": [{"body": "Notice about a flat"}], "wordings": [], "kinds": ["contract"]})}
    out = await decide_tune.tune(Llm(), "Lease", "A rental agreement for a property.", kind="document")
    assert out["report"]["missed"] == 0 and out["report"]["false_alarms_after"] == 0
    assert "document" in out["question"]
    assert all(set(s) == {"document_text"} and c == "document_category_tune" for s, c in states)


def test_endpoint_reads_the_file_with_ocr(client, decide_with, monkeypatch):
    calls = decide_with({"c0": 0.93})
    seen: list = []

    async def read(request, file_path, tenant):
        seen.append((file_path, tenant))
        return {"status": "SUCCEEDED", "text": "INVOICE 1"} if file_path == "ok.pdf" else {"status": "FAILED", "error": "x"}
    monkeypatch.setattr(decide_api, "_read_file", read)
    monkeypatch.setattr(decide_api, "is_enabled", lambda: True)
    headers = {"X-Gateway-Key": GATEWAY_KEY}

    def post(path, **extra):
        return client.post("/internal/decide/classify", json={"categories": [INVOICE], "file_path": path}, headers={**headers, **extra})
    assert post("ok.pdf").status_code == 400  # no tenant: no file
    assert post("ok.pdf", **{"X-Tenant-Id": "t1"}).json()["outcome"] == "matched"
    assert calls[0][0] == {"document_text": "INVOICE 1"}
    r = post("bad.pdf", **{"X-Tenant-Id": "t1"})
    assert (r.status_code, r.json()["error"]) == (502, "ocr_failed")
    assert seen == [("ok.pdf", "t1"), ("bad.pdf", "t1")]

    monkeypatch.setattr(decide_api, "is_enabled", lambda: False)
    assert post("ok.pdf", **{"X-Tenant-Id": "t1"}).status_code == 503
    assert len(seen) == 2  # Decide is off: the file is not read
