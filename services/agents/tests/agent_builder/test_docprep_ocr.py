"""OCR in the Agent Builder text-layer reader: images and scanned PDF pages, the node setting (auto / off), cache, limits.

Synthetic files only (docprep_support), no network: the OCR service is a fake reader or an httpx MockTransport.
"""
import httpx
import pytest

pytest.importorskip("pymupdf")

from app.agent_builder.docprep import PrepCache, overall_status, prepare_files, summarize  # noqa: E402
from app.agent_builder.docprep import ocr as O  # noqa: E402
from app.agent_builder.overrides import validate_overrides  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402

OCR_TEXT = "SECTION 14100 ELEVATOR WORK\nProvide new door operators for cars 1 to 3 at 10 Example Street."
PNG = b"\x89PNG\r\n\x1a\nnot-a-real-picture"


class FakeOcr(O.OcrReader):
    """Answers every read with a fixed text (or fails), and counts the calls."""

    def __init__(self, text: str = OCR_TEXT, fail: bool = False, max_pages: int = 40):
        super().__init__(url="https://ocr.example.com/api/extract_text", max_pages=max_pages, workers=2)
        object.__setattr__(self, "text", text)
        object.__setattr__(self, "fail", fail)
        object.__setattr__(self, "calls", [])

    def read(self, data: bytes, filename: str, content_type: str = "") -> str:
        self.calls.append(filename)
        if self.fail:
            raise O.OcrFailed("OCR request failed (ConnectError)")
        return self.text


def prep(*items, ocr=None, cache=None):
    return prepare_files(S.files_input(*items), cache=cache if cache is not None else PrepCache(), ocr=ocr)


# ------------------------------------------------------------------ images
def test_image_without_ocr_stays_needs_ocr():
    d = prep(("photo.png", PNG))["documents"]["file"]
    assert d["status"] == "needs_ocr" and d["reason"] == "image_file" and d["kind"] == "image"


def test_image_is_read_by_ocr():
    ocr = FakeOcr()
    p = prep(("survey.png", PNG), ocr=ocr)
    d = p["documents"]["file"]
    assert d["status"] == "ok" and d["kind"] == "image" and d["unreadable"] is False
    assert d["pages"] == [{"page": 1, "text": OCR_TEXT}] and d["ocr_pages"] == [1] and d["text_source"] == "ocr"
    assert any("OCR" in w for w in d["warnings"])
    assert overall_status(p) == "prepared" and p["prepared_by"].endswith("OCR for images and scanned pages)")
    assert summarize(p)[0]["ocr_pages"] == [1] and ocr.calls == ["survey.png"]


def test_image_without_readable_text_is_needs_ocr():
    d = prep(("logo.jpg", PNG), ocr=FakeOcr(text="  "))["documents"]["file"]
    assert d["status"] == "needs_ocr" and d["reason"] == "ocr_no_text"


def test_ocr_outage_is_reported_and_not_cached():
    cache = PrepCache()
    d = prep(("survey.png", PNG), ocr=FakeOcr(fail=True), cache=cache)["documents"]["file"]
    assert d["status"] == "needs_ocr" and d["reason"] == "ocr_failed" and "ConnectError" in d["detail"]
    ok = FakeOcr()
    d2 = prep(("survey.png", PNG), ocr=ok, cache=cache)["documents"]["file"]  # the next read tries again
    assert d2["status"] == "ok" and ok.calls == ["survey.png"]


# ------------------------------------------------------------------ PDFs
def test_scanned_pdf_is_read_by_ocr_page_by_page():
    ocr = FakeOcr()
    p = prep(("scan.pdf", S.scanned_pdf(3)), ocr=ocr)
    d = p["documents"]["file"]
    assert d["status"] == "ok" and d["page_count"] == 3 and d["ocr_pages"] == [1, 2, 3] and d["text_source"] == "ocr"
    assert all(pg["text"] == OCR_TEXT for pg in d["pages"]) and "pages_needing_ocr" not in d
    assert sorted(ocr.calls) == ["scan-page-1.pdf", "scan-page-2.pdf", "scan-page-3.pdf"]
    assert overall_status(p) == "prepared"


def test_mixed_pdf_keeps_its_text_pages_and_reads_only_the_scanned_one():
    ocr = FakeOcr()
    d = prep(("spec.pdf", S.mixed_pdf()), ocr=ocr)["documents"]["file"]
    assert d["status"] == "ok" and d["ocr_pages"] == [2] and d["text_source"] == "mixed"
    assert "governors" in d["pages"][0]["text"] and d["pages"][1]["text"] == OCR_TEXT
    assert ocr.calls == ["spec-page-2.pdf"]


def test_text_pdf_never_calls_ocr():
    ocr = FakeOcr()
    d = prep(("spec.pdf", S.text_pdf()), ocr=ocr)["documents"]["file"]
    assert d["status"] == "ok" and "ocr_pages" not in d and ocr.calls == []


def test_page_limit_reads_the_first_pages_and_says_so():
    d = prep(("scan.pdf", S.scanned_pdf(3)), ocr=FakeOcr(max_pages=1))["documents"]["file"]
    assert d["status"] == "ok" and d["ocr_pages"] == [1] and d["pages_needing_ocr"] == [2, 3]
    assert any("OCR limit is 1 pages" in w for w in d["warnings"])


