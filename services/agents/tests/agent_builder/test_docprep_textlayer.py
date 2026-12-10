"""Text-layer reading (WP7): statuses, needs_ocr, headings, form fields, cache. Synthetic files, no OCR, no network."""
import pytest

pytest.importorskip("pymupdf")
pytest.importorskip("docx")

from app.agent_builder.docprep import PrepCache, overall_status, prepare_files, summarize  # noqa: E402
from app.agent_builder.docprep.textlayer import detect_headings  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402


def prep(*items, cache=None):
    return prepare_files(S.files_input(*items), cache=cache or PrepCache())


def test_text_pdf_is_ok_with_pages_and_headings():
    p = prep(("spec.pdf", S.text_pdf()))
    d = p["documents"]["file"]
    assert d["status"] == "ok" and d["page_count"] == 2 and d["unreadable"] is False
    assert "Modernize the passenger elevators" in d["pages"][0]["text"]
    heads = {h["text"] for h in d["headings"]}
    assert any("PART 1" in h for h in heads) and any("PART 2" in h for h in heads)
    assert overall_status(p) == "prepared"


def test_scanned_pdf_is_needs_ocr_without_text():
    p = prep(("scan.pdf", S.scanned_pdf(3)))
    d = p["documents"]["file"]
    assert d["status"] == "needs_ocr" and d["reason"] == "no_text_layer" and d["unreadable"] is True and d["text"] == ""
    assert "OCR" in d["detail"] and "3 page" in d["detail"]
    assert overall_status(p) == "needs_ocr"


def test_image_is_needs_ocr_and_garbage_is_unreadable():
    p = prep(("photo.png", S.PNG_1X1))
    assert p["documents"]["file"]["status"] == "needs_ocr" and p["documents"]["file"]["reason"] == "image_file"
    p = prep(("broken.pdf", b"this is not a pdf"))
    assert p["documents"]["file"]["status"] == "unreadable" and p["documents"]["file"]["reason"] == "unreadable_pdf"
    p = prep(("data.bin", b"\x00\x01"))
    assert p["documents"]["file"]["reason"] == "unsupported_type"
    assert overall_status(p) == "failed"


def test_mixed_pdf_keeps_text_pages_and_lists_pages_needing_ocr():
    d = prep(("mixed.pdf", S.mixed_pdf()))["documents"]["file"]
    assert d["status"] == "ok" and d["pages_needing_ocr"] == [2]
    assert "need OCR" in d["warnings"][0]


def test_docx_text_tables_and_headings():
    d = prep(("scope.docx", S.docx_bytes()))["documents"]["file"]
    assert d["status"] == "ok" and "[table 1]" in d["text"] and "Roller guide" in d["text"]
    assert [(h["level"], h["text"]) for h in d["headings"]] == [(1, "Scope of work"), (2, "Schedule")]
    assert d["sections"][0]["title"] == "Scope of work"


def test_pdf_form_field_values_are_read():
    d = prep(("form.pdf", S.form_pdf()))["documents"]["file"]
    assert d["status"] == "ok"
    f = next(f for f in d["form_fields"] if f["name"] == "operator_qty")
    assert (f["page"], f["value"], f["state"], f["type"]) == (1, "4", "filled", "text")


def test_eml_with_mixed_attachments_gives_statuses_per_attachment():
    raw = S.eml([("spec.pdf", S.text_pdf(), "application/pdf"), ("scan.pdf", S.scanned_pdf(), "application/pdf"), ("site.jpg", S.PNG_1X1, "image/jpeg")])
    p = prep(("rfq.eml", raw))
    assert p["documents"]["email"]["kind"] == "email_body" and "Bid due September 30" in p["documents"]["email"]["text"]
    by_name = {a["name"]: a for a in p["email"]["attachments"]}
    assert by_name["spec.pdf"]["status"] == "ok" and by_name["scan.pdf"]["status"] == "needs_ocr" and by_name["site.jpg"]["status"] == "needs_ocr"
    assert p["email"]["subject"].startswith("RFQ")
    assert overall_status(p) == "partial"
    assert [x["status"] for x in summarize(p)].count("ok") == 2  # message + spec


