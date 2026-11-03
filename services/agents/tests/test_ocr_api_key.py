"""The OCR service on the companion VM refuses calls without its API key, so the agents must send it (and only when set)."""
from __future__ import annotations

import pytest

from app.agents.ocr_helpers import PageSelection
from app.config import get_settings
from app.integrations import ocr_engine
from app.integrations.ocr_engine import OcrEngineClient


class FakeResponse:
    headers = {"content-type": "application/json"}
    text = '{"text": "hello"}'

    def raise_for_status(self):
        return None

    def json(self):
        return {"text": "hello"}


def _fake_client(calls):
    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, data=None, files=None, headers=None):
            calls.append({"url": url, "headers": headers})
            return FakeResponse()

    return FakeClient


async def _call(monkeypatch, api_key):
    calls: list[dict] = []
    monkeypatch.setattr(ocr_engine.httpx, "AsyncClient", _fake_client(calls))
    settings = get_settings().model_copy(update={"ocr_api_key": api_key, "ocr_extract_url": "https://ocr.example.com/api/extract_text"})
    client = OcrEngineClient(settings)
    try:
        await client._call_extract_text(
            url="https://ocr.example.com/api/extract_text", engine="paddle", data=b"x", filename="a.png",
            content_type="image/png", page_selection=PageSelection(start=1, end=1, raw="1"), timeout=5.0,
        )
    except Exception:
        pass    # the reply parsing is not what this test is about
    return calls


async def test_the_key_is_sent_as_x_api_key(monkeypatch):
    calls = await _call(monkeypatch, "secret-ocr-key")
    assert calls and calls[0]["headers"] == {"X-Api-Key": "secret-ocr-key"}


@pytest.mark.parametrize("value", [None, "", "   "])
async def test_no_key_means_no_header(monkeypatch, value):
    calls = await _call(monkeypatch, value)
    assert calls and calls[0]["headers"] is None


async def test_the_key_is_trimmed(monkeypatch):
    calls = await _call(monkeypatch, "  key-with-spaces \r")
    assert calls[0]["headers"] == {"X-Api-Key": "key-with-spaces"}
