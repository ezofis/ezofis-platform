"""Side-by-side comparison of two sets of saved quote runs on the same DEV cases: the hard-coded agent (baseline) and the generic agent. Offline: no model, no network.

Per case (the first saved run of each side; the line-set pass rate over all saved runs is kept in the JSON): line set + quantities against the issued estimate, the Quote 1
total and its difference to the issued total, Quote 2/3 presence against the labels, the hold items, and which side matches the issued estimate (line set exact; the price of an
old estimate is information only, SCORING.md). Where the two disagree the row is flagged. Only the scored DEV cases of ``split.json`` are opened (holdout is refused).

    python -m app.agent_builder.evaluation.run_compare --cases DIR --baseline RUNS --generic RUNS --config quote-scoring.json [--out FILE.md]
"""
from __future__ import annotations

import argparse
import os
import sys
from typing import Any, Optional

from . import quote_adapter as qa


def _side(case: dict[str, Any], runs: list[dict[str, Any]], book, ft) -> Optional[dict[str, Any]]:
    """One side of one case from its saved runs (None when nothing was run)."""
    if not runs:
        return None
    scored = [qa.score_run(case, r, book, ft, None) for r in runs]
    s = scored[0]
    out = qa.canon_output(runs[0].get("output"), book)
    q1 = out["variants"].get(1) or {}
    rep = s["reported"]
    var = rep.get("variants") or {}
    lab = qa.label_variants(case, book).get(1) or {}
    ls = s["details"].get("line_set") or {}
    return {"runs": len(runs), "line_set_exact": s["gating"].get("line_set_exact"), "line_set_pass_rate": round(sum(1 for x in scored if x["gating"].get("line_set_exact")) / len(scored), 3),
            "critical_pass": s["gating"].get("critical_pass"), "quote_1": bool(s["gating"].get("quote_1_present")),
            "total": q1.get("total"), "freight": q1.get("freight"), "issued_total": lab.get("total"), "total_vs_issued_pct": rep.get("total_vs_issued_pct"),
            "variants_present": var.get("present", []), "variants_expected": var.get("expected", []), "variants_match": var.get("presence_match"),
            "no_lines": not q1.get("lines"), "holds": out["holds"], "tokens": sum(x["tokens"] for x in scored), "missing": ls.get("missing", []), "extra": ls.get("extra", []),
            "qty_mismatch": sorted(ls.get("qty_mismatch", {}))}


def compare(cases_dir: str, baseline_dir: str, generic_dir: str, *, config: qa.ScoringConfig, only=None) -> dict[str, Any]:
    book, ft = qa.PriceBook.load(config.path("price_book")), qa.FreightTable.load(config.path("freight_table"))
    if config.data.get("reference_table"):
        book.load_reference(config.path("reference_table"))
    ft.package_category, ft.blocking = config.package_category, config.blocking
    rows = []
    for case in qa.load_dev_cases(cases_dir, only):
        cid = case["case_id"]
        b = _side(case, qa._read_runs(baseline_dir, cid), book, ft)
        g = _side(case, qa._read_runs(generic_dir, cid), book, ft)
        flags: list[str] = []
        winner = None
        if b and g:
            if bool(b["line_set_exact"]) != bool(g["line_set_exact"]):
                flags.append("line set differs in correctness")
            elif sorted(b["missing"] + b["extra"] + b["qty_mismatch"]) != sorted(g["missing"] + g["extra"] + g["qty_mismatch"]):
                flags.append("both off, in different lines")
            if b["total"] is not None and g["total"] is not None and b["total"] != g["total"]:
                flags.append("total differs")
            if b["variants_present"] != g["variants_present"]:
                flags.append("Quote 2/3 differ")
            if qa.hold_overlap(b["holds"], g["holds"])["jaccard"] != 1.0:
                flags.append("holds differ")
            bm, gm = bool(b["line_set_exact"]), bool(g["line_set_exact"])
            winner = "both" if bm and gm else "hard-coded" if bm else "generic" if gm else "neither"
        rows.append({"case_id": cid, "tags": case.get("tags", []), "hard_coded": b, "generic": g, "matches_issued": winner, "flags": flags})
    both = [r for r in rows if r["hard_coded"] and r["generic"]]

    def count(side: str, k: str) -> int:
        return sum(1 for r in both if r[side][k])

    summary = {"cases": len(rows), "compared": len(both), "waiting_hard_coded": [r["case_id"] for r in rows if not r["hard_coded"]], "waiting_generic": [r["case_id"] for r in rows if not r["generic"]],
               "line_set_exact": {"hard_coded": count("hard_coded", "line_set_exact"), "generic": count("generic", "line_set_exact")},
               "critical_pass": {"hard_coded": count("hard_coded", "critical_pass"), "generic": count("generic", "critical_pass")},
               "variants_match": {"hard_coded": count("hard_coded", "variants_match"), "generic": count("generic", "variants_match")},
               "match_issued": {k: sum(1 for r in both if r["matches_issued"] == k) for k in ("both", "hard-coded", "generic", "neither")},
               "differing_cases": [r["case_id"] for r in both if r["flags"]],
               "tokens": {"hard_coded": sum(r["hard_coded"]["tokens"] for r in both), "generic": sum(r["generic"]["tokens"] for r in both)}}
    return {"summary": summary, "cases": rows}


