"""Section-aware chunking: ~280 words of new text per chunk plus a 40-word overlap seed from the previous chunk
(so a chunk is at most size + overlap words).

Same idea as ``app/knowledge/ingestion.py`` (whitespace words, overlapping
windows) but a heading starts a new chunk, text never mixes two sections, and each
chunk records the page and section it came from. A chunk is
``{"text", "page", "section", "meta"}`` (the shape ``add_chunks`` takes).
"""
from __future__ import annotations

from typing import Any, Iterable, Optional

from app.agent_builder.resources.models import Block, TableData
from app.agent_builder.resources.textutil import cell_text

DEFAULT_CHUNK_WORDS = 280
DEFAULT_OVERLAP_WORDS = 40


def _windows(text: str, size: int) -> list[str]:
    """Split a long paragraph/table at line boundaries first, then at words."""
    out: list[str] = []
    cur: list[str] = []
    n = 0
    for line in text.split("\n"):
        w = line.split()
        if len(w) > size:
            if cur:
                out.append("\n".join(cur))
                cur, n = [], 0
            for i in range(0, len(w), size):
                out.append(" ".join(w[i:i + size]))
            continue
        if n + len(w) > size and cur:
            out.append("\n".join(cur))
            cur, n = [], 0
        cur.append(line)
        n += len(w)
    if cur:
        out.append("\n".join(cur))
    return out


def chunk_blocks(
    blocks: Iterable[Block],
    *,
    size: int = DEFAULT_CHUNK_WORDS,
    overlap: int = DEFAULT_OVERLAP_WORDS,
    skip_table_indexes: Optional[set[int]] = None,
) -> list[dict[str, Any]]:
    if size <= 0 or overlap < 0 or overlap >= size:
        raise ValueError("size must be > 0 and 0 <= overlap < size")
    skip = skip_table_indexes or set()
    chunks: list[dict[str, Any]] = []
    section: Optional[str] = None
    pieces: list[tuple[str, Optional[int]]] = []  # (text, page) in the current section

    def flush() -> None:
        nonlocal pieces
        if not pieces:
            return
        cur: list[str] = []
        cur_words = 0
        cur_page: Optional[int] = None
        has_new = False  # cur holds content beyond the overlap seed
        tail: list[str] = []

        def emit() -> None:
            nonlocal cur, cur_words, cur_page, tail, has_new
            body = "\n\n".join(cur).strip()
            if body:
                words = body.split()
                tail = words[-overlap:] if overlap else []
                chunks.append({"text": body, "page": cur_page, "section": section, "meta": {"words": len(words)}})
            cur, cur_words, cur_page, has_new = [], 0, None, False

        for text, page in pieces:
            for part in _windows(text, size):
                n = len(part.split())
                if has_new and cur_words + n > size:
                    emit()
                    if tail:
                        cur = [" ".join(tail)]
                        cur_words = len(tail)
                if cur_page is None:
                    cur_page = page
                cur.append(part)
                cur_words += n
                has_new = True
        if has_new:
            emit()
        pieces = []

    for b in blocks:
        if b.kind == "heading":
            flush()
            section = b.text
            continue
        if b.kind == "table" and b.table_index in skip:
            continue
        if b.text.strip():
            pieces.append((b.text, b.page))
    flush()
    # page of a section's chunks that carry no page of their own: keep None
    for i, c in enumerate(chunks):
        c["meta"]["chunk"] = i
    return chunks


def chunk_rows(
    table: TableData,
    *,
    size: int = DEFAULT_CHUNK_WORDS,
    row_text: Optional[Any] = None,
    first_row_label: str = "rows",
) -> list[dict[str, Any]]:
    """Chunks of whole table rows (never split a row), grouped up to ``size`` words.
    ``meta`` records the source row numbers so a hit can be traced back."""
    lines: list[tuple[str, int]] = []
    for r, num in zip(table.rows, table.row_numbers):
        if row_text is not None:
            t = row_text(r)
        else:
            t = " | ".join(f"{h}: {cell_text(c)}" for h, c in zip(table.header, r) if cell_text(c) != "")
        if t:
            lines.append((t, num))
    return chunk_lines(lines, section=table.name, page=table.page, size=size)


def chunk_lines(lines: list[tuple[str, int]], *, section: Optional[str], page: Optional[int] = None,
                size: int = DEFAULT_CHUNK_WORDS, extra_meta: Optional[dict[str, Any]] = None) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    cur: list[tuple[str, int]] = []
    n = 0

    def emit() -> None:
        nonlocal cur, n
        if cur:
            meta = {"rows": [cur[0][1], cur[-1][1]], "row_count": len(cur), **(extra_meta or {})}
            out.append({"text": "\n".join(t for t, _ in cur), "page": page, "section": section, "meta": meta})
        cur, n = [], 0

    for t, num in lines:
        w = len(t.split())
        if cur and n + w > size:
            emit()
        cur.append((t, num))
        n += w
    emit()
    return out
