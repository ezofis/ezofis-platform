"""Platform functions available in every validator expression.

Declared once as typed overloads (one per concrete type: the library's DYN does
not accept doubles) and implemented here as *closures built per evaluation*, so
``lookup`` and ``has_rule`` can only see the tenant's data of that evaluation.

Money is integer cents only. Half-up rounding is ours (``Decimal``), never float
arithmetic.

    money(x)                 dollars (int or double) -> integer cents
    round2(x)                round half up to 2 decimals (double)
    round2_div(a, b)         integer a / b rounded half up (away from zero), ints
    sum_by(list, field)      sum of a numeric field of each item (double)
    sum_by(list, qty, price) sum of qty * money(price) -> integer cents
    count(list)              number of items
    lookup(table, key)       value of an exact row; error when the row is absent
    has_row(table, key)      true when the table has an exact row for the key, false when not (never an error for
                             a missing row; an unknown table is still an error). Use it to guard `lookup`.
    clip(text, n)            text cut to at most n characters, ending in '...' when cut (display strings only)
    same_text(a, b)          the two texts are equal ignoring case, leading/trailing spaces and repeated inner spaces
                             ("INV-1001" and " inv-1001 "); false when either is empty
    iso_date(text, order)    a printed date as YYYY-MM-DD ('' when it is not a real date). 2026-12-05, 05-Dec-26, December 5, 2026
                             and numeric dates (12/05/26, 05.12.2026); a numeric date with both parts <= 12 is read in
                             `order` ('DMY' or 'MDY'); a part over 12 decides by itself; a two-digit year is 20yy
    date_order(texts, dflt)  'DMY' or 'MDY': the order the numeric dates in `texts` show where a part is over 12
                             (20/05/26 -> DMY, 05/20/26 -> MDY; most such dates win), else `dflt`
    add_days(date, n)        a YYYY-MM-DD date plus n days, as YYYY-MM-DD ('' when the date is not YYYY-MM-DD)
    name_similarity(a, b)    0..1, how alike two company names are, ignoring case, punctuation, spaces and
                             Ltd/Inc/LLC/The (letter pairs); a different first word caps it at 0.5; 0 when one is empty
    has_number(entry, n)     some value of the entry, or of the rows of its lists, is the number n ("1,000.00" is 1000)
    whole_documents_read()   every page of the documents too long for the prompt has been read in this run (true outside a run)
    named_pages_read(terms)  every page of those documents that names one of the words has been read (true outside a run)
    terms_addressed(terms, matched, excluded)
                             every name in `terms` ("name: words | other words") that the documents mention is the `category` of a
                             `matched` row, or named by an `excluded` row with evidence from a page that mentions it (true outside a run)
    has_rule(output, id)     does the output cite the rule id: in a `rule_ids` list or a
                             `warnings[].rule` field, at any depth (no other string counts)
"""
from __future__ import annotations

import math
import re
import time
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Callable, Mapping

from app.agent_builder import run_facts
from app.agent_builder.validators.engine import Deadline, EvalContext, PlatformFunctionError

INT64_MAX = 2**63 - 1


@dataclass(frozen=True)
class FunctionSpec:
    name: str
    overloads: tuple[tuple[tuple[str, ...], str], ...]  # ((param tokens), return token)


