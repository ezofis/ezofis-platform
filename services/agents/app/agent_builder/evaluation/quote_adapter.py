"""Scorer adapter for a quote-shaped agent output: implements ``benchmarks/<set>/SCORING.md`` (v2). Set-specific names (categories, file names, labels) are data in
``benchmarks/<set>/quote-scoring.json``, not code. Offline: no model, no network.

Reads the run outputs saved by the dev-run harness (``scripts/agent-builder-dev-run.py``) and scores them against the DEV labels only:

* the cases come from the frozen ``split.json`` in the cases directory (hash verified): only the scored DEV ids are opened, so the holdout and the
  excluded cases are never read (asking for one by id is an error);
* gating, per run: **line set + quantities exact** (against the issued estimate = Quote 1), **price = rule-book v1.1 price-book price** for every quoted
  code (the label is not a price target: a label that disagrees with the book is reported as ``label_stale``), **freight = controlled-freight rule result**
  for the quoted items (derived value), **arithmetic consistent** on every variant present (within 1 cent);
* reported: Quote 2/3 presence and content under the variant rule, hold overlap and parity against the saved hard-coded outputs (reference B), the label
  freight and old-estimate totals (information only), tokens and latency;
* every failed run gets failure classes (``retrieval``, ``instruction``, ``data``, ``extraction``, ``model``, ``validator_gap``): a first guess made from the
  numbers, to be confirmed by reading the run.

    python -m app.agent_builder.evaluation.quote_adapter score --cases DIR --results RUNS_DIR [--parity PARITY_DIR] --out OUT_DIR

``RUNS_DIR/<case_id>/run-<n>.json`` = ``{"output": <the agent's output>, "status", "outcome", "tokens_in", "tokens_out", "latency_ms", ...}``; PARITY_DIR has the same
layout with the hard-coded agent's ``quote_result`` as ``output`` (a file without an ``output`` key is taken as the output itself).
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import statistics
import sys
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from .scoring import arith_check, code_key, item_tokens, match_token_sets, norm, quote_variants, tax_rate_of, to_cents
from .split import SplitError, excluded, load_split, scored_ids

HERE = os.path.dirname(os.path.abspath(__file__))


@dataclass
class ScoringConfig:
    data: dict[str, Any]
    base: str

    @classmethod
    def load(cls, path: str) -> "ScoringConfig":
        with open(path, encoding="utf-8") as fh:
            return cls(json.load(fh), os.path.dirname(os.path.abspath(path)))

    def path(self, key: str) -> str:
        return os.path.normpath(os.path.join(self.base, self.data[key]))

    @property
    def package_category(self) -> str:
        return self.data["freight_package_category"]

    @property
    def blocking(self) -> tuple:
        return tuple(self.data["freight_blocking_categories"])

FAILURE_CLASSES = ("retrieval", "instruction", "data", "extraction", "model", "validator_gap")
ARITH_TOLERANCE = 1  # cents (SCORING.md: within 1 cent)
_ALIAS_SPLIT = re.compile(r"[,;|\n]+")


class AdapterError(ValueError):
    pass


# --------------------------------------------------------------------------- reference data
@dataclass
class PriceBook:
    """Rule book v1.1 price book: ``code_key(code or alias) -> (current code, price in cents or None, category)``."""
    rows: dict[str, tuple[str, Optional[int], str]] = field(default_factory=dict)
    reference: set = field(default_factory=set)  # code_keys of a reference table (codes the business knows but the price book does not offer)

    def load_reference(self, path: str) -> None:
        if os.path.isfile(path):
            with open(path, encoding="utf-8", newline="") as fh:
                for r in csv.DictReader(fh):
                    for k in (r.get("product_name"), r.get("sku")):
                        if k:
                            self.reference.add(code_key(k))

    @classmethod
    def load(cls, path: str) -> "PriceBook":
        pb = cls()
        with open(path, encoding="utf-8", newline="") as fh:
            for r in csv.DictReader(fh):
                code = (r.get("code") or "").strip()
                if not code:
                    continue
                entry = (code, to_cents(r.get("price_cad")), (r.get("category") or "").strip())
                pb.rows[code_key(code)] = entry
                for a in _ALIAS_SPLIT.split(r.get("aliases") or ""):
                    if a.strip():
                        pb.rows.setdefault(code_key(a), entry)
        return pb

    def find(self, code: Any) -> Optional[tuple[str, Optional[int], str]]:
        return self.rows.get(code_key(code))

    def canon(self, code: Any) -> str:
        """The key a code is compared under: the book's current code when the code or an alias is in the book, else the normalised text."""
        e = self.find(code)
        return code_key(e[0]) if e else code_key(code)


