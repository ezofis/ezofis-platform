"""Baseline mode: score RECORDED raw outputs of today's agent against the accepted labels. No model call, no database.

Cases carry ``expected_raw``: the recorded runs of the old agent (``[{decision, result, started_at}]``). Each recorded run is
scored exactly like a candidate run would be (same scorers, same report), which gives the bar a candidate has to clear and,
when a case has several recorded runs, the run-to-run variation (noise floor) of the old agent. The recorded runs were
produced by changing code versions, so this is a rough floor, not a clean measurement (design 17.9).
"""
from __future__ import annotations

from collections import Counter
from typing import Any, Optional

from app.agent_builder.evaluation.cases import EvalCase
from app.agent_builder.evaluation.report import build_report
from app.agent_builder.evaluation.rows import ResultRow, score_outcome


def _output_of(case: EvalCase, run: dict[str, Any]) -> Optional[dict[str, Any]]:
    res = run.get("result")
    if isinstance(res, dict) and res:
        return res
    if case.kind == "qualifier" and run.get("decision"):
        return {"qualify": run["decision"], "project_type": run.get("project_type")}
    return None


def baseline_rows(cases: list[EvalCase], *, price_agnostic: bool = False, require_totals: bool = False) -> tuple[list[ResultRow], dict[str, Any]]:
    rows: list[ResultRow] = []
    skipped: Counter = Counter()
    latest: dict[str, ResultRow] = {}
    for case in cases:
        runs = sorted(case.raw_runs, key=lambda r: str(r.get("started_at") or ""))
        if not runs:
            skipped["no_raw_runs"] += 1
            continue
        if not case.expected_accepted:
            skipped["no_accepted_label"] += 1
            continue
        for i, run in enumerate(runs):
            out = _output_of(case, run)
            if out is None:
                skipped["raw_run_without_output"] += 1
                continue
            row = score_outcome(case, status="succeeded", output=out, price_agnostic=price_agnostic, require_totals=require_totals, raw_reference=False)
            row.repeat = i
            rows.append(row)
            latest[case.case_id] = row
    extra: dict[str, Any] = {"skipped_cases": dict(sorted(skipped.items())), "scored_runs": len(rows), "scored_cases": len({r.case_id for r in rows})}
    q_latest = [r for r in latest.values() if r.kind == "qualifier" and r.critical is not None]
    if q_latest:
        extra["qualifier_latest_run_per_case"] = {"cases": len(q_latest), "decision_match": sum(1 for r in q_latest if r.critical), "rate": round(sum(1 for r in q_latest if r.critical) / len(q_latest), 4)}
    q_all = [r for r in rows if r.kind == "qualifier" and r.critical is not None]
    if q_all:
        matrix = Counter((_expected(cases, r.case_id), (r.signature or {}).get("decision")) for r in q_all)
        extra["qualifier_expected_vs_actual"] = {f"{e} -> {a}": n for (e, a), n in sorted(matrix.items(), key=lambda kv: (str(kv[0][0]), str(kv[0][1])))}
        extra["qualifier_exact_runs"] = {"matched": sum(1 for r in q_all if r.critical), "of": len(q_all)}
    return rows, extra


def _expected(cases: list[EvalCase], case_id: str) -> Optional[str]:
    return next((c.accepted_decision for c in cases if c.case_id == case_id), None)


def run_baseline(cases: list[EvalCase], *, price_agnostic: bool = False, require_totals: bool = False, case_set: str = "", generated_at: str = "") -> dict[str, Any]:
    rows, extra = baseline_rows(cases, price_agnostic=price_agnostic, require_totals=require_totals)
    meta = {"mode": "baseline", "title": "recorded runs of today's agent (baseline)", "agent": "recorded raw runs", "version": "-", "case_set": case_set or "-",
            "split": ",".join(sorted({c.split for c in cases})) or "-", "repeats": "recorded runs (variable per case)",
            "settings": {"price_agnostic": price_agnostic},
            "notes": ["no model call: recorded raw outputs scored against accepted labels",
                      "recorded runs come from changing code versions: a rough floor, not a clean measurement"]}
    report = build_report(rows, meta=meta, generated_at=generated_at)
    report["extra"] = extra
    return report
