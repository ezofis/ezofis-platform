"""Plain data classes shared by the resource parsers, chunker and importers."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass
class Warn:
    """A non-fatal finding. ``code`` is machine readable, ``message`` is for people."""

    code: str
    message: str
    page: Optional[int] = None
    sheet: Optional[str] = None
    row: Optional[int] = None

    def as_dict(self) -> dict[str, Any]:
        return {k: v for k, v in self.__dict__.items() if v is not None}


@dataclass
class TableData:
    """One table (an Excel/CSV sheet, a DOCX table, a PDF table).

    ``rows`` holds only data rows (header removed); ``row_numbers[i]`` is the
    1-based row number of ``rows[i]`` in the source (sheet row, CSV line, table row)
    so warnings can point at it. Cells are str/int/float/None.
    """

    name: str
    header: list[str]
    rows: list[list[Any]]
    row_numbers: list[int]
    page: Optional[int] = None
    section: Optional[str] = None

    def column_index(self, header_name: str) -> Optional[int]:
        from app.agent_builder.resources.textutil import norm_header

        target = norm_header(header_name)
        for i, h in enumerate(self.header):
            if norm_header(h) == target:
                return i
        return None


@dataclass
class Block:
    """A piece of flowing text in reading order.

    kind: ``heading`` | ``paragraph`` | ``table`` (a rendered table; ``table_index``
    points into ``ParseResult.tables``).
    """

    kind: str
    text: str
    page: Optional[int] = None
    level: int = 1
    table_index: Optional[int] = None


@dataclass
class ParseResult:
    blocks: list[Block] = field(default_factory=list)
    tables: list[TableData] = field(default_factory=list)
    warnings: list[Warn] = field(default_factory=list)
    page_count: Optional[int] = None
    file_type: str = ""
