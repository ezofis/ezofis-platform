"""The timing log of document preparation: one ``agent_document_prepared`` line per file (cache hit or miss, and where the time
went) and one ``agent_run_files_fetched`` line per run download. Synthetic files only, no network, no real OCR."""
import logging

import pytest

pytest.importorskip("pymupdf")

from app.agent_builder import files as F  # noqa: E402
from app.agent_builder.docprep import PrepCache, prepare_files  # noqa: E402
from app.agent_builder.docprep import textlayer as tl  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402
from tests.agent_builder.test_docprep_ocr import FakeOcr  # noqa: E402
from tests.agent_builder.test_docprep_tables import OPENINGS, ruled_pdf  # noqa: E402

T = "11111111-1111-1111-1111-111111111111"


class Records(logging.Handler):
    def __init__(self):
        super().__init__(logging.INFO)
        self.records: list[logging.LogRecord] = []

    def emit(self, record):
        self.records.append(record)

    def named(self, event):
        return [r for r in self.records if r.getMessage() == event]


@pytest.fixture
def logs():
    handler = Records()
    log = logging.getLogger("orchestrator.agent_builder")
    old_level = log.level
    log.addHandler(handler)
    log.setLevel(logging.INFO)
    try:
        yield handler
    finally:
        log.removeHandler(handler)
        log.setLevel(old_level)


def prep(*items, cache, ocr=None):
    return prepare_files(S.files_input(*items), cache=cache, ocr=ocr)


def test_a_pdf_read_logs_its_size_and_the_time_of_each_step(logs):
    data = ruled_pdf(OPENINGS)
    prep(("Customer Spec R0.pdf", data), cache=PrepCache())
    [r] = logs.named("agent_document_prepared")
    assert r.cache == "miss" and r.kind == "pdf" and r.status == "ok" and r.pages == 1 and r.bytes == len(data)
    assert r.file_ext == ".pdf" and len(r.content_hash) == 12 and ":" not in r.content_hash and r.ocr_pages == 0 and r.ocr is False
    assert r.text_calls == 1 and r.fields_calls == 1 and r.tables_calls == 1  # the ruled page was searched for tables
    assert r.total_ms >= r.tables_ms >= 0 and r.text_ms >= 0 and r.fields_ms >= 0
    assert not hasattr(r, "ocr_ms")  # no OCR step ran
    assert "Customer Spec" not in str(vars(r))  # the file name is customer data: never logged


def test_a_cache_hit_is_logged_without_step_times(logs):
    cache, data = PrepCache(), S.text_pdf()
    prep(("a.pdf", data), cache=cache)
    prep(("b.pdf", data), cache=cache)
    first, second = logs.named("agent_document_prepared")
    assert (first.cache, second.cache) == ("miss", "hit") and first.content_hash == second.content_hash
    assert hasattr(first, "text_ms") and not hasattr(second, "text_ms") and not hasattr(second, "tables_ms")


def test_pages_read_by_ocr_are_counted_and_timed(logs):
    prep(("scan.pdf", S.scanned_pdf(2)), cache=PrepCache(), ocr=FakeOcr())
    [r] = logs.named("agent_document_prepared")
    assert r.ocr is True and r.ocr_pages == 2 and r.ocr_calls == 1 and r.ocr_ms >= 0


def test_each_attachment_of_an_email_gets_its_own_line(logs):
    eml = S.eml([("spec.pdf", S.text_pdf(), "application/pdf"), ("survey.pdf", S.form_pdf(), "application/pdf")])
    prep(("ticket.eml", eml), cache=PrepCache())
    lines = logs.named("agent_document_prepared")
    assert [r.file_ext for r in lines] == [".pdf", ".pdf"] and all(r.cache == "miss" for r in lines)


def test_the_tenant_comes_from_the_run_files_and_the_download_is_logged(logs):
    pdf = S.text_pdf()
    rf = F.RunFiles(T, lambda t, p, m: pdf if p == "in/spec.pdf" else (_ for _ in ()).throw(F.BlobProblem("file_not_found", "missing")),
                    10_000_000)
    import asyncio

    files = [{"name": "spec.pdf", "blob_path": "in/spec.pdf"}, {"name": "gone.pdf", "blob_path": "in/gone.pdf"}]
    asyncio.run(rf.warm(files))
    [fetched] = logs.named("agent_run_files_fetched")
    assert fetched.tenant_id == T and fetched.files == 2 and fetched.failed == 1 and fetched.bytes == len(pdf) and fetched.ms >= 0
    token = F.current_run_files.set(rf)
    try:
        prepare_files(files, cache=PrepCache())
    finally:
        F.current_run_files.reset(token)
    [r] = logs.named("agent_document_prepared")  # the missing file is never read, so it has no line
    assert r.tenant_id == T and r.cache == "miss"


def test_reading_outside_a_timed_read_works_and_leaves_no_timing_behind():
    doc = tl.read_bytes(S.text_pdf(), "spec.pdf", "spec.pdf")
    assert doc["status"] == "ok" and tl._timings.get() is None


def test_a_broken_log_handler_does_not_stop_the_preparation(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("log sink down")

    monkeypatch.setattr(tl.logger, "info", boom)
    p = prep(("spec.pdf", S.text_pdf()), cache=PrepCache())
    assert p["documents"]["file"]["status"] == "ok"


def test_the_pdf_in_the_email_and_the_same_pdf_saved_beside_it_are_read_once(logs):
    """The API sends a stored file with a name and no content type, while the copy inside the email carries application/pdf.
    Both go to the same reader, so the second one must come from the cache (a 200-page spec took minutes on nonprod)."""
    spec = S.text_pdf()
    cache = PrepCache()
    prep(("request.eml", S.eml([("spec.pdf", spec, "application/pdf")])), ("spec.pdf", spec), cache=cache)
    assert cache.parses == 1
    assert sorted(r.cache for r in logs.named("agent_document_prepared")) == ["hit", "miss"]


def test_a_content_type_does_not_change_which_reader_is_used():
    assert tl.reader_kind("spec.pdf") == tl.reader_kind("spec.pdf", "application/pdf") == tl.reader_kind("blob", "application/pdf") == "pdf"
    assert tl.reader_kind("photo.JPG") == tl.reader_kind("x", "image/png") == "image"
    assert tl.reader_kind("notes.txt") == "text" and tl.reader_kind("page.htm") == "html" and tl.reader_kind("a.bin") == "other"
