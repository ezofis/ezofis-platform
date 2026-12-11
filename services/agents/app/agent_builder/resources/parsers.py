"""Parsers for resource files: PDF, DOCX, XLSX/CSV, TXT/MD and images.

OCR only when the caller passes a reader (``docprep.ocr.OcrReader``): scanned PDF pages and images are then read through
the platform OCR service. Without a reader, a page without a text layer produces a ``needs_ocr`` warning and the parse
continues. Every parser returns a
``ParseResult`` with reading-order ``blocks``, structured ``tables`` and
``warnings``; the chunker and the rule-book / price-book importers work on that.
"""
from __future__ import annotations

import csv
import io
import math
import re
from typing import Any, Optional

from app.agent_builder.resources.models import Block, ParseResult, TableData, Warn
from app.agent_builder.resources.textutil import cell_text, clean_text

IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".tif", ".tiff")
SUPPORTED_EXTENSIONS = (".pdf", ".docx", ".xlsx", ".xlsm", ".csv", ".tsv", ".txt", ".md", ".markdown", *IMAGE_EXTENSIONS)
MIN_TEXT_CHARS_PER_PAGE = 20


class ParseError(ValueError):
    """The file cannot be parsed; the message is safe to show to the uploader."""


def parse_file(data: bytes, filename: str, ocr: Optional[Any] = None) -> ParseResult:
    name = (filename or "").lower()
    ext = name[name.rfind("."):] if "." in name else ""
    if not data:
        raise ParseError("The file is empty.")
    if ext == ".pdf":
        return parse_pdf(data, ocr=ocr)
    if ext in IMAGE_EXTENSIONS:
        return parse_image(data, ext, ocr)
    if ext == ".docx":
        return parse_docx(data)
    if ext in (".xlsx", ".xlsm"):
        return parse_xlsx(data)
    if ext in (".csv", ".tsv"):
        return parse_csv(data, delimiter="\t" if ext == ".tsv" else None)
    if ext in (".txt", ".md", ".markdown"):
        return parse_text(data, markdown=ext != ".txt")
    raise ParseError(
        f"Unsupported file type '{ext or filename}'. Supported: {', '.join(SUPPORTED_EXTENSIONS)}. "
        "Legacy .doc/.xls files must be saved as .docx/.xlsx first."
    )


# --------------------------------------------------------------- helpers
def detect_header(grid: list[list[Any]]) -> int:
    """Index of the header row in ``grid`` (rows of cells): the first row that is
    (nearly) as wide as the table and made of text cells. Title rows above it are
    skipped. Falls back to 0."""
    widths = [sum(1 for c in row if cell_text(c) != "") for row in grid[:40]]
    if not widths or max(widths) == 0:
        return 0
    target = max(2, math.ceil(0.6 * max(widths))) if max(widths) >= 2 else 1
    for i, row in enumerate(grid[:40]):
        cells = [c for c in row if cell_text(c) != ""]
        if len(cells) >= target and all(isinstance(c, str) or not isinstance(c, (int, float, bool)) for c in cells):
            return i
    return 0


def _unique_header(raw: list[Any]) -> list[str]:
    out: list[str] = []
    seen: dict[str, int] = {}
    for i, h in enumerate(raw):
        t = cell_text(h) or f"column_{i + 1}"
        n = seen.get(t.lower(), 0)
        seen[t.lower()] = n + 1
        out.append(t if n == 0 else f"{t}_{n + 1}")
    return out


def grid_to_table(name: str, grid: list[list[Any]], *, first_row_number: int = 1, page: Optional[int] = None,
                  section: Optional[str] = None, header_index: Optional[int] = None) -> tuple[Optional[TableData], list[str]]:
    """(table, preamble_lines). ``preamble_lines`` are the text of rows above the header
    (sheet titles / notes). Returns (None, lines) when there is no data row."""
    grid = [list(r) for r in grid]
    if grid and max(sum(1 for c in row if cell_text(c) != "") for row in grid) < 2:
        # a single column of text is prose, not a table
        return None, [t for t in (" ".join(cell_text(c) for c in row).strip() for row in grid) if t]
    hi = detect_header(grid) if header_index is None else header_index
    preamble = [" ".join(t for t in (cell_text(c) for c in row) if t) for row in grid[:hi]]
    preamble = [p for p in preamble if p]
    if hi >= len(grid):
        return None, preamble
    header_raw = grid[hi]
    last = max((i for i, c in enumerate(header_raw) if cell_text(c) != ""), default=-1)
    # widen to the widest data row so no column is lost
    width = max([last + 1] + [max((i for i, c in enumerate(r) if cell_text(c) != ""), default=-1) + 1 for r in grid[hi + 1:]])
    header = _unique_header((header_raw + [None] * width)[:width])
    rows, nums = [], []
    for off, r in enumerate(grid[hi + 1:], start=hi + 1):
        r = (list(r) + [None] * width)[:width]
        if all(cell_text(c) == "" for c in r):
            continue
        rows.append([c.strip() if isinstance(c, str) else c for c in r])
        nums.append(first_row_number + off)
    if not rows:
        return None, preamble
    return TableData(name=name, header=header, rows=rows, row_numbers=nums, page=page, section=section), preamble


