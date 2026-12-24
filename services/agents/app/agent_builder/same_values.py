"""Differences that are not differences: drop the items of a "mismatches" list whose two values say the same thing.

An output array marked ``"x-drop-if-same": ["<left field>", "<right field>"]`` in the output schema (the AP agent's
``vendor_check.mismatches``: ``invoice_value`` and ``master_value``) is cleaned when ``submit_output`` receives it, BEFORE the
computed fields and the validators read it:

1. Code first (free): the two values are the same when they are equal once case, spaces, line breaks and punctuation are left out
   ("4528 Country Road\\nMiddlefield, CA 94303" and "4528 Country Road, Middlefield, CA, 94303").
2. Then ONE model call for every pair still different (abbreviations such as St / Street, Inc / Incorporated): it answers same or
   different for each. Only a clear "same" drops an item; no answer, a malformed answer or an error keeps every item.

The model call is handed in by the run (``ToolContext.same_judge``); without one (tests, the tester) only step 1 runs.
"""
from __future__ import annotations

import json
import re
from collections.abc import Mapping
from typing import Any, Awaitable, Callable, Optional

KEYWORD = "x-drop-if-same"
MAX_PAIRS = 20  # more than this in one output: the rest are kept as they are
MAX_VALUE_CHARS = 300

# pairs: [{"field", "a", "b"}] -> one bool per pair (True = the same), or None when it could not decide
SameJudge = Callable[[list[dict[str, str]]], Awaitable[Optional[list[bool]]]]

_NOT_WORD = re.compile(r"[\W_]+", re.UNICODE)


def same_text(a: Any, b: Any) -> bool:
    """Equal once case, spaces, line breaks and punctuation are left out (both non-empty)."""
    x, y = _NOT_WORD.sub("", str(a or "")).casefold(), _NOT_WORD.sub("", str(b or "")).casefold()
    return bool(x) and x == y


def _marked_lists(schema: Any, value: Any, depth: int = 0):
    """(list, left field, right field) for every array in ``value`` whose schema carries the keyword."""
    if depth > 30 or not isinstance(schema, Mapping):
        return
    keys = schema.get(KEYWORD)
    if isinstance(value, list) and isinstance(keys, list) and len(keys) == 2:
        yield value, str(keys[0]), str(keys[1])
    if isinstance(value, dict) and isinstance(schema.get("properties"), Mapping):
        for name, spec in schema["properties"].items():
            if name in value:
                yield from _marked_lists(spec, value[name], depth + 1)
    if isinstance(value, list) and isinstance(schema.get("items"), Mapping):
        for item in value:
            yield from _marked_lists(schema["items"], item, depth + 1)


async def drop_same(schema: Any, output: dict[str, Any], judge: Optional[SameJudge] = None) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """``(output with the same-value items removed, the items removed with how)``. The output is changed in place."""
    removed: list[dict[str, Any]] = []
    left_over: list[tuple[list, dict, str, str]] = []
    for items, a_key, b_key in list(_marked_lists(schema, output)):
        keep = []
        for item in items:
            if isinstance(item, dict) and same_text(item.get(a_key), item.get(b_key)):
                removed.append({**item, "by": "text"})
            else:
                keep.append(item)
                if isinstance(item, dict) and item.get(a_key) not in (None, "") and item.get(b_key) not in (None, ""):
                    left_over.append((items, item, a_key, b_key))
        items[:] = keep
    if judge is None or not left_over:
        return output, removed
    asked = left_over[:MAX_PAIRS]
    pairs = [{"field": str(item.get("field") or ""), "a": str(item[a])[:MAX_VALUE_CHARS], "b": str(item[b])[:MAX_VALUE_CHARS]}
             for _, item, a, b in asked]
    try:
        answers = await judge(pairs)
    except Exception:  # noqa: BLE001 - deciding is a nicety: when it fails, every difference stays
        answers = None
    if not isinstance(answers, list) or len(answers) != len(asked) or not all(isinstance(x, bool) for x in answers):
        return output, removed
    for (items, item, _, _), same in zip(asked, answers):
        at = next((i for i, x in enumerate(items) if x is item), None)  # the item itself, not an equal one
        if same and at is not None:
            del items[at]
            removed.append({**item, "by": "model"})
    return output, removed


JUDGE_PROMPT = (
    "You compare pairs of values taken from an invoice (a) and from a master record (b). For each pair answer true when both "
    "say the same thing (the same company, the same address, the same number), written differently: abbreviations (St/Street, "
    "Rd/Road, Inc/Incorporated, Ltd/Limited), punctuation, line breaks, case, a missing country or company suffix. Answer false when "
    "anything real differs: another street, house number, city, postcode, company or number. When unsure, answer false.\n"
    'Reply with JSON only: {"same": [true|false, ...]} with one answer per pair, in order.'
)


def parse_answers(text: Optional[str], count: int) -> Optional[list[bool]]:
    """The judge's reply as a list of ``count`` booleans, or None."""
    if not text:
        return None
    match = re.search(r"\{.*\}", text, re.DOTALL)
    try:
        data = json.loads(match.group(0) if match else text)
    except (ValueError, TypeError):
        return None
    same = data.get("same") if isinstance(data, dict) else data
    if not isinstance(same, list) or len(same) != count or not all(isinstance(x, bool) for x in same):
        return None
    return same