FUNCTION_SPECS: tuple[FunctionSpec, ...] = (
    FunctionSpec("money", ((("int",), "int"), (("double",), "int"))),
    FunctionSpec("round2", ((("int",), "double"), (("double",), "double"))),
    FunctionSpec("round2_div", ((("int", "int"), "int"),)),
    FunctionSpec("sum_by", ((("list", "string"), "double"), (("list", "string", "string"), "int"))),
    FunctionSpec("count", ((("list",), "int"),)),
    FunctionSpec(
        "lookup",
        ((("string", "string"), "dyn"), (("string", "int"), "dyn"), (("string", "double"), "dyn")),
    ),
    FunctionSpec(
        "has_row",
        ((("string", "string"), "bool"), (("string", "int"), "bool"), (("string", "double"), "bool")),
    ),
    FunctionSpec("has_rule", ((("map", "string"), "bool"),)),
    FunctionSpec("whole_documents_read", (((), "bool"),)),
    FunctionSpec("terms_addressed", ((("list", "list", "list"), "bool"),)),
    FunctionSpec("named_pages_read", ((("list",), "bool"),)),
    FunctionSpec("clip", ((("string", "int"), "string"),)),
    FunctionSpec("same_text", ((("string", "string"), "bool"),)),
    FunctionSpec("iso_date", ((("string", "string"), "string"),)),
    FunctionSpec("date_order", ((("list", "string"), "string"),)),
    FunctionSpec("add_days", ((("string", "int"), "string"),)),
    FunctionSpec("name_similarity", ((("string", "string"), "double"),)),
    FunctionSpec("has_number", ((("map", "double"), "bool"), (("map", "int"), "bool"))),
)
FUNCTION_NAMES = frozenset(s.name for s in FUNCTION_SPECS)

_CENT = Decimal("0.01")


def _plain(x: Any) -> Any:
    return x.plain_value() if hasattr(x, "plain_value") else x


def _dec(x: Any, what: str) -> Decimal:
    x = _plain(x)
    if isinstance(x, bool) or not isinstance(x, (int, float, Decimal)):
        raise PlatformFunctionError(f"{what}: expected a number")
    if isinstance(x, float):
        if not math.isfinite(x):
            raise PlatformFunctionError(f"{what}: not a finite number")
        return Decimal(repr(x))  # shortest repr, so 0.285 is 0.285 and not 0.28499999...
    return Decimal(x)