def _money(c: Optional[int]) -> str:
    return "-" if c is None else f"{c / 100:,.2f}"


def _mark(v: Any, held: bool = False) -> str:
    if held:
        return "no lines (held)"
    return "-" if v is None else ("yes" if v else "NO")


def _pct(x: Optional[float]) -> str:
    return "-" if x is None else f"{x:+.1f}"


def _q(x: list[int]) -> str:
    return ",".join(f"Q{n}" for n in x) or "none"


def render_markdown(rep: dict[str, Any]) -> str:
    s = rep["summary"]
    L = ["# Hard-coded agent vs generic agent, same dev cases", "",
         f"Cases {s['cases']} · compared (both sides run) {s['compared']} · waiting for hard-coded: {', '.join(s['waiting_hard_coded']) or 'none'} · waiting for generic: {', '.join(s['waiting_generic']) or 'none'}", "",
         "| measure (cases of the compared set) | hard-coded | generic |", "|---|---|---|",
         f"| line set + quantities exact vs issued estimate | {s['line_set_exact']['hard_coded']} | {s['line_set_exact']['generic']} |",
         f"| critical pass (line set, v1.1 prices, freight rule, arithmetic) | {s['critical_pass']['hard_coded']} | {s['critical_pass']['generic']} |",
         f"| Quote 2/3 presence matches the labels | {s['variants_match']['hard_coded']} | {s['variants_match']['generic']} |",
         f"| tokens (all runs) | {s['tokens']['hard_coded']:,} | {s['tokens']['generic']:,} |", "",
         f"Matches the issued estimate (line set): both {s['match_issued']['both']} · only hard-coded {s['match_issued']['hard-coded']} · only generic {s['match_issued']['generic']} · neither {s['match_issued']['neither']}",
         f"Cases where the two differ: {', '.join(s['differing_cases']) or 'none'}", "",
         "| case | matches issued | line set HC / GEN | total HC | total GEN | issued total | total vs issued % HC / GEN | Q2/3 expected | Q2/3 HC / GEN | holds HC / GEN | differences |",
         "|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rep["cases"]:
        b, g = r["hard_coded"], r["generic"]
        if not b or not g:
            L.append(f"| {r['case_id']} | waiting ({'hard-coded' if not b else 'generic'} not run) | - | - | - | - | - | - | - | - | - |")
            continue
        L.append(f"| {r['case_id']} | {r['matches_issued']} | {_mark(b['line_set_exact'], b['no_lines'])} / {_mark(g['line_set_exact'], g['no_lines'])} | {_money(b['total']) if not b['no_lines'] else 'no quote lines (held)'} | {_money(g['total']) if not g['no_lines'] else 'no quote lines (held)'} | {_money(b['issued_total'])} | "
                 f"{_pct(b['total_vs_issued_pct'])} / {_pct(g['total_vs_issued_pct'])} | {_q(b['variants_expected'])} | {_q(b['variants_present'])} / {_q(g['variants_present'])} | "
                 f"{len(b['holds'])} / {len(g['holds'])} | {'; '.join(r['flags']) or '-'} |")
    L += ["", "HC = hard-coded, GEN = generic. Totals are Quote 1 incl. tax. An issued estimate's prices are informational (old, often discounted): `matches issued` rests on the line set and quantities.",
          "Several saved runs per case (R > 1): totals, holds and variants shown are the first run's; the line-set pass rate over all saved runs is in the JSON (`line_set_pass_rate`)."]
    return "\n".join(L) + "\n"


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="run_compare")
    ap.add_argument("--cases", required=True)
    ap.add_argument("--baseline", required=True)
    ap.add_argument("--generic", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--out")
    ap.add_argument("--case", action="append")
    a = ap.parse_args(argv)
    try:
        rep = compare(a.cases, a.baseline, a.generic, config=qa.ScoringConfig.load(a.config), only=a.case)
    except qa.AdapterError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    md = render_markdown(rep)
    if a.out:
        os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
        with open(a.out, "w", encoding="utf-8") as fh:
            fh.write(md)
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
