"""Scorers for the benchmark (design section 13.4): pure functions, no I/O, no model.

Ported and cleaned up from the prototype ``benchmark/score.py``. Two kinds of case:

* **qualifier**: decision (``qualify`` / ``disqualify`` / ``needs_review``), project type, matched items, excluded items.
* **quote**: per variant (Quote 1, 2, 3) the line set, quantities, prices, freight and the arithmetic (subtotal + 13 % HST
  = total), all in **integer cents**.

Inputs are tolerant about key spelling: Title-Case public keys (``"Line Item"``, ``"Qualify"``) and snake_case internal keys
are both accepted (:func:`norm`). Every ``score_*`` function returns a flat ``dict`` of numbers and booleans so the results
can be averaged by :func:`aggregate`; the ``evaluate_*`` variants also return the details used for diffs and failure classes.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any, Iterable, Optional

# the prototype tolerated 2 cents between the printed and the recomputed figure (per-line rounding); keep that
ARITH_TOLERANCE_CENTS = 2

DECISIONS = ("qualify", "disqualify", "needs_review")
_DECISION_ALIASES = {
    "qualify": "qualify", "qualified": "qualify", "disqualify": "disqualify", "disqualified": "disqualify",
    "needs_review": "needs_review", "need_review": "needs_review", "review": "needs_review", "needsreview": "needs_review",
}


# --------------------------------------------------------------- normalisation
def snake(key: Any) -> str:
    return re.sub(r"[\s_]+", "_", str(key).strip()).lower()


def norm(obj: Any) -> Any:
    """Recursively snake_case all dict keys (``"Line Item"`` -> ``"line_item"``)."""
    if isinstance(obj, dict):
        return {snake(k): norm(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [norm(v) for v in obj]
    return obj


def sval(value: Any) -> Any:
    return snake(value) if isinstance(value, str) else value


def canon_decision(value: Any) -> Optional[str]:
    """``"Needs Review"`` / ``"needs_review"`` / ``"REVIEW"`` -> ``needs_review``; unknown text stays snake_cased; empty -> None."""
    if value in (None, ""):
        return None
    s = snake(value)
    return _DECISION_ALIASES.get(s, s)


def decision_value(d: Any) -> Any:
    """What an answer (or an expected answer) decided: ``qualify``, ``decision`` or ``outcome`` (some agents answer with ``outcome``)."""
    d = d or {}
    return d.get("qualify") or d.get("decision") or d.get("outcome") or None


def with_routed_decision(output: Any, definition: Optional[dict[str, Any]]) -> Any:
    """``output`` with a ``decision`` taken from the field the agent routes on (``output.routing.field``), for agents that
    answer under a name of their own, such as ``status``. An answer that already carries a decision is left as it is."""
    if not isinstance(output, dict) or decision_value(output):
        return output
    value: Any = output
    routing = ((definition or {}).get("output") or {}).get("routing") or {}
    for part in str(routing.get("field") or "").split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return {**output, "decision": value} if isinstance(value, str) and value else output


def code_key(code: Any) -> str:
    """Normalised product code: upper-case alphanumerics only, trailing hand suffix ``LH``/``RH`` folded to ``L``/``R``."""
    c = re.sub(r"[^A-Z0-9]+", "", str(code or "").upper())
    return re.sub(r"(LH|RH)$", lambda m: m.group(1)[0], c)


_ITEM_STOP = frozenset("and the of for with a an to in on or per c w varies by various etc family line series kit kits".split())
ITEM_MATCH_THRESHOLD = 0.25


def item_tokens(item: Any) -> frozenset[str]:
    """Identity of a matched/excluded item as a set of lower-case word tokens drawn from its catalog reference, category and
    description (stop words and 1-character tokens dropped). Free-text items from a model never repeat verbatim between runs,
    so items are matched by token overlap (:func:`match_token_sets`), not by string equality."""
    if not isinstance(item, dict):
        text = str(item or "")
    else:
        text = " ".join(str(item.get(k) or "") for k in ("catalog_ref", "catalogue_ref", "code", "product_code", "category", "item", "description", "name"))
    return frozenset(w for w in re.findall(r"[a-z0-9]+", text.lower().replace("_", " ")) if len(w) > 1 and w not in _ITEM_STOP)


def item_label(item: Any) -> str:
    """Short human label for diffs: the catalog reference (notes in brackets dropped) or the start of the description."""
    if isinstance(item, dict):
        ref = item.get("catalog_ref") or item.get("code") or item.get("product_code")
        if ref:
            return re.split(r"\s*[(\[]", str(ref), maxsplit=1)[0].strip()[:60]
        return str(item.get("item") or item.get("description") or item.get("name") or "")[:60]
    return str(item)[:60]


def match_token_sets(expected: list[frozenset], actual: list[frozenset], threshold: float = ITEM_MATCH_THRESHOLD) -> tuple[list[tuple[int, int]], list[int], list[int]]:
    """Greedy one-to-one matching by Jaccard similarity (best pair first, ties by position), pairs below ``threshold`` never
    match. Returns ``(matched (i, j) pairs, unmatched expected indexes, unmatched actual indexes)``."""
    cand = sorted(((len(a & b) / len(a | b), -i, -j) for i, a in enumerate(expected) for j, b in enumerate(actual) if a and b and a & b), reverse=True)
    used_e: set[int] = set()
    used_a: set[int] = set()
    pairs: list[tuple[int, int]] = []
    for score, ni, nj in cand:
        if score < threshold:
            break
        i, j = -ni, -nj
        if i in used_e or j in used_a:
            continue
        used_e.add(i)
        used_a.add(j)
        pairs.append((i, j))
    return sorted(pairs), [i for i in range(len(expected)) if i not in used_e], [j for j in range(len(actual)) if j not in used_a]


def prf_counts(tp: int, n_expected: int, n_actual: int, name: str) -> dict[str, float]:
    p = tp / n_actual if n_actual else (1.0 if not n_expected else 0.0)
    r = tp / n_expected if n_expected else (1.0 if not n_actual else 0.0)
    f = 2 * p * r / (p + r) if (p + r) else 0.0
    return {f"{name}_precision": round(p, 3), f"{name}_recall": round(r, 3), f"{name}_f1": round(f, 3)}


def prf(expected: set, actual: set, name: str) -> dict[str, float]:
    """Precision / recall / F1 of two sets (both empty counts as a perfect match)."""
    tp = len(expected & actual)
    p = tp / len(actual) if actual else (1.0 if not expected else 0.0)
    r = tp / len(expected) if expected else (1.0 if not actual else 0.0)
    f = 2 * p * r / (p + r) if (p + r) else 0.0
    return {f"{name}_precision": round(p, 3), f"{name}_recall": round(r, 3), f"{name}_f1": round(f, 3)}


# --------------------------------------------------------------------- money
def to_cents(value: Any) -> Optional[int]:
    """Money to integer cents, half-up, through ``Decimal(str(x))`` (never binary floats). None / '' / junk -> None."""
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        d = Decimal(re.sub(r"[$,\s]", "", value) if isinstance(value, str) else str(value))
    except InvalidOperation:
        return None
    return int((d * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _num(value: Any, default: float = 0.0) -> float:
    try:
        return float(value) if value not in (None, "") else default
    except (TypeError, ValueError):
        return default


def _dec(value: Any) -> Decimal:
    try:
        return Decimal(str(value)) if value not in (None, "") else Decimal(0)
    except InvalidOperation:
        return Decimal(0)


def _half_up(d: Decimal) -> int:
    return int(d.quantize(Decimal(1), rounding=ROUND_HALF_UP))


# ------------------------------------------------------------------ qualifier
def _qualifier_view(obj: Any) -> dict[str, Any]:
    d = norm(obj or {})
    if isinstance(d.get("qualifier_result"), dict):
        d = d["qualifier_result"]
    return d if isinstance(d, dict) else {}


def _decision_of(d: dict[str, Any]) -> Optional[str]:
    return canon_decision(decision_value(d))


@dataclass
class Evaluation:
    """Metrics (flat numbers/bools) plus the details behind them (for diffs and failure classes)."""

    metrics: dict[str, Any] = field(default_factory=dict)
    details: dict[str, Any] = field(default_factory=dict)
    failures: list[str] = field(default_factory=list)


def evaluate_qualifier(expected: Any, actual: Any) -> Evaluation:
    """``expected``: accepted label ``{'decision': 'qualify'}`` or an old (raw) qualifier result; ``actual``: the agent's result.
    Only what ``expected`` carries is scored."""
    e, a = _qualifier_view(expected), _qualifier_view(actual)
    ev = Evaluation()
    ed, ad = _decision_of(e), _decision_of(a)
    if ed:
        ev.metrics["decision_match"] = ed == ad
        if ed != ad:
            ev.details["decision"] = {"expected": ed, "actual": ad}
            # one class per miss: a reversal (qualify <-> disqualify) is the worst, a review outcome the safe one
            ev.failures.append("hard_reversal" if {ed, ad} == {"qualify", "disqualify"} else "review_outcome" if ad == "needs_review" else "wrong_decision")
        ev.metrics["hard_reversal"] = {ed, ad} == {"qualify", "disqualify"}
        ev.metrics["review_outcome"] = ad == "needs_review"
    if e.get("project_type"):
        ev.metrics["project_type_match"] = sval(e["project_type"]) == sval(a.get("project_type"))
        if not ev.metrics["project_type_match"]:
            ev.details["project_type"] = {"expected": sval(e["project_type"]), "actual": sval(a.get("project_type"))}
    if isinstance(e.get("matched_items"), list):
        ei, ai = [x for x in e["matched_items"]], [x for x in (a.get("matched_items") or [])]
        pairs, miss, extra = match_token_sets([item_tokens(x) for x in ei], [item_tokens(x) for x in ai])
        ev.metrics.update(prf_counts(len(pairs), len(ei), len(ai), "matched_items"))
        if miss:
            ev.details["missing_items"] = [item_label(ei[i]) for i in miss]
            ev.failures.append("missing_item")
        if extra:
            ev.details["extra_items"] = [item_label(ai[j]) for j in extra]
    if isinstance(e.get("excluded_items"), list) and e["excluded_items"]:
        ei, ai = list(e["excluded_items"]), list(a.get("excluded_items") or [])
        pairs, miss, _extra = match_token_sets([item_tokens(x) for x in ei], [item_tokens(x) for x in ai])
        ev.metrics["excluded_recall"] = round(len(pairs) / len(ei), 3)
        if miss:
            ev.details["missing_excluded"] = [item_label(ei[i]) for i in miss]
    return ev


def score_qualifier(expected: Any, actual: Any) -> dict[str, Any]:
    return evaluate_qualifier(expected, actual).metrics


def qualifier_signature(actual: Any) -> dict[str, Any]:
    """Compact, comparable fingerprint of one run (for run-to-run variation)."""
    a = _qualifier_view(actual)
    return {"decision": _decision_of(a), "project_type": sval(a.get("project_type")), "items": sorted(" ".join(sorted(item_tokens(x))) for x in (a.get("matched_items") or []))}


# ---------------------------------------------------------------------- quote
def _line_list(q: dict[str, Any]) -> list[dict[str, Any]]:
    ls = q.get("line_items") or q.get("line_item") or q.get("lines") or []
    return [l for l in ls if isinstance(l, dict)]


def lines_of(quote: Any) -> dict[str, dict[str, Any]]:
    """``{normalised code: {'qty', 'price', 'cents'}}``; repeated codes are merged (quantities added)."""
    out: dict[str, dict[str, Any]] = {}
    for l in _line_list(norm(quote or {})):
        code = code_key(l.get("product_code") or l.get("product") or l.get("code"))
        if not code:
            continue
        qty = _dec(l.get("qty", l.get("quantity")))
        price = to_cents(l.get("unit_price", l.get("price")))
        cur = out.setdefault(code, {"qty": Decimal(0), "price": price, "raw_codes": []})
        cur["qty"] += qty
        cur["raw_codes"].append(str(l.get("product_code") or l.get("product") or l.get("code")))
        if cur["price"] is None:
            cur["price"] = price
    return out


def tax_rate_of(expected: Any) -> Optional[Decimal]:
    """The tax rate of a case, from the case itself: its ``tax_rate`` (0.13 for 13 %), else the rate its expected figures show
    (``hst`` over ``subtotal`` + ``freight``). None when the case says neither: there is no built-in rate."""
    e = norm(expected or {})
    if e.get("tax_rate") is not None:
        return _dec(e["tax_rate"])
    tax, base = to_cents(e.get("hst")), to_cents(e.get("subtotal"))
    if tax is None or base is None:
        return None
    base += to_cents(e.get("freight", e.get("freight_estimate"))) or 0
    return (Decimal(tax) / Decimal(base)).quantize(Decimal("0.00001")) if base else None


def arith_check(quote: Any, *, rate: Optional[Decimal] = None, tolerance_cents: int = ARITH_TOLERANCE_CENTS,
                require_totals: bool = False) -> dict[str, Any]:
    """Totals recomputed from the quote's own lines in integer cents:
    ``subtotal = sum(qty * price)`` (a line's ``subtotal_override`` / ``line_total`` wins, for discounts),
    ``hst = round_half_up(rate * (subtotal + freight))``, ``total = subtotal + freight + hst``. Without a ``rate`` the tax cannot be
    judged: the stated tax is taken as it is and only the sums are checked.

    ``ok`` is None when the quote states none of subtotal/hst/total (nothing to check) unless ``require_totals``."""
    q = norm(quote or {})
    sub = 0
    for l in _line_list(q):
        ov = to_cents(l.get("subtotal_override", l.get("line_total")))
        sub += ov if ov is not None else _half_up(_dec(l.get("qty", l.get("quantity"))) * _dec(l.get("unit_price", l.get("price"))) * 100)
    frt = to_cents(q.get("freight", q.get("freight_estimate"))) or 0
    hst = _half_up(Decimal(sub + frt) * rate) if rate is not None else to_cents(q.get("hst")) or 0
    computed = {"subtotal": sub, "hst": hst, "total": sub + frt + hst}
    stated = {k: to_cents(q.get(k)) for k in computed}
    mismatches = {k: {"stated": stated[k], "computed": computed[k]} for k in computed
                  if stated[k] is not None and abs(stated[k] - computed[k]) > tolerance_cents}
    present = any(v is not None for v in stated.values())
    if not present and not require_totals:
        ok: Optional[bool] = None
    else:
        ok = not mismatches and (stated["total"] is not None or not require_totals)
        if require_totals and stated["total"] is None:
            mismatches["total"] = {"stated": None, "computed": computed["total"]}
    return {"ok": ok, "computed": computed, "stated": stated, "mismatches": mismatches}


def evaluate_quote(expected: Any, actual: Any, *, price_agnostic: bool = False, require_totals: bool = False) -> Evaluation:
    """One variant. ``expected``: ``{'lines': [{product_code, qty, unit_price}], 'freight', 'subtotal', 'hst', 'total'}``;
    ``actual``: the agent's quote dict for that variant. ``price_agnostic`` skips price and total comparisons (issued estimates
    can include discounts, so line items and quantities are what is scored)."""
    e, a = norm(expected or {}), norm(actual or {})
    el = lines_of({"lines": e.get("lines") or []})
    al = lines_of(a)
    ev = Evaluation()
    ev.metrics.update(prf(set(el), set(al), "line_set"))
    common = sorted(set(el) & set(al))
    qty_bad = [c for c in common if el[c]["qty"] != al[c]["qty"]]
    if common:
        ev.metrics["qty_match_rate"] = round((len(common) - len(qty_bad)) / len(common), 3)
        if not price_agnostic:
            price_bad = [c for c in common if el[c]["price"] is None or al[c]["price"] is None or abs(el[c]["price"] - al[c]["price"]) > 1]
            ev.metrics["price_match_rate"] = round((len(common) - len(price_bad)) / len(common), 3)
            if price_bad:
                ev.details["price_mismatch"] = [{"code": c, "expected": _cents_out(el[c]["price"]), "actual": _cents_out(al[c]["price"])} for c in price_bad]
                ev.failures.append("wrong_price")
    ev.metrics["exact_line_set"] = set(el) == set(al) and not qty_bad
    if set(el) - set(al):
        ev.details["missing_lines"] = sorted(set(el) - set(al))
        ev.failures.append("missing_item")
    if set(al) - set(el):
        ev.details["extra_lines"] = sorted(set(al) - set(el))
        ev.failures.append("extra_item")
    if qty_bad:
        ev.details["qty_mismatch"] = [{"code": c, "expected": float(el[c]["qty"]), "actual": float(al[c]["qty"])} for c in qty_bad]
        ev.failures.append("wrong_quantity")
    ef = to_cents(e.get("freight", e.get("freight_estimate")))
    if ef is not None:
        af = to_cents(a.get("freight", a.get("freight_estimate"))) or 0
        ev.metrics["freight_match"] = abs(ef - af) <= 1
        if not ev.metrics["freight_match"]:
            ev.details["freight"] = {"expected": ef / 100, "actual": af / 100}
            ev.failures.append("freight_mismatch")
    ar = arith_check(a, rate=tax_rate_of(e), require_totals=require_totals)
    if ar["ok"] is not None:
        ev.metrics["arith_consistent"] = ar["ok"]
        if not ar["ok"]:
            ev.details["arithmetic"] = {k: {"stated": _cents_out(v["stated"]), "computed": _cents_out(v["computed"])} for k, v in ar["mismatches"].items()}
            ev.failures.append("arithmetic")
    et, at = to_cents(e.get("total")), to_cents(a.get("total"))
    if et is not None and at is not None and not price_agnostic:
        delta = round(100.0 * (at - et) / et, 2) if et else None
        if delta is not None:
            ev.metrics["total_delta_pct"] = delta
            ev.metrics["total_abs_delta_pct"] = abs(delta)
        ev.metrics["total_match_exact"] = abs(at - et) <= ARITH_TOLERANCE_CENTS
        if not ev.metrics["total_match_exact"]:
            ev.details["total"] = {"expected": et / 100, "actual": at / 100}
    return ev


def _cents_out(v: Optional[int]) -> Optional[float]:
    return None if v is None else v / 100


def score_quote(expected: Any, actual: Any, ignore_price: bool = False, *, require_totals: bool = False) -> dict[str, Any]:
    return evaluate_quote(expected, actual, price_agnostic=ignore_price, require_totals=require_totals).metrics


def quote_variants(actual: Any) -> dict[int, dict[str, Any]]:
    """Split a quote result into ``{1: quote, 2: quote, 3: quote}`` (variants 2/3 live under ``quote_2`` / ``quote_3``;
    variant 1 is ``quote_1`` or the top level). Variants without lines are absent."""
    a = norm(actual or {})
    if isinstance(a.get("quote_result"), dict):
        a = a["quote_result"]
    out: dict[int, dict[str, Any]] = {}
    q1 = a.get("quote_1") if isinstance(a.get("quote_1"), dict) else a
    if _line_list(q1) or q1 is a and (a.get("total") is not None):
        out[1] = q1
    for v in (2, 3):
        q = a.get(f"quote_{v}")
        if isinstance(q, dict) and _line_list(q):
            out[v] = q
    return out


def variants_present(expected_estimates: int, actual: Any) -> dict[str, Any]:
    """Quote 2/3 presence: ``expected_estimates`` = number of issued estimates for the project."""
    present = sum(1 for v in quote_variants(actual) if v > 1)
    extra = max(0, expected_estimates - 1)
    return {"variants_expected_extra": extra, "variants_present_extra": present, "variants_present_match": present == extra}


def evaluate_quote_case(expected_accepted: Any, actual: Any, *, price_agnostic: bool = False, require_totals: bool = False) -> Evaluation:
    """All variants of a quote case. Variant 1 metrics are unprefixed, variants 2/3 are prefixed ``q2_`` / ``q3_``; the
    estimates in ``expected_accepted['estimates']`` map to variants in order."""
    ests = [e for e in ((expected_accepted or {}).get("estimates") or []) if isinstance(e, dict)][:3]
    out = Evaluation()
    if not ests:
        return out
    variants = quote_variants(actual)
    for i, est in enumerate(ests, start=1):
        sub = evaluate_quote(est, variants.get(i, {}), price_agnostic=price_agnostic, require_totals=require_totals)
        prefix = "" if i == 1 else f"q{i}_"
        out.metrics.update({prefix + k: v for k, v in sub.metrics.items()})
        out.details.update({(f"q{i}." if i > 1 else "") + k: v for k, v in sub.details.items()})
        out.failures += [f if i == 1 else f"{f}@q{i}" for f in sub.failures]
        if i not in variants:
            out.failures.append("missing_variant" if i > 1 else "missing_quote")
    pres = variants_present(len(ests), actual)
    out.metrics["variants_present_match"] = pres["variants_present_match"]
    return out


def score_quote_case(expected_accepted: Any, actual: Any, *, price_agnostic: bool = False, require_totals: bool = False) -> dict[str, Any]:
    return evaluate_quote_case(expected_accepted, actual, price_agnostic=price_agnostic, require_totals=require_totals).metrics


def quote_signature(actual: Any) -> dict[str, Any]:
    v1 = quote_variants(actual).get(1, {})
    lines = lines_of(v1)
    return {"lines": {c: float(l["qty"]) for c, l in sorted(lines.items())}, "total": to_cents(v1.get("total")), "variants": sorted(quote_variants(actual))}


# ----------------------------------------------------------------------- chat
def _blank(value: Any) -> bool:
    return value is None or value == [] or (isinstance(value, str) and not value.strip())


def _words(value: Any) -> set[str]:
    return set(re.findall(r"[^\W_]+", str(value).casefold()))


def _text(value: Any) -> str:
    return " ".join(str(value).split()).casefold()


def _value_matches(field_: dict[str, Any], expected: Any, actual: Any) -> bool:
    """Is a filled value right? Free text is never written the same way twice, so a long text only has to be filled and a short
    text has to keep at least half of the expected words. Everything else must be equal."""
    if _blank(expected) or _blank(actual):
        return _blank(expected) and _blank(actual)
    kind = field_.get("type") or "text"
    if kind == "long_text":
        return True
    if kind == "text":
        want = _words(expected)
        return len(want & _words(actual)) * 2 >= len(want) if want else _text(expected) == _text(actual)
    if kind == "number":
        return _dec(expected) == _dec(actual)
    if kind == "multi_choice" and isinstance(expected, list) and isinstance(actual, list):
        return sorted(map(_text, expected)) == sorted(map(_text, actual))
    if kind == "table" and isinstance(expected, list) and isinstance(actual, list):
        return _rows_match(field_.get("columns") or [], expected, actual)
    return _text(expected) == _text(actual)


def _rows_match(columns: list[dict[str, Any]], expected: list, actual: list) -> bool:
    """The same number of rows, and every expected row is found once (in any order) on the columns it names."""
    if len(expected) != len(actual):
        return False
    by_id = {c.get("id"): c for c in columns}
    left = [r for r in actual if isinstance(r, dict)]
    for want in expected:
        if not isinstance(want, dict):
            return False
        found = next((r for r in left if all(_value_matches(by_id.get(k) or {}, v, r.get(k)) for k, v in want.items())), None)
        if found is None:
            return False
        left.remove(found)
    return True


def evaluate_chat(expected: Any, actual: Any, form: Any) -> Evaluation:
    """A chat agent is judged on the form fields it filled. ``expected`` / ``actual`` carry ``values`` keyed by field id; only the
    fields ``expected`` names are scored."""
    ev = Evaluation()
    want = (expected or {}).get("values")
    if not isinstance(want, dict) or not want:
        return ev
    got = (actual or {}).get("values")
    got = got if isinstance(got, dict) else {}
    fields_ = {f.get("id"): f for f in (form or []) if isinstance(f, dict)}
    wrong = [{"field": str((fields_.get(k) or {}).get("label") or k), "expected": v, "actual": got.get(k)}
             for k, v in want.items() if not _value_matches(fields_.get(k) or {}, v, got.get(k))]
    ev.metrics["fields_match"] = not wrong
    ev.metrics["field_match_rate"] = round((len(want) - len(wrong)) / len(want), 3)
    if wrong:
        ev.details["fields"] = wrong
        ev.failures.append("wrong_field")
    return ev


# ------------------------------------------------------------ critical metrics
def critical_pass(kind: str, metrics: dict[str, Any]) -> Optional[bool]:
    """The gate metric of a case: qualifier = decision match; quote = exact line set AND arithmetic consistency (when
    the quote states totals). None when the case cannot be judged (no label / no expected estimate)."""
    if kind == "qualifier":
        return metrics.get("decision_match")
    if kind == "chat":
        return metrics.get("fields_match")
    if kind == "quote":
        if "exact_line_set" not in metrics:
            return None
        return bool(metrics["exact_line_set"]) and metrics.get("arith_consistent", True) is not False
    return None


# ------------------------------------------------------------------ aggregates
def aggregate(rows: Iterable[dict[str, Any]]) -> dict[str, dict[str, float]]:
    """Mean of every boolean/number key over the rows that carry it: ``{key: {'mean': .., 'n': ..}}``."""
    acc: dict[str, list[float]] = {}
    for r in rows:
        for k, v in r.items():
            if isinstance(v, bool):
                acc.setdefault(k, []).append(1.0 if v else 0.0)
            elif isinstance(v, (int, float)):
                acc.setdefault(k, []).append(float(v))
    return {k: {"mean": round(sum(v) / len(v), 4), "n": len(v)} for k, v in sorted(acc.items()) if v}


def aggregate_by_tag(rows: Iterable[tuple[list[str], dict[str, Any]]]) -> dict[str, dict[str, dict[str, float]]]:
    """``rows`` = ``(tags, metrics)``; returns ``{tag: aggregate}`` (a row counts once for each of its tags)."""
    by: dict[str, list[dict[str, Any]]] = {}
    for tags, m in rows:
        for t in tags or []:
            by.setdefault(t, []).append(m)
    return {t: aggregate(ms) for t, ms in sorted(by.items())}


# -------------------------------------------------------- run-to-run variation
def _pairs(items: list) -> Iterable[tuple[Any, Any]]:
    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            yield items[i], items[j]


def run_variation(runs_by_case: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    """Noise floor from several runs per case. ``runs_by_case`` maps a case id to the list of signatures of its runs
    (:func:`qualifier_signature` / :func:`quote_signature`). Only cases with at least two runs count.

    Reports, over those cases: share of unstable cases (more than one distinct decision / line set), mean pairwise decision
    agreement, mean modal share (largest group of equal decisions), and for items/lines the mean pairwise F1."""
    cases = {k: v for k, v in runs_by_case.items() if len(v) >= 2}
    out: dict[str, Any] = {"cases_with_repeats": len(cases), "runs_in_those_cases": sum(len(v) for v in cases.values())}
    if not cases:
        return out
    dec_unstable = dec_pair = modal = 0.0
    n_dec = 0
    item_f1: list[float] = []
    line_unstable = 0
    n_lines = 0
    per_case: dict[str, Any] = {}
    for cid, sigs in sorted(cases.items()):
        decs = [s.get("decision") for s in sigs if "decision" in s]
        row: dict[str, Any] = {"runs": len(sigs)}
        if decs:
            n_dec += 1
            counts: dict[Any, int] = {}
            for d in decs:
                counts[d] = counts.get(d, 0) + 1
            pairs = list(_pairs(decs))
            agree = sum(1 for x, y in pairs if x == y) / len(pairs)
            dec_pair += agree
            modal += max(counts.values()) / len(decs)
            dec_unstable += 1 if len(counts) > 1 else 0
            row.update(distinct_decisions=len(counts), decisions=dict(sorted(counts.items(), key=lambda kv: str(kv[0]))), pairwise_agreement=round(agree, 3))
        item_lists = [[frozenset(t.split()) for t in s["items"]] for s in sigs if "items" in s]
        if len(item_lists) >= 2:
            f1s = []
            for x, y in _pairs(item_lists):
                pairs_, _m, _e = match_token_sets(x, y)
                f1s.append(prf_counts(len(pairs_), len(x), len(y), "i")["i_f1"])
            item_f1 += f1s
            row["items_pairwise_f1"] = round(sum(f1s) / len(f1s), 3)
        line_sigs = [s["lines"] for s in sigs if "lines" in s]
        if len(line_sigs) >= 2:
            n_lines += 1
            distinct = {tuple(sorted(x.items())) for x in line_sigs}
            line_unstable += 1 if len(distinct) > 1 else 0
            row["distinct_line_sets"] = len(distinct)
        per_case[cid] = row
    if n_dec:
        out.update(decision_unstable_case_rate=round(dec_unstable / n_dec, 3), decision_pairwise_agreement=round(dec_pair / n_dec, 3),
                   decision_modal_share=round(modal / n_dec, 3))
    if item_f1:
        out["items_pairwise_f1"] = round(sum(item_f1) / len(item_f1), 3)
    if n_lines:
        out["line_set_unstable_case_rate"] = round(line_unstable / n_lines, 3)
    out["per_case"] = per_case
    return out