def render_table_text(t: TableData, max_rows: Optional[int] = None) -> str:
    """One line per row: ``Header: value | Header: value`` (empty cells skipped)."""
    lines = []
    for r in t.rows[:max_rows]:
        parts = [f"{h}: {cell_text(c)}" for h, c in zip(t.header, r) if cell_text(c) != ""]
        if parts:
            lines.append(" | ".join(parts))
    return "\n".join(lines)


# ------------------------------------------------------------------ xlsx
def parse_xlsx(data: bytes) -> ParseResult:
    import openpyxl

    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True, read_only=False)
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Not a readable Excel workbook ({type(exc).__name__}).") from exc
    res = ParseResult(file_type="xlsx")
    for ws in wb.worksheets:
        if ws.sheet_state != "visible":
            res.warnings.append(Warn("hidden_sheet", f"Sheet '{ws.title}' is hidden; it was still read.", sheet=ws.title))
        grid = [list(r) for r in ws.iter_rows(values_only=True)]
        while grid and all(cell_text(c) == "" for c in grid[-1]):
            grid.pop()
        if not grid:
            res.warnings.append(Warn("empty_sheet", f"Sheet '{ws.title}' has no content.", sheet=ws.title))
            continue
        table, pre = grid_to_table(ws.title, grid, section=ws.title)
        res.blocks.append(Block("heading", ws.title, level=1))
        for line in pre:
            res.blocks.append(Block("paragraph", line))
        if table is None:
            continue
        res.tables.append(table)
        res.blocks.append(Block("table", render_table_text(table), table_index=len(res.tables) - 1))
    return res


# ------------------------------------------------------------------- csv
def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16"):
        try:
            return data.decode(enc)
        except UnicodeError:
            continue
    return data.decode("latin-1")


def parse_csv(data: bytes, delimiter: Optional[str] = None) -> ParseResult:
    text = clean_text(_decode(data))
    if delimiter is None:
        try:
            delimiter = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|").delimiter
        except csv.Error:
            delimiter = ","
    grid = [row for row in csv.reader(io.StringIO(text), delimiter=delimiter)]
    res = ParseResult(file_type="csv")
    table, pre = grid_to_table("csv", grid)
    for line in pre:
        res.blocks.append(Block("paragraph", line))
    if table is None:
        res.warnings.append(Warn("empty_table", "The CSV file has a header but no data rows."))
        return res
    res.tables.append(table)
    res.blocks.append(Block("table", render_table_text(table), table_index=0))
    return res


# ------------------------------------------------------------------ text
_MD_HEADING = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")


def parse_text(data: bytes, markdown: bool = False) -> ParseResult:
    text = clean_text(_decode(data)).replace("\r\n", "\n").replace("\r", "\n")
    res = ParseResult(file_type="md" if markdown else "txt")
    para: list[str] = []

    def flush() -> None:
        if para:
            res.blocks.append(Block("paragraph", "\n".join(para).strip()))
            para.clear()

    for line in text.split("\n"):
        m = _MD_HEADING.match(line) if markdown else None
        if m:
            flush()
            res.blocks.append(Block("heading", m.group(2), level=len(m.group(1))))
        elif not line.strip():
            flush()
        else:
            para.append(line)
    flush()
    return res


# ------------------------------------------------------------------ docx
def parse_docx(data: bytes) -> ParseResult:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    try:
        doc = docx.Document(io.BytesIO(data))
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Not a readable Word document ({type(exc).__name__}).") from exc
    res = ParseResult(file_type="docx")
    section: Optional[str] = None
    n_tables = 0
    used_names: set[str] = set()
    for child in doc.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            p = Paragraph(child, doc)
            text = clean_text(p.text).strip()
            if not text:
                continue
            style = (p.style.name if p.style is not None else "") or ""
            m = re.match(r"(?i)heading\s*(\d+)", style)
            if m or style.lower() == "title":
                section = text
                res.blocks.append(Block("heading", text, level=int(m.group(1)) if m else 1))
            else:
                res.blocks.append(Block("paragraph", text))
        elif tag == "tbl":
            n_tables += 1
            t = Table(child, doc)
            grid = [[_dedupe_merged(c) for c in _row_cells(row)] for row in t.rows]
            label = f"{section} (table {n_tables})" if section and section in used_names else (section or f"table {n_tables}")
            used_names.add(label)
            table, pre = grid_to_table(label, grid, section=section, header_index=0)
            if table is None:
                continue
            res.tables.append(table)
            res.blocks.append(Block("table", render_table_text(table), table_index=len(res.tables) - 1))
    return res


def _row_cells(row: Any) -> list[Any]:
    # merged cells repeat the same underlying cell object: keep each once
    out, seen = [], set()
    for c in row.cells:
        key = id(c._tc)
        if key in seen:
            out.append(None)
            continue
        seen.add(key)
        out.append(c)
    return out


