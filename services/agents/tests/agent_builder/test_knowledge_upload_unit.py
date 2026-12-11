"""Uploaded knowledge documents: names, blob paths, OCR of scanned pages and images, notices (no database, no network)."""
from datetime import datetime, timedelta, timezone

import fitz
import pytest

from app.agent_builder import data_edit as de
from app.agent_builder import knowledge_upload as ku
from app.agent_builder.docprep.ocr import OcrFailed
from app.agent_builder.resources.parsers import ParseError, parse_file

PATH = "agent-knowledge/2026/12/11/" + "a" * 32 + "_manual.pdf"


class FakeOcr:
    def __init__(self, answer="BRAKE ADJUSTMENT\n\nSet the brake gap to 0.3 mm.", max_pages=200):
        self.answer, self.max_pages, self.asked = answer, max_pages, []

    def read_many(self, items):
        self.asked += [i[0] for i in items]
        return {i[0]: self.answer for i in items}


def png() -> bytes:
    with fitz.open() as doc:
        page = doc.new_page(width=200, height=100)
        page.insert_text((10, 50), "scan")
        return page.get_pixmap().tobytes("png")


def scanned_pdf(pages=1, text_page=False) -> bytes:
    with fitz.open() as doc:
        if text_page:
            doc.new_page().insert_text((50, 80), "This first page has a real text layer to read.")
        for _ in range(pages):
            doc.new_page().insert_image(fitz.Rect(0, 0, 300, 300), stream=png())
        return doc.tobytes()


def texts(res):
    return [(b.page, b.text) for b in res.blocks]


def test_a_scanned_page_is_read_by_ocr_and_stays_in_page_order():
    ocr = FakeOcr()
    res = parse_file(scanned_pdf(pages=1, text_page=True), "m.pdf", ocr)
    assert ocr.asked == [2] and [p for p, _ in texts(res)][0] == 1 and (2, "Set the brake gap to 0.3 mm.") in texts(res)
    assert [(w.code, w.page) for w in res.warnings] == [("ocr_used", 2)]


def test_without_a_reader_a_scan_is_only_reported():
    res = parse_file(scanned_pdf(), "m.pdf")
    assert not res.blocks and {w.code for w in res.warnings} == {"needs_ocr", "all_pages_need_ocr"}


def test_ocr_failure_and_page_limit_are_warnings():
    res = parse_file(scanned_pdf(pages=3), "m.pdf", FakeOcr(answer=OcrFailed("down"), max_pages=2))
    codes = [w.code for w in res.warnings]
    assert codes.count("needs_ocr") == 3 and "ocr_failed" in codes and "ocr_page_limit" in codes and not res.blocks


def test_an_image_is_read_by_ocr():
    res = parse_file(png(), "photo.PNG", FakeOcr())
    assert res.file_type == "png" and any("brake gap" in t for _, t in texts(res))
    with pytest.raises(ParseError):
        parse_file(b"not an image", "photo.png", FakeOcr())


@pytest.mark.parametrize("file_name,name", [
    ("Service Manual (v2).pdf", "Service_Manual_v2.pdf"), ("C:\\x\\Policy.DOCX", "Policy.docx"), ("x" * 90 + ".txt", "x" * 59 + ".txt"),
])
def test_the_resource_name_is_derived_from_the_file_name(file_name, name):
    assert ku.resource_name(file_name) == name and de.valid_resource_name(name)


def test_names_without_latin_letters_stay_apart():
    a, b = ku.resource_name("手册.pdf"), ku.resource_name("価格.pdf")
    assert a != b and de.valid_resource_name(a)


@pytest.mark.parametrize("path", ["agent-test/2026/12/11/" + "a" * 32 + "_m.pdf", "inbox/m.pdf", "agent-knowledge/../x.pdf", "/" + PATH])
def test_only_uploaded_knowledge_files_can_be_read(path):
    with pytest.raises(ValueError):
        ku.check_blob_path(path)
    assert ku.check_blob_path(PATH) == PATH


def test_unsupported_types_are_refused():
    ku.check_file_name("a.XLSX")
    with pytest.raises(ValueError):
        ku.check_file_name("a.exe")


def test_a_revision_pending_for_too_long_is_stalled():
    now = datetime.now(timezone.utc)
    rec = {"parsed_state": "pending", "source_file_ref": PATH, "created_at": now}
    assert not ku.stalled(rec) and ku.stalled({**rec, "created_at": (now - timedelta(hours=2)).isoformat()})
    assert not ku.stalled({**rec, "parsed_state": "parsed", "created_at": now - timedelta(hours=2)})


def test_notices_are_grouped_by_code():
    rec = {"meta": {"import_report": {"warnings": [{"code": "needs_ocr", "message": "m", "page": 2}, {"code": "needs_ocr", "message": "m", "page": 3}]}}}
    assert ku.notices(rec) == [{"code": "needs_ocr", "message": "m", "pages": [2, 3]}]