def _to_int(d: Decimal, what: str) -> int:
    n = int(d.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    if abs(n) > INT64_MAX:
        raise PlatformFunctionError(f"{what}: number out of range")
    return n


def money(x: Any) -> int:
    return _to_int(_dec(x, "money") * 100, "money")


def round2(x: Any) -> float:
    return float(_dec(x, "round2").quantize(_CENT, rounding=ROUND_HALF_UP))


def round2_div(a: Any, b: Any) -> int:
    a, b = _plain(a), _plain(b)
    if not isinstance(a, int) or not isinstance(b, int) or isinstance(a, bool) or isinstance(b, bool):
        raise PlatformFunctionError("round2_div: expected two integers")
    if b == 0:
        raise PlatformFunctionError("round2_div: division by zero")
    sign = -1 if (a < 0) != (b < 0) else 1
    n, d = abs(a), abs(b)
    return sign * ((2 * n + d) // (2 * d))  # half up, away from zero


def _deep(x: Any) -> Any:
    x = _plain(x)
    if isinstance(x, Mapping):
        return {str(_plain(k)): _deep(v) for k, v in x.items()}
    return [_deep(v) for v in x] if isinstance(x, list) else x


def _items(lst: Any, fn: str) -> list[Mapping[str, Any]]:
    lst = _plain(lst)
    if not isinstance(lst, list):
        raise PlatformFunctionError(f"{fn}: expected a list")
    return lst


def _field(item: Any, name: str, idx: int, fn: str) -> Any:
    item = _plain(item)
    if not isinstance(item, Mapping) or name not in item:
        raise PlatformFunctionError(f"{fn}: item {idx} has no field '{name}'")
    return item[name]


def sum_by(lst: Any, *fields: str) -> Any:
    items = _items(lst, "sum_by")
    if len(fields) == 1:
        total = Decimal(0)
        for i, it in enumerate(items):
            total += _dec(_field(it, fields[0], i, "sum_by"), f"sum_by({fields[0]})")
        return float(total)
    qty_f, price_f = fields
    total = Decimal(0)
    for i, it in enumerate(items):
        qty = _dec(_field(it, qty_f, i, "sum_by"), f"sum_by({qty_f})")
        cents = money(_field(it, price_f, i, "sum_by"))
        total += qty * cents
    return _to_int(total, "sum_by")


def count(lst: Any) -> int:
    return len(_items(lst, "count"))


def _norm_key(key: Any) -> Any:
    key = _plain(key)
    if isinstance(key, float) and key.is_integer():
        return int(key)
    return key


def _find_rule(node: Any, rule_id: str, depth: int = 0) -> bool:
    """Does the output CITE the rule id? Only two named places count, at any depth:
    a ``rule_ids`` list of strings, and ``warnings`` items with a ``rule`` field. A string that
    merely equals the id elsewhere (a description, a code, a name) is not a citation."""
    if depth > 50:
        return False
    node = _plain(node)
    if isinstance(node, Mapping):
        ids = _plain(node.get("rule_ids"))
        if isinstance(ids, (list, tuple)) and any(isinstance(_plain(i), str) and _plain(i).strip() == rule_id for i in ids):
            return True
        warns = _plain(node.get("warnings"))
        if isinstance(warns, (list, tuple)):
            for w in warns:
                w = _plain(w)
                if isinstance(w, Mapping):
                    r = _plain(w.get("rule"))
                    if isinstance(r, str) and r.strip() == rule_id:
                        return True
        return any(_find_rule(v, rule_id, depth + 1) for v in node.values())
    if isinstance(node, (list, tuple)):
        return any(_find_rule(v, rule_id, depth + 1) for v in node)
    return False


def _no_row(table: Any, key: Any) -> str:
    return f"lookup: no row {str(key)[:60]!r} in table '{table}'"


def _squash(text: Any) -> str:
    return " ".join(str(text).split()).casefold()


def same_text(a: Any, b: Any) -> bool:
    x, y = _squash(a), _squash(b)
    return bool(x) and x == y


def _as_number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        return float(value.replace(",", "")) if isinstance(value, str) else float(value)
    except (TypeError, ValueError):
        return None


def has_number(entry: Any, n: Any) -> bool:
    """Whether a value of the entry, or of a row of one of its lists, is the number ``n``. Masters keep numbers as numbers or as text."""
    wanted = float(_plain(n))

    def found(value: Any) -> bool:
        value = _plain(value)
        if isinstance(value, Mapping):
            return any(found(v) for v in value.values())
        if isinstance(value, (list, tuple)):
            return any(found(v) for v in value)
        number = _as_number(value)
        return number is not None and abs(number - wanted) < 1e-6

    return found(entry)


# ------------------------------------------------------------------------------------------------------------- dates
_MONTHS = {m: i + 1 for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))}
_ISO_RE = re.compile(r"^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$")
_NUMERIC_RE = re.compile(r"^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$")
_ORDERS = ("DMY", "MDY")


def _ymd(y: int, m: int, d: int) -> str:
    try:
        return date(y, m, d).isoformat()
    except ValueError:
        return ""


def _year(text: str) -> int:
    return 2000 + int(text) if len(text) == 2 else int(text)


def _order(value: Any) -> str:
    order = str(_plain(value) or "").strip().upper()
    if order not in _ORDERS:
        raise PlatformFunctionError("date order must be 'DMY' or 'MDY'")
    return order


def iso_date(text: Any, order: Any) -> str:
    order = _order(order)
    raw = " ".join(str(_plain(text) or "").split()).strip(" ,.")
    if not raw:
        return ""
    m = _ISO_RE.match(raw)
    if m:
        return _ymd(int(m[1]), int(m[2]), int(m[3]))
    m = _NUMERIC_RE.match(raw)
    if m:
        a, b, y = int(m[1]), int(m[2]), _year(m[3])
        if a > 12:
            return _ymd(y, b, a)
        if b > 12:
            return _ymd(y, a, b)
        return _ymd(y, b, a) if order == "DMY" else _ymd(y, a, b)
    words = re.findall(r"[A-Za-z]+|\d+", raw)
    months = [w for w in words if w[:3].lower() in _MONTHS and w.isalpha() and len(w) >= 3]
    numbers = [w for w in words if w.isdigit()]
    if len(numbers) == 1 and re.fullmatch(r"\d{1,2}(19|20)\d\d", numbers[0]):  # OCR joined "Dec 05 2026" to "Dec 052026"
        numbers = [numbers[0][:-4], numbers[0][-4:]]
    if len(months) != 1 or len(numbers) != 2:
        return ""
    month = _MONTHS[months[0][:3].lower()]
    four = [n for n in numbers if len(n) == 4]
    if four:
        y = int(four[0])
        d = int(next(n for n in numbers if n is not four[0]))
    else:  # 05-Dec-26: the day comes first, the year last
        d, y = int(numbers[0]), _year(numbers[1]) if len(numbers[1]) == 2 else -1
        if y < 0:
            return ""
    return _ymd(y, month, d)