@dataclass
class FreightTable:
    rates: dict[str, int] = field(default_factory=dict)  # lower-case place -> cents
    package_category: str = ""
    blocking: tuple = ()

    @classmethod
    def load(cls, path: str) -> "FreightTable":
        ft = cls()
        with open(path, encoding="utf-8", newline="") as fh:
            for r in csv.DictReader(fh):
                cents = to_cents(r.get("rate_cad"))
                if r.get("place") and cents is not None:
                    ft.rates[r["place"].strip().lower()] = cents
        return ft

    def expected_freight(self, lines: list[dict[str, Any]], place: Any) -> int:
        """Same rule as the output schema's computed freight (see ``freight_rule_note`` in the config): exactly one package, no blocking line, a place in the table -> its rate; else 0."""
        ops = sum(float(l.get("qty") or 0) for l in lines if l.get("category") == self.package_category)
        blocked = any(l.get("category") in self.blocking for l in lines)
        key = str(place or "").strip().lower()
        if ops == 1.0 and not blocked and key in self.rates:
            return self.rates[key]
        return 0


# --------------------------------------------------------------------------- output normalisation
def canon_output(output: Any, book: PriceBook) -> dict[str, Any]:
    """Either shape -> ``{"outcome", "variants": {n: {status, lines[{code, key, qty, price, category}], freight, subtotal, hst, total, discount, raw}}, "holds": [text], "ship_to"}``.
    The generic agent's output has ``quotes[]``; the hard-coded agent's ``quote_result`` has ``quote_1`` / ``quote_2`` / ``quote_3``."""
    o = output if isinstance(output, dict) else {}
    out: dict[str, Any] = {"outcome": o.get("outcome"), "variants": {}, "holds": [], "ship_to": o.get("ship_to_place")}
    if isinstance(o.get("quotes"), list):
        for q in o["quotes"]:
            if not isinstance(q, dict):
                continue
            n = q.get("variant")
            lines = [_line(l, book) for l in (q.get("lines") or []) if isinstance(l, dict)]
            out["variants"][int(n)] = {"status": q.get("status"), "lines": lines, "freight": to_cents(q.get("freight")), "subtotal": to_cents(q.get("subtotal")),
                                       "hst": to_cents(q.get("hst")), "total": to_cents(q.get("total")), "discount": to_cents(q.get("discount")), "raw": q}
        for h in o.get("hold_items") or []:
            if isinstance(h, dict) and h.get("item"):
                out["holds"].append(str(h["item"]))
    else:
        for n, q in quote_variants(o).items():
            lines = [_line(l, book) for l in (q.get("line_items") or q.get("line_item") or q.get("lines") or []) if isinstance(l, dict)]
            out["variants"][n] = {"status": "generated", "lines": lines, "freight": to_cents(q.get("freight", q.get("freight_estimate"))),
                                  "subtotal": to_cents(q.get("subtotal")), "hst": to_cents(q.get("hst")), "total": to_cents(q.get("total")),
                                  "discount": to_cents(q.get("discount")), "raw": q}
        root = norm(o.get("quote_result") if isinstance(o.get("quote_result"), dict) else o)
        for k in ("hold_items", "holds", "hold", "held_items"):
            for h in root.get(k) or []:
                text = h.get("item") or h.get("product_code") or h.get("code") or h.get("description") if isinstance(h, dict) else h
                if text:
                    out["holds"].append(str(text))
        out["ship_to"] = root.get("ship_to_place") or root.get("ship_to")
    return out


def _line(l: dict[str, Any], book: PriceBook) -> dict[str, Any]:
    l = norm(l)
    code = l.get("code") or l.get("product_code") or l.get("product") or ""
    e = book.find(code)
    return {"code": str(code), "key": book.canon(code), "qty": float(l.get("qty", l.get("quantity")) or 0), "price": to_cents(l.get("unit_price", l.get("price"))),
            "category": l.get("category") or (e[2] if e else ""), "in_book": e is not None, "line_total": to_cents(l.get("line_total"))}