def _dedupe_merged(cell: Any) -> str:
    return "" if cell is None else clean_text(cell.text).strip()


# ------------------------------------------------------------------- pdf
_NUMBERED_HEADING = re.compile(r"^(\d+(\.\d+){0,3}|[A-Z]|[IVX]+)[.)]?\s+\S.{0,90}$")


def _looks_like_heading(line: str) -> bool:
    s = line.strip()
    if not s or len(s) > 90 or s.endswith((".", ",", ";", ":")):
        return False
    letters = [c for c in s if c.isalpha()]
    if len(letters) >= 4 and all(c.isupper() for c in letters):
        return True
    return bool(_NUMBERED_HEADING.match(s)) and len(s.split()) <= 12 and not s[0].islower() and s[:3].strip()[0].isdigit()


def parse_image(data: bytes, ext: str, ocr: Optional[Any] = None) -> ParseResult:
    """An image (every frame of a TIFF) is turned into a PDF and read like a scanned one."""
    import fitz

    try:
        with fitz.open(stream=data, filetype=ext.lstrip(".")) as img:
            pdf = img.convert_to_pdf()
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Not a readable image ({type(exc).__name__}).") from exc
    res = parse_pdf(pdf, extract_tables=False, ocr=ocr)
    res.file_type = ext.lstrip(".")
    return res


def _add_text(res: ParseResult, text: str, page: int) -> None:
    para: list[str] = []

    def flush() -> None:
        if para:
            res.blocks.append(Block("paragraph", " ".join(para), page=page))
            para.clear()

    for line in text.split("\n"):
        if not line.strip():
            flush()
        elif _looks_like_heading(line):
            flush()
            res.blocks.append(Block("heading", line.strip(), page=page, level=2))
        else:
            para.append(line.strip())
    flush()


def _read_scans(res: ParseResult, pdf: Any, pages: list[int], ocr: Any) -> None:
    """Replace the ``needs_ocr`` warning of every scanned page the OCR service could read with its text."""
    from app.agent_builder.docprep.textlayer import _page_has_images, _single_page_pdf

    scans = [p for p in pages if _page_has_images(pdf[p - 1])]
    over = len(scans) - ocr.max_pages
    if over > 0:
        res.warnings.append(Warn("ocr_page_limit", f"{over} scanned page(s) were not read: the OCR limit is {ocr.max_pages} pages per file."))
        scans = scans[: ocr.max_pages]
    results = ocr.read_many([(p, _single_page_pdf(pdf, p - 1), f"page-{p}.pdf", "application/pdf") for p in scans])
    done: set[int] = set()
    failed = 0
    for page, text in sorted(results.items()):
        if not isinstance(text, str):
            failed += 1
            continue
        text = clean_text(text)
        if not text.strip():
            continue
        _add_text(res, text, page)
        done.add(page)
    res.warnings = [w for w in res.warnings if not (w.code == "needs_ocr" and w.page in done)]
    res.warnings += [Warn("ocr_used", f"Page {p} was read by OCR; check numbers and names.", page=p) for p in sorted(done)]
    if failed:
        res.warnings.append(Warn("ocr_failed", f"The OCR service could not read {failed} scanned page(s)."))
    res.blocks.sort(key=lambda b: b.page or 0)  # stable: reading order within a page is kept


def parse_pdf(data: bytes, extract_tables: bool = True, ocr: Optional[Any] = None) -> ParseResult:
    import fitz  # pymupdf

    try:
        pdf = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:  # noqa: BLE001
        raise ParseError(f"Not a readable PDF ({type(exc).__name__}).") from exc
    if pdf.needs_pass:
        raise ParseError("The PDF is password protected.")
    res = ParseResult(file_type="pdf", page_count=pdf.page_count)
    no_text_pages: list[int] = []
    for pno, page in enumerate(pdf, start=1):
        text = clean_text(page.get_text("text") or "")
        if len(text.strip()) < MIN_TEXT_CHARS_PER_PAGE:
            no_text_pages.append(pno)
            res.warnings.append(Warn("needs_ocr", f"Page {pno} has no text layer (scanned image?). It needs OCR.", page=pno))
            continue
        if extract_tables:
            try:
                for ti, tab in enumerate(page.find_tables().tables, start=1):
                    grid = [[cell_text(c) for c in row] for row in tab.extract()]
                    table, _ = grid_to_table(f"page {pno} table {ti}", grid, page=pno, header_index=0)
                    if table is not None and len(table.header) >= 2:
                        res.tables.append(table)
            except Exception:  # noqa: BLE001 - table detection is best effort
                res.warnings.append(Warn("table_detection_failed", f"Tables on page {pno} could not be detected.", page=pno))
        _add_text(res, text, pno)
    if ocr is not None and no_text_pages:
        _read_scans(res, pdf, no_text_pages, ocr)
        no_text_pages = [w.page for w in res.warnings if w.code == "needs_ocr"]
    if no_text_pages and len(no_text_pages) == pdf.page_count:
        res.warnings.append(Warn("all_pages_need_ocr", "No page has a text layer; run the document through OCR first."))
    return res
