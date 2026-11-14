"""Case loader, harvest parsing (on synthetic text, never customer files) and the DEV-ONLY input adapter."""
import email
import email.message
import email.policy
import io
import json
import os

import pytest

from app.agent_builder.evaluation import dev_inputs as D
from app.agent_builder.evaluation import harvest as H
from app.agent_builder.evaluation.cases import CaseError, EvalCase, case_from_record, load_cases
from tests.agent_builder.eval_data import (
    ESTIMATE_A, ESTIMATE_B, ESTIMATE_BAD, ESTIMATE_C, estimate, qualifier_case, quote_case, raw_run, write_cases,
)


# ------------------------------------------------------------------ estimate parser
def test_parse_layout_a_numbered_rows():
    e = H.parse_estimate_text(ESTIMATE_A)
    assert e["estimate_number"] == "EST-260001" and e["subtotal"] == 10617.6 and e["hst"] == 1380.29 and e["total"] == 11997.89
    assert e["lines"] == [{"product_code": "WG_TEST_GOVERNOR_LH", "qty": 2.0, "unit_price": 2654.4, "subtotal": 5308.8},
                          {"product_code": "WG_TEST_GOVERNOR_RH", "qty": 2.0, "unit_price": 2654.4, "subtotal": 5308.8}]
    assert e["needs_ocr"] is False and H.reconciles(e)


def test_parse_layout_b_code_first_with_freight():
    e = H.parse_estimate_text(ESTIMATE_B)
    assert [l["product_code"] for l in e["lines"]] == ["SGV2_TEST_OPERATOR_LH", "SGV2_TEST_CLUTCH_LH"]
    assert e["freight"] == 375.0 and e["total"] == 14248.65 and H.reconciles(e)


def test_parse_layout_c_discounts_percent_and_per_unit():
    e = H.parse_estimate_text(ESTIMATE_C)
    a, b, c = e["lines"]
    assert a["discount_pct"] == 10.0 and a["discounted"] is True and a["subtotal"] == 3600.0
    assert b["discount_per_unit"] == 145.0 and b["discounted"] is True
    assert "discount_pct" not in c and "discounted" not in c  # "0%" is not a discount
    assert H.reconciles(e)


def test_reconcile_detects_a_parse_that_does_not_add_up():
    e = H.parse_estimate_text(ESTIMATE_BAD)
    assert e["subtotal"] == 350.0 and not H.reconciles(e)


def test_image_only_pdf_is_flagged_needs_ocr_and_empty_is_not_reconciled():
    e = H.parse_estimate_text("   \n")
    assert e["needs_ocr"] is True and e["lines"] == [] and not H.reconciles(e)


def test_parse_estimate_pdf_survives_a_broken_tool(monkeypatch):
    monkeypatch.setattr(H, "pdf_text", lambda p: (_ for _ in ()).throw(RuntimeError("no pdftotext")))
    assert H.parse_estimate_pdf("x.pdf")["error"] == "no pdftotext"


def test_assign_split_is_deterministic_and_respects_fraction():
    assert H.assign_split("a", 0.0) == "dev" and H.assign_split("a", 1.0) == "holdout"
    ids = [f"case-{i}" for i in range(400)]
    first = [H.assign_split(i, 0.3, seed=7) for i in ids]
    assert first == [H.assign_split(i, 0.3, seed=7) for i in ids]
    assert 0.2 < first.count("holdout") / len(ids) < 0.4


