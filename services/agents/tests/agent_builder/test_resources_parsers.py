"""Parsers, chunker, number parsing: no database, no network."""
import pytest

from app.agent_builder.resources.chunker import chunk_blocks
from app.agent_builder.resources.models import Block
from app.agent_builder.resources.parsers import ParseError, detect_header, parse_csv, parse_docx, parse_file, parse_pdf, parse_text, parse_xlsx
from app.agent_builder.resources.textutil import norm_header, parse_number
from tests.agent_builder.resource_fixtures import PRICE_ROWS, RULE_SHEETS, make_docx, make_pdf, make_xlsx


def test_pdf_text_layer_pages_and_sections():
    data = make_pdf(["INTRODUCTION\nThis manual explains clutch limits.\n\nSecond paragraph here.", "2.1 Limits\nWidth must be below 48 inches."])
    r = parse_pdf(data)
    assert r.page_count == 2 and not r.warnings
    assert any(b.kind == "heading" and b.text == "INTRODUCTION" and b.page == 1 for b in r.blocks)
    assert any("48 inches" in b.text and b.page == 2 for b in r.blocks)


def test_pdf_scanned_page_gets_needs_ocr_warning_and_parse_continues():
    r = parse_pdf(make_pdf(["Page one has text, plenty of it to count.", "", "Page three also has text for sure."]))
    assert [w.page for w in r.warnings if w.code == "needs_ocr"] == [2]
    assert {b.page for b in r.blocks} == {1, 3}


def test_pdf_all_pages_scanned():
    r = parse_pdf(make_pdf(["", ""]))
    assert {w.code for w in r.warnings} == {"needs_ocr", "all_pages_need_ocr"} and not r.blocks


def test_docx_paragraphs_headings_and_tables():
    data = make_docx([("h1", "Scope"), ("p", "Applies to all doors."), ("table", [["Rule ID", "Text"], ["R1", "Do this"], ["R2", "Do that"]])])
    r = parse_docx(data)
    assert [b.kind for b in r.blocks] == ["heading", "paragraph", "table"]
    t = r.tables[0]
    assert t.header == ["Rule ID", "Text"] and t.rows == [["R1", "Do this"], ["R2", "Do that"]] and t.section == "Scope"
    assert t.row_numbers == [2, 3]


def test_xlsx_every_sheet_and_header_detection():
    r = parse_xlsx(make_xlsx(RULE_SHEETS))
    names = [t.name for t in r.tables]
    assert names == ["Decision Rules", "Review Triggers", "Required Inputs"]  # START HERE has no table
    dr = r.tables[0]
    assert dr.header[:3] == ["Rule ID", "Category", "Trigger / Spec Says"]
    assert dr.row_numbers[0] == 5  # title rows skipped, real sheet row numbers kept
    assert any(b.kind == "paragraph" and "DETERMINISTIC" in b.text for b in r.blocks)


def test_xlsx_rejects_garbage():
    with pytest.raises(ParseError):
        parse_xlsx(b"not a workbook")


def test_csv_semicolon_and_encoding():
    r = parse_csv("code;name;price\nA1;Ünit;1,50\nB2;Other;2,00\n".encode("latin-1"))
    assert r.tables[0].header == ["code", "name", "price"] and len(r.tables[0].rows) == 2
    assert r.tables[0].rows[0][1] == "Ünit"


def test_text_and_markdown():
    r = parse_text(b"# Title\n\nfirst para\nsame para\n\n## Sub\nbody", markdown=True)
    assert [(b.kind, b.text) for b in r.blocks] == [("heading", "Title"), ("paragraph", "first para\nsame para"), ("heading", "Sub"), ("paragraph", "body")]


def test_parse_file_dispatch_and_errors():
    assert parse_file(b"hello", "a.txt").file_type == "txt"
    with pytest.raises(ParseError, match="Unsupported"):
        parse_file(b"x", "a.doc")
    with pytest.raises(ParseError, match="empty"):
        parse_file(b"", "a.txt")


def test_detect_header_skips_titles():
    grid = [["Title", None, None], [None] * 3, ["a", "b", "c"], [1, 2, 3]]
    assert detect_header(grid) == 2


def test_chunker_sections_overlap_and_pages():
    para = " ".join(f"w{i}" for i in range(700))
    chunks = chunk_blocks([Block("heading", "A"), Block("paragraph", para, page=3), Block("heading", "B"), Block("paragraph", "short text", page=4)], size=280, overlap=40)
    a = [c for c in chunks if c["section"] == "A"]
    assert len(a) == 3 and all(c["page"] == 3 for c in a)
    assert a[0]["text"].split()[-40:] == a[1]["text"].split()[:40]  # overlap
    assert max(len(c["text"].split()) for c in a) <= 280 + 40  # new text up to size, plus the overlap seed
    b = [c for c in chunks if c["section"] == "B"]
    assert len(b) == 1 and b[0]["text"] == "short text" and b[0]["page"] == 4
    assert all("w699" not in c["text"] for c in b)  # sections never mix


def test_chunker_validates_args():
    with pytest.raises(ValueError):
        chunk_blocks([], size=10, overlap=10)


@pytest.mark.parametrize("raw,expected", [
    ("$1,234.50", "1234.50"), ("CAD 99", "99"), ("(5.00)", "-5.00"), ("1 500,00", "1500.00"),
    ("1.234,56 €", "1234.56"), ("12,5", "12.5"), ("1,234", "1234"), ("-7", "-7"), (3.5, "3.5"), ("1,234,567.89", "1234567.89"),
])
def test_parse_number(raw, expected):
    assert str(parse_number(raw)) == expected


@pytest.mark.parametrize("raw", ["n/a", "", "12 apples", None, True])
def test_parse_number_rejects(raw):
    assert parse_number(raw) is None


def test_norm_header():
    assert norm_header(" Rule-ID ") == norm_header("rule_id") == "rule_id"


def test_control_characters_are_removed():
    # a real price-list PDF had NUL bytes in its text layer; PostgreSQL text/jsonb reject them
    r = parse_text(b"alpha\x00beta\x07 gamma")
    assert r.blocks[0].text == "alphabeta gamma"
    assert parse_csv(b"a,b\nx\x00y,2\n").tables[0].rows[0][0] == "xy"