def test_scanned_pdf_that_ocr_cannot_read():
    failed = prep(("scan.pdf", S.scanned_pdf(2)), ocr=FakeOcr(fail=True))["documents"]["file"]
    assert failed["status"] == "needs_ocr" and failed["reason"] == "ocr_failed"
    blank = prep(("scan.pdf", S.scanned_pdf(2)), ocr=FakeOcr(text=""))["documents"]["file"]
    assert blank["status"] == "needs_ocr" and blank["reason"] == "ocr_no_text"


# ------------------------------------------------------------------ e-mail, cache, run binding
def test_eml_attachments_are_read_once_and_cached_apart_from_text_only_runs():
    cache = PrepCache()
    message = S.eml([("scan.pdf", S.scanned_pdf(2), "application/pdf"), ("site.jpg", PNG, "image/jpeg")])
    ocr = FakeOcr()
    p = prep(("rfq.eml", message), ocr=ocr, cache=cache)
    docs = p["documents"]
    assert docs["email-att1"]["status"] == "ok" and docs["email-att2"]["status"] == "ok"
    assert overall_status(p) == "prepared" and len(ocr.calls) == 3
    prep(("rfq.eml", message), ocr=ocr, cache=cache)  # the next agent of the same ticket: no new OCR call
    assert len(ocr.calls) == 3
    plain = prep(("rfq.eml", message), cache=cache)  # a run with OCR off never gets the OCR'd result
    assert plain["documents"]["email-att1"]["status"] == "needs_ocr" and overall_status(plain) == "needs_ocr"


def test_prepare_files_uses_the_reader_bound_to_the_run():
    ocr = FakeOcr()
    token = O.current_ocr.set(ocr)
    try:
        d = prepare_files(S.files_input(("survey.png", PNG)), cache=PrepCache())["documents"]["file"]
    finally:
        O.current_ocr.reset(token)
    assert d["status"] == "ok" and ocr.calls == ["survey.png"]


class _Settings:
    ocr_extract_url = "https://ocr.example.com/api/extract_text"
    ocr_engine = "paddle"
    ocr_api_key = "test-key"
    agent_builder_ocr_max_pages = 12
    agent_builder_ocr_workers = 3
    agent_builder_ocr_timeout_s = 30.0


def test_reader_for_mode_defaults_to_auto():
    r = O.reader_for_mode(None, _Settings())
    assert r is not None and r.max_pages == 12 and r.workers == 3 and r.api_key == "test-key"
    assert O.reader_for_mode("auto", _Settings()) == r
    assert O.reader_for_mode("off", _Settings()) is None


def test_no_ocr_service_configured_means_no_reader():
    s = _Settings()
    s.ocr_extract_url = " "
    assert O.reader_for_mode("auto", s) is None


# ------------------------------------------------------------------ node setting (overrides.ocr)
def _toy_definition():
    from tests.agent_builder.test_p2a_overrides import with_validators

    return with_validators()


@pytest.mark.parametrize("mode", ["auto", "off"])
def test_overrides_accept_the_ocr_mode(mode):
    assert validate_overrides(_toy_definition(), {"ocr": mode}) == {"ocr": mode}


def test_overrides_refuse_an_unknown_ocr_mode():
    with pytest.raises(ValueError, match="overrides.ocr"):
        validate_overrides(_toy_definition(), {"ocr": "always"})


@pytest.mark.parametrize("overrides, mode, status", [(None, None, 200), ({"ocr": "off"}, "off", 200), ({"ocr": "auto"}, "auto", 200),
                                                     ({"ocr": "always"}, "unused", 422)])
def test_run_api_binds_the_reader_from_the_node_setting(monkeypatch, overrides, mode, status):
    from fastapi.testclient import TestClient

    from tests.agent_builder import test_p2a_overrides as P
    from tests.agent_builder.runner_support import MemoryRepo

    seen = []
    monkeypatch.setattr(O, "reader_for_mode", lambda m, settings: seen.append(m) or None)
    repo = MemoryRepo(P.T)
    repo.add_agent_version(P.with_validators().to_dict())
    body = {"agent": "toy", "inputs": {}} | ({"overrides": overrides} if overrides else {})
    with TestClient(P.app_for(repo, {})) as c:
        r = c.post(P.RUNS, json=body, headers=P.HDR)
    assert r.status_code == status, r.text
    assert seen == ([] if status == 422 else [mode])


# ------------------------------------------------------------------ the HTTP call
def _client_with(handler):
    real = httpx.Client

    def make(*args, **kwargs):
        return real(*args, transport=httpx.MockTransport(handler), **kwargs)

    return make


def test_reader_posts_the_file_and_reads_the_text(monkeypatch):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["key"] = request.headers.get("X-Api-Key")
        seen["body"] = request.content
        return httpx.Response(200, json={"text": "  Bid due September 30, 2026  "})

    monkeypatch.setattr(O.httpx, "Client", _client_with(handler))
    r = O.reader_for_mode("auto", _Settings())
    assert r.read(PNG, "survey.png") == "Bid due September 30, 2026"
    assert seen["key"] == "test-key" and b'name="engine"' in seen["body"] and b"paddle" in seen["body"] and b"survey.png" in seen["body"]


@pytest.mark.parametrize("response", [httpx.Response(502, text="bad gateway"), httpx.Response(200, json={"text": ""})])
def test_reader_failures_become_ocr_failed(monkeypatch, response):
    monkeypatch.setattr(O.httpx, "Client", _client_with(lambda request: response))
    with pytest.raises(O.OcrFailed):
        O.reader_for_mode("auto", _Settings()).read(PNG, "survey.png")