def label_variants(case: dict[str, Any], book: PriceBook) -> dict[int, dict[str, Any]]:
    """Issued estimates of a case as variants. ``variant_rule``: ``variants`` (default: one quote with variants when customer and site match, SCORING.md section 6)
    maps estimates in estimate-number order to Quote 1, 2, 3 (a fourth has no slot); ``separate`` keeps only the first estimate as the scored unit."""
    ests = [e for e in ((case.get("expected_accepted") or {}).get("estimates") or []) if isinstance(e, dict)]
    ests.sort(key=lambda e: str(e.get("estimate_number") or ""))
    if case.get("variant_rule") == "separate":
        ests = ests[:1]
    out: dict[int, dict[str, Any]] = {}
    for i, e in enumerate(ests[:3], start=1):
        lines = [_line({"code": l.get("product_code"), "qty": l.get("qty"), "unit_price": l.get("unit_price")}, book) for l in e.get("lines") or []]
        out[i] = {"estimate_number": e.get("estimate_number"), "lines": lines, "freight": to_cents(e.get("freight")), "total": to_cents(e.get("total")),
                  "discounted": bool(e.get("discounted")), "date": e.get("date"), "tax_rate": tax_rate_of(e)}
    return out


def _qty_map(lines: Iterable[dict[str, Any]]) -> dict[str, float]:
    m: dict[str, float] = {}
    for l in lines:
        m[l["key"]] = m.get(l["key"], 0.0) + l["qty"]
    return m


def _line_compare(expected: list[dict[str, Any]], actual: list[dict[str, Any]]) -> dict[str, Any]:
    e, a = _qty_map(expected), _qty_map(actual)
    missing, extra = sorted(set(e) - set(a)), sorted(set(a) - set(e))
    qty_bad = {k: {"expected": e[k], "actual": a[k]} for k in sorted(set(e) & set(a)) if abs(e[k] - a[k]) > 1e-9}
    tp = len(set(e) & set(a))
    p = tp / len(a) if a else (1.0 if not e else 0.0)
    r = tp / len(e) if e else (1.0 if not a else 0.0)
    return {"exact": not missing and not extra and not qty_bad, "missing": missing, "extra": extra, "qty_mismatch": qty_bad,
            "precision": round(p, 3), "recall": round(r, 3), "qty_match_rate": round((tp - len(qty_bad)) / tp, 3) if tp else None}


# --------------------------------------------------------------------------- hold overlap
def hold_overlap(agent: list[str], reference: list[str]) -> dict[str, Any]:
    a, r = [item_tokens(x) for x in agent], [item_tokens(x) for x in reference]
    pairs, _ua, _ur = match_token_sets(r, a)
    tp = len(pairs)
    union = len(a) + len(r) - tp
    return {"agent": len(a), "reference": len(r), "matched": tp, "jaccard": round(tp / union, 3) if union else 1.0,
            "precision": round(tp / len(a), 3) if a else (1.0 if not r else 0.0), "recall": round(tp / len(r), 3) if r else (1.0 if not a else 0.0)}


