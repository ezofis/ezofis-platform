"""PDF tables with their columns (docprep/tables.py). Synthetic files, no network."""
import pytest

pytest.importorskip("pymupdf")

from app.agent_builder.docprep import PrepCache, prepare_files, tables  # noqa: E402
from tests.agent_builder import docprep_support as S  # noqa: E402

OPENINGS = [
    ["Lift", "Front openings", "Rear openings"],
    ["A", "1-8", "1"],
    ["B", "1-8", ""],
    ["C", "1-8", ""],
]


def ruled_pdf(rows, *, lines=True) -> bytes:
    """One page: a line of prose, then ``rows`` set out in cells, ruled or not."""
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 60), "SCHEDULE OF EXISTING LIFTS", fontsize=11)
    xs = [72 + 150 * i for i in range(len(rows[0]) + 1)]
    ys = [80 + 24 * i for i in range(len(rows) + 1)]
    if lines:
        for y in ys:
            page.draw_line((xs[0], y), (xs[-1], y))
        for x in xs:
            page.draw_line((x, ys[0]), (x, ys[-1]))
    for r, row in enumerate(rows):
        for c, value in enumerate(row):
            if value:
                page.insert_text((xs[c] + 4, ys[r] + 16), value, fontsize=10)
    data = doc.tobytes()
    doc.close()
    return data


def read(data: bytes) -> dict:
    return prepare_files(S.files_input(("s.pdf", data)), cache=PrepCache())["documents"]["file"]


def test_an_empty_cell_stays_in_its_column():
    text = read(ruled_pdf(OPENINGS))["pages"][0]["text"]
    plain, block = text.split(tables.TABLES_TITLE)
    assert "SCHEDULE OF EXISTING LIFTS" in plain and "Rear openings" in plain  # the page's own text is all still there
    assert "| Lift | Front openings | Rear openings |" in block
    assert "| A | 1-8 | 1 |" in block and "| B | 1-8 |  |" in block


def test_text_without_ruled_tables_is_unchanged():
    for data in (S.text_pdf(), ruled_pdf(OPENINGS, lines=False)):
        assert all(tables.TABLES_TITLE not in p["text"] for p in read(data)["pages"])


def test_a_box_or_a_single_column_is_not_a_table():
    assert tables._render([["Note"], ["Keep the machine room locked"]]) == ""
    assert tables._render([["A note in a box", ""], ["over two rows", ""]]) == ""


def test_a_heading_offset_from_its_values_is_joined_to_them():
    rows = [["", "Car", "", "Rear"], ["08", None, "1-8", ""], ["09", None, "1-8", ""]]
    assert tables._render(rows).splitlines() == ["| Car | Rear |", "| 08 | 1-8 |", "| 09 | 1-8 |"]


def test_two_sparse_columns_with_their_own_headings_stay_apart():
    rows = [["Date", "Debit", "Credit"], ["1 May", "10.00", ""], ["2 May", "", "5.00"]]
    assert tables._render(rows).splitlines() == ["| Date | Debit | Credit |", "| 1 May | 10.00 |  |", "| 2 May |  | 5.00 |"]


def test_a_page_that_cannot_be_searched_for_tables_keeps_its_text():
    class Broken:
        def get_cdrawings(self):
            raise RuntimeError("boom")

    assert tables.page_tables_block(Broken()) == ""


def test_a_border_through_a_word_is_seen():
    word = [(90.0, 10.0, 130.0, 20.0, "$4,955.20")]
    assert not tables._cuts_a_word([(80, 5, 140, 25), None], word)  # inside its cell
    assert tables._cuts_a_word([(80, 5, 120, 25)], word)  # the border runs through it
    assert not tables._cuts_a_word([(80, 30, 120, 50)], word)  # another row's border says nothing about it