# ------------------------------------------------------------------ harvest on a synthetic tree
def test_harvest_builds_cases_from_a_synthetic_folder(tmp_path, monkeypatch):
    root = tmp_path / "src"
    enq = root / "FTL DISTRIBUTION SAMPLES" / "INCOMING ENQUIRY (RFP EMAIL)"
    quo = root / "FTL DISTRIBUTION SAMPLES" / "SALES QUOTE ESTIMATE FOR AN RFP"
    for d in (enq / "QUALIFY", enq / "DISQUALIFY", enq / "WITHOUT ATTACHMENT", enq / "QUALIFY" / "photos", quo, root / "FTL-Qualifier" / "data", root / "FTL-Quote-Estimator" / "data"):
        d.mkdir(parents=True)
    (enq / "QUALIFY" / "a.eml").write_text("Subject: a\n\nbody")
    (enq / "QUALIFY" / "photos" / "ignored.eml").write_text("x")
    (enq / "DISQUALIFY" / "b.pdf").write_bytes(b"%PDF-1.4 fake")
    (enq / "WITHOUT ATTACHMENT" / "c.eml").write_text("Subject: c\n\nbody")
    (enq / "QUALIFY" / "notes.png").write_bytes(b"png")  # not a text type: skipped
    for name in ("[PRJ-1_EST-260001] Fw_ request.eml", "[PRJ-1_EST-260001] Sales Estimate.pdf", "[PRJ-2_EST-260002] Fw_ scanned.eml", "[PRJ-2_EST-260002] Sales Estimate.pdf"):
        (quo / name).write_bytes(b"x")
    (root / "FTL-Qualifier" / "data" / "runs.json").write_text(json.dumps([
        {"input_filename": "a.eml", "decision": "qualify", "project_type": "modernization", "confidence": 0.8, "started_at": "t1", "result": {"qualify": "qualify"}},
        {"input_filename": "a.eml", "decision": "needs_review", "started_at": "t2", "result": {"qualify": "needs_review"}}]))
    texts = {"[PRJ-1_EST-260001] Sales Estimate.pdf": ESTIMATE_A, "[PRJ-2_EST-260002] Sales Estimate.pdf": ""}
    monkeypatch.setattr(H, "pdf_text", lambda p: texts[os.path.basename(p)])

    out = tmp_path / "cases"
    manifest = H.harvest(str(root), str(out), holdout_fraction=0.0)
    q = {m["file"]: m for m in manifest["qualifier"]}
    assert set(q) == {"a.eml", "b.pdf", "c.eml"} and q["a.eml"]["label"] == "qualify" and q["a.eml"]["raw_runs"] == 2 and q["c.eml"]["label"] is None
    z = {m["project"]: m for m in manifest["quote"]}
    assert z["PRJ-1_EST-260001"]["parsed_estimates"] == 1 and z["PRJ-1_EST-260001"]["reconciling_estimates"] == 1
    assert z["PRJ-2_EST-260002"]["parsed_estimates"] == 0 and z["PRJ-2_EST-260002"]["needs_ocr"] == 1
    assert any("image-only estimate PDFs (need OCR): 1" in line for line in H.summarise(manifest))

    cases = load_cases(str(out))
    assert len(cases) == 5 and all(c.split == "dev" for c in cases)
    a = next(c for c in cases if c.inputs["files"][0].endswith("a.eml"))
    assert a.kind == "qualifier" and a.accepted_decision == "qualify" and [r["decision"] for r in a.raw_runs] == ["qualify", "needs_review"]
    assert a.tags == ["qualify", "eml"]
    prj1 = next(c for c in cases if c.kind == "quote" and c.expected_accepted)
    assert prj1.expected_accepted["estimates"][0]["total"] == 11997.89
    assert len(H.harvest(str(root), str(tmp_path / "c2"), holdout_fraction=1.0)["qualifier"]) == 3
    assert {c.split for c in load_cases(str(tmp_path / "c2"))} == {"holdout"}


# ------------------------------------------------------------------ loader
def test_loader_reads_both_kinds_ignores_manifest_and_defaults_split_to_dev(tmp_path):
    rec = qualifier_case("q1", "qualify")
    rec.pop("split")
    write_cases(str(tmp_path), [rec, qualifier_case("q2", "disqualify", split="holdout")], [quote_case("z1", [estimate([("A", 1, 10.0)])])])
    cases = load_cases(str(tmp_path))
    assert [(c.kind, c.case_id, c.split) for c in cases] == [("qualifier", "q1", "dev"), ("qualifier", "q2", "holdout"), ("quote", "z1", "dev")]


def test_loader_filters(tmp_path):
    write_cases(str(tmp_path), [qualifier_case("q1", "qualify", tags=["a", "b"]), qualifier_case("q2", "qualify", tags=["b"], split="holdout"),
                                qualifier_case("q3", "disqualify", tags=["c"])], [quote_case("z1", [])])
    ids = lambda **kw: [c.case_id for c in load_cases(str(tmp_path), **kw)]  # noqa: E731
    assert ids(kinds=["quote"]) == ["z1"] and ids(split="dev", kinds=["qualifier"]) == ["q1", "q3"] and ids(split="holdout") == ["q2"]
    assert ids(tags=["b"]) == ["q1", "q2"] and ids(case_ids=["q3"]) == ["q3"] and ids(kinds=["qualifier"], limit=2) == ["q1", "q2"]


@pytest.mark.parametrize("rec,msg", [({"inputs": {}}, "no case_id"), ({"case_id": "x", "split": "test"}, "split must be"),
                                      ({"case_id": "x", "tags": "a"}, "tags must be a list"), ({"case_id": "x", "inputs": []}, "inputs must be an object")])
def test_malformed_records_are_refused_with_a_reason(rec, msg):
    with pytest.raises(CaseError, match=msg):
        case_from_record(rec, "qualifier")