# --------------------------------------------------------------------------- reference B (the hard-coded agent's saved runs)
def build_parity_reference(runs: list[dict[str, Any]], book: PriceBook) -> Optional[dict[str, Any]]:
    """Majority line set and quantities per variant (a code in more than half of the runs; quantity = the most common one), the median totals, the reference holds
    (a hold in at least 3 of 5 runs, scaled: more than half) and the legacy agent's own repeatability (share of run pairs with the same Quote 1 line set)."""
    cans = [canon_output(r.get("output", r) if isinstance(r, dict) else {}, book) for r in runs]
    cans = [c for c in cans if c["variants"]]
    n = len(cans)
    if not n:
        return None
    need = n // 2 + 1
    variants: dict[int, dict[str, Any]] = {}
    for v in (1, 2, 3):
        present = [c["variants"][v] for c in cans if v in c["variants"]]
        if len(present) < need:
            continue
        seen: dict[str, list[float]] = {}
        for q in present:
            for k, qty in _qty_map(q["lines"]).items():
                seen.setdefault(k, []).append(qty)
        lines = [{"key": k, "qty": Counter(q).most_common(1)[0][0]} for k, q in sorted(seen.items()) if len(q) >= need]
        totals = [q["total"] for q in present if q["total"] is not None]
        variants[v] = {"lines": lines, "total": int(statistics.median(totals)) if totals else None, "runs_with_variant": len(present)}
    hold_counter: Counter = Counter()
    hold_text: dict[str, str] = {}
    for c in cans:
        for key in {" ".join(sorted(item_tokens(h))) for h in c["holds"]}:
            hold_counter[key] += 1
        for h in c["holds"]:
            hold_text.setdefault(" ".join(sorted(item_tokens(h))), h)
    holds = [hold_text[k] for k, cnt in hold_counter.items() if cnt >= need]
    sigs = [frozenset(_qty_map(c["variants"].get(1, {"lines": []})["lines"]).items()) for c in cans]
    pairs = [(i, j) for i in range(n) for j in range(i + 1, n)]
    repeat = round(sum(1 for i, j in pairs if sigs[i] == sigs[j]) / len(pairs), 3) if pairs else None
    return {"runs": n, "variants": variants, "holds": holds, "legacy_repeatability": repeat}


