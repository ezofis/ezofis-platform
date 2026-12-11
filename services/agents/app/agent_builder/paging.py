"""Cutting a page range down to the size one tool result may carry, without claiming pages the reader was not given.

A long range used to be joined and cut at the character limit while the result still reported the whole range, so a model asking for
"pages 10-26" believed it had read all of them (a requested item on page 17 of a specification was missed that way). Whole pages only; the
result says which pages are in it and where to continue.
"""
from __future__ import annotations

from typing import Any


def fit_pages(pages: list[tuple[int, str]], limit: int) -> dict[str, Any]:
    """``pages`` is the asked-for ``(number, text)`` list in order, not empty. Returns ``text``, ``pages`` ``[first, last]`` actually
    returned, ``truncated`` and, when something asked for is missing, ``next_page`` and a ``note`` saying so."""
    blocks: list[str] = []
    size = 0
    for number, text in pages:
        block = f"[page {number}]\n{text}"
        add = len(block) + (2 if blocks else 0)
        if blocks and size + add > limit:
            break
        blocks.append(block)
        size += add
    first, last = pages[0][0], pages[len(blocks) - 1][0]
    text = "\n\n".join(blocks)
    cut = len(text) > limit  # one page larger than the limit on its own: only its start fits
    out: dict[str, Any] = {"text": text[:limit], "pages": [first, last], "truncated": cut or len(blocks) < len(pages)}
    notes = []
    if cut:
        notes.append(f"Page {first} is longer than one read can carry, so only its start is here.")
    if len(blocks) < len(pages):
        out["next_page"] = pages[len(blocks)][0]
        notes.append(f"Only pages {first}-{last} are here, not {first}-{pages[-1][0]}. The rest has NOT been read: call again with "
                     f"page_start={out['next_page']} and page_end={pages[-1][0]}.")
    if notes:
        out["note"] = " ".join(notes)
    return out


def page_ranges(pages: list[tuple[int, str]], limit: int) -> list[tuple[int, int]]:
    """The ``(first, last)`` page ranges that read all of ``pages``, one ``fit_pages`` call each."""
    ranges: list[tuple[int, int]] = []
    done = 0
    while done < len(pages):
        got = fit_pages(pages[done:], limit)
        first, last = got["pages"]
        ranges.append((first, last))
        done = next((i for i, (number, _) in enumerate(pages) if number > last), len(pages))
    return ranges
