"""PDFs read page by page: text pages locally, scanned pages through OCR one at a time (no real OCR calls)."""
import asyncio
from types import SimpleNamespace

import pymupdf

from app.config import Settings
from app.integrations.ocr_engine import OcrEngineClient, OcrEngineError
from app.tools.ocr_tool import run_ocr_tool
from app.tools.pipeline import DispatcherOcrEngine
from app.tools.run_ocr import make_run_ocr_handler

TEXT = "Page {n} of the supplier contract with enough words to be a real text page."


def _pdf(*kinds):
    doc = pymupdf.open()
    for number, kind in enumerate(kinds, start=1):
        page = doc.new_page()
        if kind == "text":
            page.insert_text((50, 50), TEXT.format(n=number))
    return doc.tobytes()


class Engine(DispatcherOcrEngine):
    """The real path: tool -> dispatcher call -> `run_ocr` handler -> engine."""

    def __init__(self, client):
        handler = make_run_ocr_handler(client)
        super().__init__(SimpleNamespace(dispatch=lambda name, args: handler(**args)))


def _read(monkeypatch, data, end, ocr):
    client = OcrEngineClient(Settings(ocr_extract_url="https://ocr.example.com/api/extract_text"))
    monkeypatch.setattr(client, "_call_extract_text", ocr)
    result = asyncio.run(run_ocr_tool(Engine(client), file_bytes=data, filename="a.pdf", pageno="-1", max_pages=end, by_page=True))
    return result


def test_text_pages_stay_local_scans_go_to_ocr_and_the_page_limit_holds(monkeypatch):
    seen = []

    async def ocr(*, data, filename, **_):
        seen.append((filename, pymupdf.open(stream=data, filetype="pdf").page_count))
        return "Scanned words"

    text = _read(monkeypatch, _pdf("text", "scan", "text"), 2, ocr)["text"]

    assert "Page 1 of the supplier" in text and "Scanned words" in text and "Page 3" not in text
    assert seen == [("page-2.pdf", 1)]


def test_a_failed_page_is_an_error_only_when_nothing_was_read(monkeypatch):
    async def ocr(**_):
        raise OcrEngineError("down")

    assert "Page 1" in _read(monkeypatch, _pdf("text", "scan"), 5, ocr)["text"]
    assert _read(monkeypatch, _pdf("scan"), 5, ocr)["status"] == "FAILED"