# --------------------------------------------------------------------------- scoring one run
def score_run(case: dict[str, Any], run: dict[str, Any], book: PriceBook, freight: FreightTable, parity: Optional[dict[str, Any]]) -> dict[str, Any]:
    labels = label_variants(case, book)
    status = run.get("status")
    out = canon_output(run.get("output"), book)
    q1 = out["variants"].get(1)
    res: dict[str, Any] = {"case_id": case["case_id"], "repeat": run.get("repeat"), "run_status": status, "outcome": out["outcome"] or run.get("outcome"),
                           "tokens": (run.get("tokens_in") or 0) + (run.get("tokens_out") or 0), "latency_ms": run.get("latency_ms"),
                           "gating": {}, "reported": {}, "details": {}, "failure_classes": []}
    classes: list[tuple[str, str]] = []
    if not q1 or not q1["lines"] or q1.get("status") not in (None, "generated"):
        res["gating"] = {"quote_1_present": False, "critical_pass": False}
        classes.append(("model", "no Quote 1 produced" + (f" (run {status}, outcome {out['outcome']})" if status or out["outcome"] else "")))
        res["failure_classes"] = _fmt(classes)
        return res
    g = res["gating"]
    g["quote_1_present"] = True
    # 1. line set and quantities against the issued estimate (Quote 1)
    lab1 = labels.get(1)
    if lab1:
        cmp1 = _line_compare(lab1["lines"], q1["lines"])
        g["line_set_exact"] = cmp1["exact"]
        res["details"]["line_set"] = {k: cmp1[k] for k in ("missing", "extra", "qty_mismatch")}
        res["reported"].update({"line_precision": cmp1["precision"], "line_recall": cmp1["recall"], "qty_match_rate": cmp1["qty_match_rate"]})
        for k in cmp1["missing"]:
            e = book.find(k)
            if k in {l["key"] for l in lab1["lines"] if not l["in_book"]}:
                classes.append(("data", f"expected line {k} is not in the v1.1 price book" + (" (it is in the reference table: a book gap)" if k in book.reference else " (nor in the reference table)")))
            elif any(k in "".join(ch for ch in h.upper() if ch.isalnum()) for h in out["holds"]):
                classes.append(("instruction", f"expected line {k} was held instead of quoted"))
            else:
                classes.append(("retrieval", f"expected line {k} (in the book: {bool(e)}) was not quoted or held"))
        for k in cmp1["extra"]:
            in_book = any(l["key"] == k and l["in_book"] for l in q1["lines"])
            classes.append(("instruction", f"line {k} quoted but not on the issued estimate") if in_book else ("model", f"line {k} is not a price-book code"))
        for k, d in cmp1["qty_mismatch"].items():
            classes.append(("extraction", f"quantity of {k}: expected {d['expected']:g}, quoted {d['actual']:g}"))
    else:
        g["line_set_exact"] = None
    # 2. price = rule book v1.1 for every quoted code
    bad_price, unknown = [], []
    for l in q1["lines"]:
        e = book.find(l["code"])
        if not e:
            unknown.append(l["code"])
        elif e[1] is None or l["price"] != e[1]:
            bad_price.append({"code": l["code"], "quoted": l["price"], "book": e[1]})
    g["price_v11"] = not bad_price and not unknown
    if bad_price or unknown:
        res["details"]["price"] = {"wrong": bad_price, "unknown_codes": unknown}
        classes += [("validator_gap", f"{b['code']} priced {b['quoted']} cents, v1.1 book {b['book']}") for b in bad_price]
        classes += [("model", f"line {code_key(c)} is not a price-book code") for c in unknown]
    stale = []
    if lab1:
        for l in lab1["lines"]:
            e = book.find(l["code"])
            if e and e[1] is not None and l["price"] is not None and l["price"] != e[1]:
                stale.append({"code": l["code"], "label": l["price"], "book": e[1]})
    res["reported"]["label_stale"] = stale
    # 3. freight is derived
    want = freight.expected_freight(q1["lines"], out["ship_to"])
    got = q1["freight"] if q1["freight"] is not None else 0
    g["freight_vs_rule"] = got == want
    res["reported"]["freight"] = {"stated": got, "rule": want, "label": lab1["freight"] if lab1 else None, "ship_to": out["ship_to"]}
    if got != want:
        classes.append(("validator_gap", f"freight {got} cents, controlled-freight rule gives {want}"))
    # 4. arithmetic on every variant present
    arith_ok, arith_bad = True, {}
    for n, q in sorted(out["variants"].items()):
        if q["status"] not in (None, "generated"):
            continue
        a = arith_check({"lines": [{"qty": l["qty"], "unit_price": l["price"] / 100 if l["price"] is not None else 0} for l in q["lines"]],
                         "freight": (q["freight"] or 0) / 100, "subtotal": _d(q["subtotal"]), "hst": _d(q["hst"]), "total": _d(q["total"])},
                        rate=lab1.get("tax_rate") if lab1 else None, tolerance_cents=ARITH_TOLERANCE, require_totals=True)
        if not a["ok"]:
            arith_ok = False
            arith_bad[f"quote_{n}"] = a["mismatches"]
    g["arithmetic"] = arith_ok
    if not arith_ok:
        res["details"]["arithmetic"] = arith_bad
        classes.append(("validator_gap", "arithmetic: " + ", ".join(arith_bad)))
    g["critical_pass"] = bool(g.get("line_set_exact") is True and g["price_v11"] and g["freight_vs_rule"] and arith_ok)
    # reported: old-estimate totals (information only)
    if lab1 and lab1["total"] and q1["total"] is not None:
        res["reported"]["total_vs_issued_pct"] = round(100.0 * (q1["total"] - lab1["total"]) / lab1["total"], 2)
        res["reported"]["issued_estimate_discounted"] = lab1["discounted"]
    # 5. Quote 2/3 presence and content (variant rule), reported
    present = {n for n, q in out["variants"].items() if n > 1 and q["status"] in (None, "generated") and q["lines"]}
    expected = set(labels) - {1}
    res["reported"]["variants"] = {"expected": sorted(expected), "present": sorted(present), "presence_match": present == expected, "variant_rule": case.get("variant_rule", "variants")}
    for n in sorted(expected & present):
        c = _line_compare(labels[n]["lines"], out["variants"][n]["lines"])
        res["reported"]["variants"][f"q{n}_line_set_exact"] = c["exact"]
    if present != expected:
        classes.append(("instruction", f"Quote 2/3 presence: expected {sorted(expected)}, produced {sorted(present)}"))
    # 6. parity with the hard-coded agent (reference B) and hold overlap
    if parity:
        pv = parity["variants"]
        if 1 in pv:
            c = _line_compare([{"key": l["key"], "qty": l["qty"]} for l in pv[1]["lines"]], q1["lines"])
            res["reported"]["parity"] = {"line_set_exact": c["exact"], "precision": c["precision"], "recall": c["recall"], "qty_match_rate": c["qty_match_rate"],
                                         "missing": c["missing"], "extra": c["extra"],
                                         "total_delta_cents": (q1["total"] - pv[1]["total"]) if q1["total"] is not None and pv[1]["total"] is not None else None,
                                         "variants_match": {1, *present} == set(pv), "legacy_repeatability": parity["legacy_repeatability"], "reference_runs": parity["runs"]}
        res["reported"]["holds"] = hold_overlap(out["holds"], parity["holds"])
    res["failure_classes"] = _fmt(classes)
    return res


