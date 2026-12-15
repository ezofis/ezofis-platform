"""Ruled tables of a PDF page, written with their columns.

A page's plain text lists the cells one after another, so an empty cell simply disappears and the reader cannot tell which
column a value belongs to. The block built here is added after the page's text (which stays exactly as it was): one line per
row, cells separated by ``|``, empty cells kept empty.
"""
from __future__ import annotations

from typing import Any

TABLES_TITLE = "[Tables on this page, with their columns. Same content as the text above; an empty cell is empty in the document]"
MAX_TABLE_CHARS_PER_PAGE = 6000  # a longer table is left to the plain text: cut in half it would mislead


def _cell(value: Any) -> str:
    return " ".join(str(value or "").replace("|", "/").split())


def _join_offset_headings(grid: list[list[str]]) -> list[list[str]]:
    """A heading whose cell borders differ from the body's lands in a column of its own, next to its values. Such a pair
    (one column holds only the heading, its neighbour everything but) is one column. Two columns that each have a heading
    stay apart, however sparse (debit and credit)."""
    i = 0
    while i + 1 < len(grid[0]):
        head_a, head_b = grid[0][i], grid[0][i + 1]
        body_a = any(row[i] for row in grid[1:])
        body_b = any(row[i + 1] for row in grid[1:])
        if (head_a and not body_a and not head_b and body_b) or (head_b and not body_b and not head_a and body_a):
            for row in grid:
                row[i] = row[i] or row[i + 1]
                del row[i + 1]
        i += 1
    return grid


def _render(rows: list[list[Any]]) -> str:
    """"" for what is not really a table: a single row, or content in one column only (boxes and page frames)."""
    grid = [[_cell(c) for c in row] for row in rows]
    grid = [row for row in grid if any(row)]
    if len(grid) < 2:
        return ""
    width = max(len(row) for row in grid)
    grid = [row + [""] * (width - len(row)) for row in grid]
    keep = [i for i in range(width) if any(row[i] for row in grid)]
    grid = _join_offset_headings([[row[i] for i in keep] for row in grid])
    if sum(1 for i in range(len(grid[0])) if sum(1 for row in grid if row[i]) >= 2) < 2:
        return ""
    return "\n".join("| " + " | ".join(row) + " |" for row in grid)


def _has_grid(page: Any) -> bool:
    """Tables are found from their ruling lines. Looking for them costs far more than this count, so a page with fewer lines
    than the smallest table (two columns, two rows: three lines each way) is skipped."""
    across = down = 0
    for path in page.get_cdrawings():
        for item in path["items"]:
            if item[0] == "l":
                (x0, y0), (x1, y1) = item[1], item[2]
                across += abs(y1 - y0) < 1 and abs(x1 - x0) > 20
                down += abs(x1 - x0) < 1 and abs(y1 - y0) > 8
            elif item[0] == "re":
                x0, y0, x1, y1 = item[1]
                wide, tall = abs(x1 - x0) > 20, abs(y1 - y0) > 8
                across += 2 if wide and tall else int(wide and abs(y1 - y0) < 2)
                down += 2 if wide and tall else int(tall and abs(x1 - x0) < 2)
        if across >= 3 and down >= 3:
            return True
    return False


CUT_POINTS = 2.0  # how far a word must reach past both sides of a cell border to count as cut by it


def _cuts_a_word(cells: list[Any], words: list[Any]) -> bool:
    """Where a found cell border runs through the text, a value comes out cut ("$4,955.2" for "$4,955.20") or in two
    cells. Such a table is not used: the plain text has the value right."""
    for cell in cells:
        if not cell:
            continue
        x0, top, x1, bottom = cell
        for word in words:
            if top < (word[1] + word[3]) / 2 < bottom:
                if any(word[0] < edge - CUT_POINTS and word[2] > edge + CUT_POINTS for edge in (x0, x1)):
                    return True
    return False


def page_tables_block(page: Any) -> str:
    """The tables of one PyMuPDF page as text, or "" when it has none. Detection is best effort and never raises."""
    try:
        if not _has_grid(page):
            return ""
        blocks: list[str] = []
        size = 0
        words = page.get_text("words")
        for table in page.find_tables().tables:
            if _cuts_a_word(table.cells, words):
                continue
            text = _render(table.extract())
            if not text or size + len(text) > MAX_TABLE_CHARS_PER_PAGE:
                continue
            blocks.append(text)
            size += len(text)
    except Exception:  # noqa: BLE001 - the plain text is already there
        return ""
    return f"{TABLES_TITLE}\n" + "\n\n".join(blocks) if blocks else ""