def test_loader_names_the_bad_file_and_rejects_missing_dir_and_duplicates(tmp_path):
    (tmp_path / "qualifier").mkdir()
    (tmp_path / "qualifier" / "broken.json").write_text("{not json")
    with pytest.raises(CaseError, match="broken.json"):
        load_cases(str(tmp_path))
    with pytest.raises(CaseError, match="not found"):
        load_cases(str(tmp_path / "nope"))
    d2 = tmp_path / "d2"
    write_cases(str(d2), [qualifier_case("dup", "qualify")], [])
    (d2 / "qualifier" / "other.json").write_text(json.dumps(qualifier_case("dup", "qualify")))
    with pytest.raises(CaseError, match="duplicate"):
        load_cases(str(d2))


def test_raw_runs_accepts_the_list_form_and_the_design_object_form():
    c = EvalCase("c", "qualifier", expected_raw=[raw_run("qualify"), "junk"])  # type: ignore[list-item]
    assert len(c.raw_runs) == 1
    assert EvalCase("c", "qualifier", expected_raw={"qualifier_result": {"qualify": "qualify"}}).raw_runs == [{"result": {"qualify": "qualify"}}]  # type: ignore[arg-type]
    assert EvalCase("c", "quote", expected_raw={"quote_result": {"total": 1}}).raw_runs == [{"result": {"total": 1}}]  # type: ignore[arg-type]
    assert EvalCase("c", "quote").raw_runs == []


# ------------------------------------------------------------------ dev inputs
def make_pdf(pages: list[str]) -> bytes:
    import pymupdf as fitz

    doc = fitz.open()
    for t in pages:
        page = doc.new_page()
        if t:
            page.insert_text((72, 72), t)
    data = doc.tobytes()
    doc.close()
    return data


def make_docx() -> bytes:
    import docx

    d = docx.Document()
    d.add_heading("Scope", level=1)
    d.add_paragraph("Replace the governor.")
    d.add_heading("Pricing", level=1)
    d.add_paragraph("Prices are firm.")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text, t.cell(1, 0).text, t.cell(1, 1).text = "Item", "Qty", "Governor", "2"
    buf = io.BytesIO()
    d.save(buf)
    return buf.getvalue()


def make_eml(*, html_only=False, attachments=(), subject="RFQ 12 Test Street") -> bytes:
    m = email.message.EmailMessage()
    m["Subject"], m["From"], m["To"], m["Date"] = subject, "buyer@example.com", "sales@example.com", "Mon, 02 Mar 2026 10:00:00 +0000"
    if html_only:
        m.set_content("<html><body><p>Please quote the <b>governor</b>.</p><script>x()</script><br>Thanks</body></html>", subtype="html")
    else:
        m.set_content("Please quote two governors.")
    for name, ctype, data in attachments:
        main, sub = ctype.split("/")
        m.add_attachment(data, maintype=main, subtype=sub, filename=name)
    return m.as_bytes()


def test_pdf_text_layer_is_prepared_page_by_page():
    d = D.prepare_bytes(make_pdf(["First page spec", "Second page table"]), "spec.pdf", "spec.pdf")
    assert d["unreadable"] is False and d["page_count"] == 2
    assert [p["page"] for p in d["pages"]] == [1, 2] and "First page spec" in d["pages"][0]["text"] and "Second page" in d["pages"][1]["text"]


def test_scanned_pdf_is_reported_needs_ocr_never_guessed():
    d = D.prepare_bytes(make_pdf(["", ""]), "scan.pdf", "scan.pdf")
    assert d["unreadable"] is True and d["reason"] == "needs_ocr" and d["text"] == ""


def test_broken_pdf_is_unreadable_not_an_exception():
    d = D.prepare_bytes(b"not a pdf at all", "bad.pdf", "bad.pdf")
    assert d["unreadable"] and d["reason"] in ("unreadable_pdf", "needs_ocr")


def test_docx_paragraphs_tables_and_heading_sections():
    d = D.prepare_bytes(make_docx(), "spec.docx", "spec.docx")
    assert d["unreadable"] is False and "Replace the governor." in d["text"] and "Governor | 2" in d["text"]
    assert [s["title"] for s in d["sections"]] == ["Scope", "Pricing"] and "Replace" in d["sections"][0]["text"]


def test_text_html_image_and_unknown_types():
    assert D.prepare_bytes(b"hello", "a.txt", "a.txt")["text"] == "hello"
    assert D.prepare_bytes(b"<p>A</p><script>bad()</script><p>B</p>", "a.html", "a.html")["text"].split() == ["A", "B"]
    img = D.prepare_bytes(b"\x89PNG", "photo.png", "x")
    assert img["unreadable"] and img["reason"] == "needs_ocr"
    unk = D.prepare_bytes(b"\x00\x01", "data.bin", "x")
    assert unk["unreadable"] and unk["reason"] == "unsupported_type"
    assert D.prepare_bytes(b"   ", "e.txt", "e.txt")["reason"] == "empty_document"


