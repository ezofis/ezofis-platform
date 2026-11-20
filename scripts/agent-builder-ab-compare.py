#!/usr/bin/env python3
"""Accuracy gate for token-saving changes. READ-ONLY, offline: compares two sets of saved runs (BEFORE and AFTER) case by case and prints every
difference in substance, plus the token totals. Writes nothing, imports nothing from the app. Customer data stays where the run files are.

A "run set" is a folder of ``<case>/run-N.json`` files (what ``scripts/agent-builder-dev-run.py`` and ``~/algonquin-quote/run_scopes.py`` save).

    python3 -I scripts/agent-builder-ab-compare.py BEFORE_DIR AFTER_DIR            # exit 0 = identical in substance, 1 = differences, 2 = usage

Per case and run number it compares: status, outcome, release_status, the lines of every quote (code, qty, unit price, line total, as a multiset:
line order and wording do not matter), each quote's subtotal / freight / discount / hst / total, quote_1_total, and the hold items (item + level).
Free text (notes, descriptions, summaries, trace) is NOT compared: the model words it differently on every run. A case present in only one set
is reported. Tokens: input, output, other steps and cached input, before and after, per case and in total.
"""
from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any

MONEY = ("subtotal", "freight", "discount", "hst", "total")


def _num(x: Any) -> Any:
    try:
        return round(float(x), 2)
    except (TypeError, ValueError):
        return x if x not in ("", None) else None


def _code(c: Any) -> str:
    return re.sub(r"\s+", " ", str(c or "").strip().upper())


def line_key(line: dict[str, Any]) -> tuple:
    return (_code(line.get("code")), _num(line.get("qty")), _num(line.get("unit_price")), _num(line.get("line_total")))


def digest(run: dict[str, Any]) -> dict[str, Any]:
    out = run.get("output") or {}
    quotes = []
    for q in out.get("quotes") or []:
        quotes.append({"variant": q.get("variant"), "lines": Counter(line_key(l) for l in q.get("lines") or [] if isinstance(l, dict)),
                       **{k: _num(q.get(k)) for k in MONEY}})
    return {"status": run.get("status"), "outcome": run.get("outcome"), "release_status": out.get("release_status"),
            "quote_1_total": _num(out.get("quote_1_total")), "quotes": quotes,
            "holds": Counter((_code(h.get("item")), str(h.get("level") or "").upper()) for h in out.get("hold_items") or [] if isinstance(h, dict))}


def _fmt(k: tuple) -> str:
    return f"{k[0]}  qty {k[1]}  unit {k[2]}  total {k[3]}"


def diff(a: dict[str, Any], b: dict[str, Any]) -> list[str]:
    out = []
    for f in ("status", "outcome", "release_status", "quote_1_total"):
        if a[f] != b[f]:
            out.append(f"{f}: {a[f]!r} -> {b[f]!r}")
    if len(a["quotes"]) != len(b["quotes"]):
        out.append(f"number of quotes: {len(a['quotes'])} -> {len(b['quotes'])}")
    for i, (qa, qb) in enumerate(zip(a["quotes"], b["quotes"]), 1):
        for f in ("variant", *MONEY):
            if qa[f] != qb[f]:
                out.append(f"quote {i} {f}: {qa[f]!r} -> {qb[f]!r}")
        for k, n in (qa["lines"] - qb["lines"]).items():
            out.append(f"quote {i} line only BEFORE (x{n}): {_fmt(k)}")
        for k, n in (qb["lines"] - qa["lines"]).items():
            out.append(f"quote {i} line only AFTER  (x{n}): {_fmt(k)}")
    for k, n in (a["holds"] - b["holds"]).items():
        out.append(f"hold only BEFORE (x{n}): {k[0]} [{k[1]}]")
    for k, n in (b["holds"] - a["holds"]).items():
        out.append(f"hold only AFTER  (x{n}): {k[0]} [{k[1]}]")
    return out


def tokens(run: dict[str, Any]) -> dict[str, int]:
    steps = run.get("steps") or {}
    cached = int(run.get("cached_tokens_in") or 0) + sum(int((s or {}).get("cached_tokens_in") or 0) for n, s in steps.items() if "quote" not in n.lower())
    return {"in": int(run.get("tokens_in") or 0), "out": int(run.get("tokens_out") or 0), "other": int(run.get("other_tokens") or 0), "cached": cached}


def load_set(folder: Path) -> dict[str, dict[str, Any]]:
    runs: dict[str, dict[str, Any]] = {}
    for f in sorted(folder.glob("*/run-*.json")):
        try:
            runs[f"{f.parent.name}#{f.stem.split('-')[-1]}"] = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            print(f"skipped unreadable file {f}", file=sys.stderr)
    return runs


def compare(before: dict[str, dict[str, Any]], after: dict[str, dict[str, Any]]) -> tuple[str, bool]:
    lines: list[str] = []
    differs = False
    tb, ta = Counter(), Counter()
    for case in sorted(set(before) | set(after)):
        if case not in before or case not in after:
            lines.append(f"{case}: only in {'BEFORE' if case in before else 'AFTER'}")
            differs = True
            continue
        d = diff(digest(before[case]), digest(after[case]))
        t0, t1 = tokens(before[case]), tokens(after[case])
        tb.update(t0)
        ta.update(t1)
        tot0, tot1 = t0["in"] + t0["out"] + t0["other"], t1["in"] + t1["out"] + t1["other"]
        lines.append(f"{case}: {'IDENTICAL' if not d else 'DIFFERENT'}   tokens {tot0:,} -> {tot1:,}   (quote step in {t0['in']:,} -> {t1['in']:,}, cached {t0['cached']:,} -> {t1['cached']:,})")
        for x in d:
            lines.append("    " + x)
        differs = differs or bool(d)
    tot0, tot1 = sum(tb[k] for k in ("in", "out", "other")), sum(ta[k] for k in ("in", "out", "other"))
    pct = f"{(tot1 - tot0) / tot0 * 100:+.1f}%" if tot0 else "n/a"
    lines.append("")
    lines.append(f"TOTAL tokens (all steps)  {tot0:,} -> {tot1:,}  ({pct});  cached {tb['cached']:,} -> {ta['cached']:,}  [measured from the saved runs]")
    lines.append("RESULT: " + ("OUTPUTS DIFFER, do not ship" if differs else "all compared cases identical in substance"))
    return "\n".join(lines), differs


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    b, a = Path(argv[0]), Path(argv[1])
    if not b.is_dir() or not a.is_dir():
        print("both arguments must be folders of <case>/run-N.json files", file=sys.stderr)
        return 2
    text, differs = compare(load_set(b), load_set(a))
    print(text)
    return 1 if differs else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