def date_order(texts: Any, default: Any) -> str:
    fallback = _order(default)
    votes = {"DMY": 0, "MDY": 0}
    for text in _items(texts, "date_order"):
        m = _NUMERIC_RE.match(" ".join(str(_plain(text) or "").split()))
        if not m:
            continue
        a, b = int(m[1]), int(m[2])
        if 12 < a <= 31 and b <= 12:
            votes["DMY"] += 1
        elif 12 < b <= 31 and a <= 12:
            votes["MDY"] += 1
    if votes["DMY"] == votes["MDY"]:
        return fallback
    return "DMY" if votes["DMY"] > votes["MDY"] else "MDY"


def add_days(text: Any, days: Any) -> str:
    raw, n = str(_plain(text) or "").strip(), _plain(days)
    if isinstance(n, bool) or not isinstance(n, int):
        raise PlatformFunctionError("add_days: the number of days must be an integer")
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})$", raw)
    if not m or not _ymd(int(m[1]), int(m[2]), int(m[3])):
        return ""
    try:
        return (date(int(m[1]), int(m[2]), int(m[3])) + timedelta(days=n)).isoformat()
    except OverflowError:
        return ""


# ----------------------------------------------------------------------------------------------------- company names
_LEGAL_WORDS = frozenset(("the", "limited", "ltd", "incorporated", "inc", "llc", "llp", "plc", "corporation", "corp",
                          "company", "co", "gmbh", "pvt", "private", "pte"))
# OCR can join a legal word to the last name word ("COMPONENTSLTD"); longest first so "limited" wins over "ltd"
_JOINED_SUFFIXES = sorted((w for w in _LEGAL_WORDS if len(w) >= 3 and w != "the"), key=len, reverse=True)


def _name_words(text: Any) -> list[str]:
    words = re.findall(r"[a-z0-9]+", str(_plain(text) or "").casefold().replace("&", " and "))
    return [w for w in words if w not in _LEGAL_WORDS]


def _name_key(words: list[str]) -> str:
    key = "".join(words)  # spaces ignored: OCR drops or adds them ("APEXINDUSTRIAL")
    for suffix in _JOINED_SUFFIXES:
        if key.endswith(suffix) and len(key) > len(suffix) + 3:
            return key[: -len(suffix)]
    return key


def _dice(a: str, b: str) -> float:
    if a == b:
        return 1.0 if a else 0.0
    if len(a) < 2 or len(b) < 2:
        return 0.0
    pairs_a = [a[i : i + 2] for i in range(len(a) - 1)]
    pairs_b = [b[i : i + 2] for i in range(len(b) - 1)]
    left = list(pairs_b)
    shared = 0
    for p in pairs_a:
        if p in left:
            left.remove(p)
            shared += 1
    return 2.0 * shared / (len(pairs_a) + len(pairs_b))


def name_similarity(a: Any, b: Any) -> float:
    """0..1: how alike two company names are, ignoring case, punctuation, spaces and Ltd/Inc/LLC/The.

    Letter pairs (Dice) over the joined name, so OCR spacing does not matter. A different first word
    ("Vertex" vs "Apex") caps it at 0.5: the rest of a name ("Industrial Supply") is often shared.
    """
    words_a, words_b = _name_words(a), _name_words(b)
    key_a, key_b = _name_key(words_a), _name_key(words_b)
    if not key_a or not key_b:
        return 0.0
    score = _dice(key_a, key_b)
    first_a, first_b = words_a[0], words_b[0]
    same_start = key_a.startswith(first_b) or key_b.startswith(first_a) or _dice(first_a, first_b) >= 0.6
    if not same_start:
        score = min(score, 0.5)
    return round(score, 2)