def test_eml_with_only_a_scanned_pdf_and_a_readable_body_is_needs_ocr_not_partial():
    """Found in the nonprod replay: the readable message made scanned-PDF RFQs `partial`, so they went on to Qualify. The specification
    could not be read, so the preparation needs OCR whatever the message says."""
    p = prep(("rfq.eml", S.eml([("scan.pdf", S.scanned_pdf(), "application/pdf")])))
    assert p["documents"]["email"]["status"] == "ok"
    assert overall_status(p) == "needs_ocr"


def test_a_readable_pdf_plus_a_scan_stays_partial():
    p = prep(("rfq.eml", S.eml([("spec.pdf", S.text_pdf(), "application/pdf"), ("scan.pdf", S.scanned_pdf(), "application/pdf")])))
    assert overall_status(p) == "partial"


def test_images_only_with_a_readable_body_stay_partial_so_signatures_and_photos_do_not_stop_a_ticket():
    p = prep(("rfq.eml", S.eml([("logo.jpg", S.PNG_1X1, "image/jpeg"), ("site.png", S.PNG_1X1, "image/png")])))
    assert overall_status(p) == "partial"


def test_a_password_protected_or_broken_pdf_with_a_body_is_failed_not_needs_ocr():
    p = prep(("rfq.eml", S.eml([("broken.pdf", b"not a pdf at all", "application/pdf")])))
    assert overall_status(p) == "failed"


def test_a_message_without_any_attachment_is_prepared():
    p = prep(("rfq.eml", S.eml([])))
    assert overall_status(p) == "prepared"


def test_several_files_get_prefixes_and_missing_file_is_a_document_not_a_crash():
    p = prepare_files([{"name": "a.pdf", "path": "/nonexistent/a.pdf"}, *S.files_input(("b.pdf", S.text_pdf()))], cache=PrepCache())
    assert p["documents"]["f1-file"]["reason"] == "file_not_found" and p["documents"]["f2-file"]["status"] == "ok"
    assert p["documents"]["f2-file"]["doc_id"] == "f2-file"


def test_cache_by_content_hash_parses_once_even_under_another_name():
    cache = PrepCache()
    data = S.text_pdf()
    prep(("a.pdf", data), cache=cache)
    assert cache.parses == 1
    p = prep(("renamed.pdf", data), cache=cache)
    assert cache.parses == 1 and cache.hits == 1
    assert p["documents"]["file"]["name"] == "renamed.pdf"
    prep(("c.pdf", S.text_pdf(["Different content for a different file, long enough."])), cache=cache)
    assert cache.parses == 2


def test_detect_headings_heuristics():
    heads = detect_headings([(1, "PART 1 - GENERAL\n1.1 Scope of work\n1.1.2 Door operators\nthis line is normal text and ends with a period.\nSAFETY GEAR"),
                             (2, "12.5\nsee page 3, 4 and 5")])
    texts = [(h["page"], h["level"], h["text"]) for h in heads]
    assert (1, 1, "PART 1 - GENERAL") in texts and (1, 2, "1.1 Scope of work") in texts and (1, 3, "1.1.2 Door operators") in texts
    assert (1, 1, "SAFETY GEAR") in texts
    assert not [t for t in texts if t[0] == 2]


def test_a_file_that_is_also_inside_the_email_is_read_once():
    spec = S.text_pdf()
    other = S.text_pdf(["A different revision of the specification."])
    mail = S.eml([("spec.pdf", spec, "application/pdf")])
    # the saved copy has the same bytes under a versioned name; a changed file stays, wherever it comes in the list
    p = prep(("spec_v2.pdf", spec), ("request.eml", mail), ("spec_v3.pdf", other))
    names = [d["name"] for d in p["documents"].values()]
    assert "spec_v2.pdf" not in names and "spec.pdf" in names and "spec_v3.pdf" in names and len(names) == 3
    assert [a["doc_id"] for a in p["email"]["attachments"]] == ["f2-email-att1"]
    # without an email, two files with the same bytes are both listed, as before
    assert len(prep(("a.pdf", spec), ("b.pdf", spec))["documents"]) == 2