def _d(cents: Optional[int]) -> Optional[float]:
    return None if cents is None else cents / 100


def _fmt(classes: list[tuple[str, str]]) -> list[dict[str, str]]:
    seen, out = set(), []
    for c, why in classes:
        if (c, why) not in seen:
            seen.add((c, why))
            out.append({"class": c, "why": why, "confidence": "first guess: confirm from the run trace"})
    return out


# --------------------------------------------------------------------------- loading and the whole evaluation
def load_dev_cases(cases_dir: str, only: Optional[Iterable[str]] = None) -> list[dict[str, Any]]:
    """The scored DEV cases only, from the frozen split. Holdout and excluded ids are refused by name; their files are never opened."""
    path = os.path.join(cases_dir, "split.json")
    try:
        doc = load_split(path)
    except SplitError as exc:
        raise AdapterError(str(exc)) from None
    ids = scored_ids(doc, "dev")
    if only:
        bad = [c for c in only if c not in ids]
        if bad:
            raise AdapterError(f"not a scored dev case (holdout, excluded or unknown, never opened here): {', '.join(bad)}")
        ids = [c for c in ids if c in set(only)]
    cases = []
    for cid in ids:
        with open(os.path.join(cases_dir, "quote", cid + ".json"), encoding="utf-8") as fh:
            cases.append(json.load(fh))
    return cases


def _read_runs(directory: Optional[str], case_id: str) -> list[dict[str, Any]]:
    if not directory:
        return []
    d = os.path.join(directory, case_id)
    if not os.path.isdir(d):
        return []
    runs = []
    for fn in sorted(os.listdir(d)):
        m = re.match(r"run-(\d+)\.json$", fn)
        if m:
            with open(os.path.join(d, fn), encoding="utf-8") as fh:
                r = json.load(fh)
            r = r if isinstance(r, dict) and "output" in r else {"output": r}
            r.setdefault("repeat", int(m.group(1)))
            runs.append(r)
    return runs


def evaluate(cases_dir: str, results_dir: str, *, price_book: Optional[str] = None, freight_csv: Optional[str] = None, parity_dir: Optional[str] = None,
             only: Optional[Iterable[str]] = None, config: ScoringConfig) -> dict[str, Any]:
    book, ft = PriceBook.load(price_book or config.path("price_book")), FreightTable.load(freight_csv or config.path("freight_table"))
    if config.data.get("reference_table"):
        book.load_reference(config.path("reference_table"))
    ft.package_category, ft.blocking = config.package_category, config.blocking
    cases = load_dev_cases(cases_dir, only)
    rows: list[dict[str, Any]] = []
    per_case: dict[str, Any] = {}
    for case in cases:
        cid = case["case_id"]
        parity = build_parity_reference(_read_runs(parity_dir, cid), book)
        runs = _read_runs(results_dir, cid)
        scored = [score_run(case, r, book, ft, parity) for r in runs]
        rows += scored
        passes = [s["gating"].get("critical_pass") for s in scored]
        fc = Counter(f["class"] for s in scored for f in s["failure_classes"])
        per_case[cid] = {"runs": len(scored), "critical_pass_rate": round(sum(1 for p in passes if p) / len(passes), 3) if passes else None,
                         "tags": case.get("tags", []), "failure_classes": dict(fc), "parity_reference_runs": parity["runs"] if parity else 0,
                         "scored_runs": scored}
    done = [c for c in per_case.values() if c["runs"]]
    allrows = [s for c in done for s in c["scored_runs"]]
    n = len(allrows)

    def rate(key: str) -> Optional[float]:
        vals = [s["gating"].get(key) for s in allrows if s["gating"].get(key) is not None]
        return round(sum(1 for v in vals if v) / len(vals), 3) if vals else None

    summary = {"cases_scored": len(done), "cases_waiting": sorted(c for c, v in per_case.items() if not v["runs"]), "runs": n,
               "critical_pass_rate": rate("critical_pass"), "line_set_exact_rate": rate("line_set_exact"), "price_v11_rate": rate("price_v11"),
               "freight_vs_rule_rate": rate("freight_vs_rule"), "arithmetic_rate": rate("arithmetic"),
               "cases_below_3_of_5": sorted(c for c, v in per_case.items() if v["runs"] and v["critical_pass_rate"] is not None and v["critical_pass_rate"] < 0.6),
               "tokens": sum(s["tokens"] for s in allrows), "failure_classes": dict(Counter(f["class"] for s in allrows for f in s["failure_classes"]))}
    return {"title": config.data["title"], "scoring_definition": config.data["scoring_definition"], "split_sha256": load_split(os.path.join(cases_dir, "split.json"))["sha256"],
            "excluded_not_scored": sorted(excluded(load_split(os.path.join(cases_dir, "split.json")))), "summary": summary, "cases": per_case}