def build_implementations(ctx: EvalContext, deadline: Deadline) -> dict[str, Callable[..., Any]]:
    """One callable per function name, closed over THIS evaluation's context."""
    tables = ctx.lookup_tables
    rule_ids = frozenset(ctx.rule_ids) if ctx.rule_ids is not None else None

    def guarded(fn: Callable[..., Any]) -> Callable[..., Any]:
        def run(*args: Any) -> Any:
            deadline.check()
            return fn(*args)

        return run

    def lookup(table: Any, key: Any) -> Any:
        if tables is None:
            raise PlatformFunctionError("lookup: no tables are available to this agent")
        table, key = _plain(table), _norm_key(key)
        if callable(tables):
            try:
                return tables(table, key)
            except KeyError:
                raise PlatformFunctionError(_no_row(table, key)) from None
        rows = tables.get(table)
        if rows is None:
            raise PlatformFunctionError(f"lookup: unknown table '{table}'")
        for k in (key, str(key)):
            try:
                return rows[k]
            except (KeyError, TypeError):
                continue
        raise PlatformFunctionError(_no_row(table, key))

    def has_row(table: Any, key: Any) -> bool:
        try:
            lookup(table, key)
        except PlatformFunctionError as exc:
            if str(exc).startswith("lookup: no row"):
                return False
            raise
        return True

    def has_rule(output: Any, rule_id: Any) -> bool:
        rule_id = _plain(rule_id)
        if rule_ids is not None and rule_id not in rule_ids:
            raise PlatformFunctionError(f"has_rule: unknown rule id '{rule_id}'")
        return _find_rule(output, rule_id)

    def clip(text: Any, limit: Any) -> str:
        text, limit = _plain(text), int(_plain(limit))
        if limit < 4:
            raise PlatformFunctionError("clip: the limit must be at least 4")
        return text if len(text) <= limit else text[: limit - 3].rstrip() + "..."

    def whole_documents_read() -> bool:
        if ctx.run is None:
            return True
        left = run_facts.unread(ctx.run)
        if left:
            ctx.notes.append(f"Not read yet: {'; '.join(left)}. Read it with read_document and submit again.")
        return not left

    def named_pages_read(terms: Any) -> bool:
        if ctx.run is None:
            return True
        names = [_plain(t) for t in _items(terms, "named_pages_read")]
        started = time.monotonic()
        left = run_facts.unread_mentions(ctx.run, names)
        # Reading through a long document is the platform's work, bounded by its size: it must not use up the time the other checks share.
        deadline.end += time.monotonic() - started
        if left:
            ctx.notes.append(f"Pages that name these items have not been read: {'; '.join(left)}. Read them with read_document, "
                             "passing the page numbers together in one call as pages (e.g. pages=\"3, 7-9\"), and submit again.")
        return not left

    def terms_addressed(terms: Any, matched: Any, excluded: Any) -> bool:
        if ctx.run is None:
            return True
        lines = run_facts.unaddressed(ctx.run, [_plain(t) for t in _items(terms, "terms_addressed")],
                                      [_deep(m) for m in _items(matched, "terms_addressed")], [_deep(e) for e in _items(excluded, "terms_addressed")])
        if lines:
            ctx.notes.append("Not addressed:\n" + "\n".join(lines))
        return not lines

    impls = {
        "whole_documents_read": whole_documents_read,
        "terms_addressed": terms_addressed,
        "named_pages_read": named_pages_read,
        "clip": clip,
        "same_text": same_text,
        "iso_date": iso_date,
        "date_order": date_order,
        "add_days": add_days,
        "name_similarity": name_similarity,
        "has_number": has_number,
        "money": money,
        "round2": round2,
        "round2_div": round2_div,
        "sum_by": sum_by,
        "count": count,
        "lookup": lookup,
        "has_row": has_row,
        "has_rule": has_rule,
    }
    return {name: guarded(fn) for name, fn in impls.items()}