def test_eml_with_attachments_lists_every_one_and_flags_the_unreadable():
    eml = make_eml(attachments=[("spec.pdf", "application/pdf", make_pdf(["Spec text"])), ("scan.pdf", "application/pdf", make_pdf([""])),
                                ("site.png", "image/png", b"\x89PNG"), ("blob.bin", "application/octet-stream", b"\x00"), ("notes.txt", "text/plain", b"a note")])
    r = D.prepare_eml(eml, "rfq.eml")
    assert r["email"]["subject"] == "RFQ 12 Test Street" and r["email"]["from"] == "buyer@example.com"
    assert "Please quote two governors." in r["documents"]["email"]["text"] and "Subject: RFQ 12 Test Street" in r["documents"]["email"]["text"]
    att = {a["name"]: a for a in r["email"]["attachments"]}
    assert {n: a["readable"] for n, a in att.items()} == {"spec.pdf": True, "scan.pdf": False, "site.png": False, "blob.bin": False, "notes.txt": True}
    assert att["scan.pdf"]["reason"] == "needs_ocr" and att["blob.bin"]["reason"] == "unsupported_type"
    assert "Spec text" in r["documents"][att["spec.pdf"]["doc_id"]]["pages"][0]["text"]


def test_html_only_email_body_is_stripped_to_text():
    r = D.prepare_eml(make_eml(html_only=True), "h.eml")
    body = r["documents"]["email"]["text"]
    assert "Please quote the governor." in body and "<" not in body and "x()" not in body


def test_forwarded_message_is_unpacked_one_level():
    inner = make_eml(subject="Inner RFQ")
    outer = email.message.EmailMessage()
    outer["Subject"] = "Fw: Inner RFQ"
    outer.set_content("see below")
    outer.add_attachment(email.message_from_bytes(inner, policy=email.policy.default), filename="inner.eml")
    r = D.prepare_eml(outer.as_bytes(), "outer.eml")
    texts = " ".join(d["text"] for d in r["documents"].values())
    assert "Inner RFQ" in texts and "Please quote two governors." in texts


def test_prepare_inputs_one_file_text_and_passthrough_keys(tmp_path):
    p = tmp_path / "rfq.eml"
    p.write_bytes(make_eml(attachments=[("scan.pdf", "application/pdf", make_pdf([""]))]))
    out = D.prepare_inputs({"files": [str(p)], "text": "extra note", "customer": "ACME"})
    assert out["customer"] == "ACME" and out["prepared_by"] == D.PREPARED_BY and out["email"]["subject"] == "RFQ 12 Test Street"
    assert set(out["documents"]) == {"email", "email-att1", "text"}
    assert D.unreadable_summary(out) == [{"doc_id": "email-att1", "name": "scan.pdf", "reason": "needs_ocr"}]


def test_prepare_inputs_several_files_get_prefixes_and_missing_file_is_listed(tmp_path):
    a, b = tmp_path / "a.txt", tmp_path / "b.txt"
    a.write_text("alpha")
    b.write_text("beta")
    out = D.prepare_inputs({"files": [str(a), str(b), str(tmp_path / "gone.pdf")]})
    assert out["documents"]["f1-file"]["text"] == "alpha" and out["documents"]["f2-file"]["text"] == "beta"
    assert out["documents"]["f3-file"]["reason"] == "file_not_found"
    assert D.prepare_inputs({})["documents"] == {}


def test_prepared_documents_work_with_the_runner_prompt(tmp_path):
    """The adapter's output is what the runner expects: readable docs are inlined, unreadable ones are listed."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.runner.prompt import build_user_message

    p = tmp_path / "rfq.eml"
    p.write_bytes(make_eml(attachments=[("spec.pdf", "application/pdf", make_pdf(["Governor spec"])), ("scan.pdf", "application/pdf", make_pdf([""]))]))
    prepared = D.prepare_inputs({"files": [str(p)]})
    d = definition_from_dict({"agent": "t", "instructions": "x", "tools": ["submit_output"], "output": {"json_schema": {"type": "object", "properties": {"a": {"type": "string"}}}}})
    msg, notes = build_user_message(d, prepared, prepared["documents"], has_read_document=False)
    assert "Governor spec" in msg and "Please quote two governors." in msg and notes["unreadable"] == ["email-att2"]
    assert "Unreadable attachments" in msg