def render_markdown(report: dict[str, Any]) -> str:
    s = report["summary"]
    pct = lambda x: "-" if x is None else f"{round(100 * x)} %"  # noqa: E731
    L = ["# " + report.get("title", "Quote dev run: scorer report"), "",
         f"Split sha256 `{report['split_sha256'][:16]}…` · dev cases scored {s['cases_scored']} · runs {s['runs']} · tokens {s['tokens']:,}", "",
         f"Critical pass **{pct(s['critical_pass_rate'])}** · line set {pct(s['line_set_exact_rate'])} · price v1.1 {pct(s['price_v11_rate'])} · freight rule {pct(s['freight_vs_rule_rate'])} · arithmetic {pct(s['arithmetic_rate'])}",
         f"Cases below 3/5: {', '.join(s['cases_below_3_of_5']) or 'none'} · waiting for runs: {', '.join(s['cases_waiting']) or 'none'}", "",
         "| case | runs | pass | line set | price v1.1 | freight | arith | Q2/3 | parity lines | holds J | failure classes |", "|---|---|---|---|---|---|---|---|---|---|---|"]
    for cid, c in sorted(report["cases"].items()):
        rs = c["scored_runs"]
        if not rs:
            L.append(f"| {cid} | 0 | - | - | - | - | - | - | - | - | waiting |")
            continue
        m = lambda k: pct(sum(1 for r in rs if r["gating"].get(k)) / len(rs))  # noqa: E731
        v = lambda r: r["reported"].get("variants", {}).get("presence_match")  # noqa: E731
        par = [r["reported"]["parity"]["line_set_exact"] for r in rs if "parity" in r["reported"]]
        hj = [r["reported"]["holds"]["jaccard"] for r in rs if "holds" in r["reported"]]
        L.append(f"| {cid} | {len(rs)} | {pct(c['critical_pass_rate'])} | {m('line_set_exact')} | {m('price_v11')} | {m('freight_vs_rule')} | {m('arithmetic')} | "
                 f"{pct(sum(1 for r in rs if v(r)) / len(rs))} | {pct(sum(par) / len(par)) if par else '-'} | {round(sum(hj) / len(hj), 2) if hj else '-'} | "
                 f"{', '.join(f'{k} {n}' for k, n in sorted(c['failure_classes'].items())) or '-'} |")
    L += ["", "Failure classes are first guesses from the numbers (retrieval, instruction, data, extraction, model, validator_gap): read the run before acting.",
          "Stale labels (old estimate prices that disagree with the v1.1 book) are listed per run under `reported.label_stale` and are not agent failures."]
    return "\n".join(L) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="quote_adapter")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("score")
    s.add_argument("--cases", required=True)
    s.add_argument("--results", required=True)
    s.add_argument("--parity")
    s.add_argument("--out", required=True)
    s.add_argument("--case", action="append")
    s.add_argument("--config", required=True, help="benchmark scoring config of the set (benchmarks/<set>/quote-scoring.json)")
    s.add_argument("--price-book")
    s.add_argument("--freight")
    a = ap.parse_args(argv)
    try:
        rep = evaluate(a.cases, a.results, price_book=a.price_book, freight_csv=a.freight, parity_dir=a.parity, only=a.case, config=ScoringConfig.load(a.config))
    except AdapterError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "quote-score.json"), "w", encoding="utf-8") as fh:
        json.dump(rep, fh, indent=1)
    md = render_markdown(rep)
    with open(os.path.join(a.out, "quote-score.md"), "w", encoding="utf-8") as fh:
        fh.write(md)
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
