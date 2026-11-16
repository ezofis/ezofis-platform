"""Signed EZOFIS storage links: files in cloud folders reach agents as an API link, never another host."""

import asyncio

import httpx
import pytest

from app.config import Settings
from app.integrations import ocr_engine
from app.integrations.ocr_engine import (
    OcrEngineClient,
    OcrEngineError,
    _filename_from_disposition,
    is_signed_storage_link,
)

API = "http://api.test/api"


def _settings(**overrides) -> Settings:
    return Settings.model_construct(
        ezofis_api_base=API,
        ocr_max_file_bytes=1024,
        ocr_download_timeout_seconds=5.0,
        ocr_extract_url="",
        ocr_allowed_host_suffixes=".blob.core.windows.net",
        azure_blob_container_prefix="ezts",
        azure_storage_connection_string="",
        **overrides,
    )


@pytest.mark.parametrize(
    "path,expected",
    [
        (f"{API}/storage/signed/abc.def", True),
        (f"{API}/storage/signed/", False),
        ("http://evil.test/api/storage/signed/abc.def", False),
        (f"{API}/repositories/x", False),
        ("archive/Invoices/a.pdf", False),
        ("", False),
    ],
)
def test_only_links_under_this_api_are_signed_links(path, expected):
    assert is_signed_storage_link(path, _settings()) is expected


def test_filename_from_content_disposition():
    assert _filename_from_disposition('attachment; filename="INV 1.pdf"') == "INV 1.pdf"
    assert _filename_from_disposition("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf") == "résumé.pdf"
    assert _filename_from_disposition(None) is None


def _client_with(monkeypatch, handler) -> OcrEngineClient:
    real = httpx.AsyncClient

    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return real(*args, **kwargs)

    monkeypatch.setattr(ocr_engine.httpx, "AsyncClient", factory)
    client = OcrEngineClient(_settings())
    return client


def test_signed_link_is_downloaded_with_its_name(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == f"{API}/storage/signed/tok"
        return httpx.Response(
            200,
            content=b"%PDF-1.7 data",
            headers={"content-type": "application/pdf", "content-disposition": 'attachment; filename="a.pdf"'},
        )

    client = _client_with(monkeypatch, handler)
    data, name, content_type = asyncio.run(
        client._download_signed_link(f"{API}/storage/signed/tok", max_bytes=1024, timeout=5)
    )
    assert data == b"%PDF-1.7 data"
    assert name == "a.pdf"
    assert content_type == "application/pdf"


def test_signed_link_over_the_size_limit_is_refused(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"x" * 2048)

    client = _client_with(monkeypatch, handler)
    with pytest.raises(OcrEngineError):
        asyncio.run(client._download_signed_link(f"{API}/storage/signed/tok", max_bytes=1024, timeout=5))


def test_expired_or_unknown_link_fails_cleanly(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404)

    client = _client_with(monkeypatch, handler)
    with pytest.raises(OcrEngineError):
        asyncio.run(client._download_signed_link(f"{API}/storage/signed/tok", max_bytes=1024, timeout=5))
