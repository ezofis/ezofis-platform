"""Reports: ``report.json`` + ``report.md`` from scored rows, and side-by-side comparison of two reports (candidate vs baseline).

Everything here is deterministic and pure (the caller supplies ``generated_at``), so the rendered markdown is snapshot-testable.
Failure classes are the ones detectable from the scores: ``runner_failure``, ``review_outcome``, ``wrong_decision``,
``hard_reversal`` (qualify vs disqualify), ``missing_item`` / ``extra_item``, ``wrong_quantity``, ``wrong_price``,
``freight_mismatch``, ``arithmetic``, ``missing_variant`` / ``missing_quote``. Root-cause classes (missing instruction, retrieval
miss, ...) need a trace review and are not guessed here.
"""
from __future__ import annotations

import json
from collections import Counter
from typing import Any, Iterable, Optional

from app.agent_builder.evaluation import scoring
from app.agent_builder.evaluation.rows import ResultRow

SCHEMA = "agent-builder-eval-report/1"

HEADLINE: dict[str, list[str]] = {
    "qualifier": ["decision_match", "hard_reversal", "review_outcome", "project_type_match", "matched_items_precision", "matched_items_recall",
                  "matched_items_f1", "excluded_recall"],
    "quote": ["exact_line_set", "arith_consistent", "line_set_precision", "line_set_recall", "line_set_f1", "qty_match_rate", "price_match_rate",
              "freight_match", "total_match_exact", "total_abs_delta_pct", "variants_present_match"],
}
LABELS = {
    "critical_pass_rate": "critical pass rate", "decision_match": "decision matches label", "hard_reversal": "hard reversals (qualify vs disqualify)",
    "review_outcome": "needs review", "project_type_match": "project type matches", "matched_items_precision": "matched items precision",
    "matched_items_recall": "matched items recall", "matched_items_f1": "matched items F1", "excluded_recall": "excluded items recall",
    "exact_line_set": "exact line set", "arith_consistent": "arithmetic consistent", "line_set_precision": "line set precision",
    "line_set_recall": "line set recall", "line_set_f1": "line set F1", "qty_match_rate": "quantity match rate", "price_match_rate": "price match rate",
    "freight_match": "freight matches", "total_match_exact": "total matches exactly", "total_abs_delta_pct": "mean |total delta| %",
    "total_delta_pct": "mean total delta %", "variants_present_match": "Quote 2/3 presence", "failed_rate": "runner failures",
}
PERCENT_POINT_KEYS = {"total_abs_delta_pct", "total_delta_pct"}
LOWER_IS_BETTER = {"hard_reversal", "review_outcome", "failed_rate", "total_abs_delta_pct"}
MAX_DIFF_CASES = 40


# ------------------------------------------------------------------- building
def _mean(xs: list[float]) -> Optional[float]:
    return round(sum(xs) / len(xs), 4) if xs else None


def _pct_rank(xs: list[int], q: float) -> Optional[int]:
    if not xs:
        return None
    s = sorted(xs)
    return s[min(len(s) - 1, int(round(q * (len(s) - 1))))]


def summarize_rows(rows: list[ResultRow]) -> dict[str, Any]:
    crit = [1.0 if r.critical else 0.0 for r in rows if r.critical is not None]
    raw = scoring.aggregate([r.raw_metrics for r in rows if r.raw_metrics])
    out: dict[str, Any] = {
        "runs": len(rows), "cases": len({r.case_id for r in rows}), "critical_pass_rate": _mean(crit), "critical_n": len(crit),
        "failed_rate": _mean([1.0 if r.status == "failed" else 0.0 for r in rows]),
        "review_status_rate": _mean([1.0 if r.status == "review" else 0.0 for r in rows]),
        "metrics": scoring.aggregate([r.metrics for r in rows]),
    }
    if raw:
        out["vs_raw"] = raw
    return out


def _cost(rows: list[ResultRow]) -> dict[str, Any]:
    tok = [r.tokens for r in rows if r.tokens is not None]
    lat = [r.latency_ms for r in rows if r.latency_ms is not None]
    tin = sum(r.tokens_in or 0 for r in rows)
    tout = sum(r.tokens_out or 0 for r in rows)
    return {"runs": len(rows), "runs_with_usage": len(tok), "tokens_in": tin, "tokens_out": tout, "tokens_total": tin + tout,
            "mean_tokens_per_run": round(sum(tok) / len(tok)) if tok else None,
            "latency_ms": {"mean": round(sum(lat) / len(lat)) if lat else None, "p50": _pct_rank(lat, 0.5), "p95": _pct_rank(lat, 0.95)}}


def _case_entry(case_id: str, rows: list[ResultRow]) -> dict[str, Any]:
    rows = sorted(rows, key=lambda r: r.repeat)
    crit = [1.0 if r.critical else 0.0 for r in rows if r.critical is not None]
    fails = Counter(f for r in rows for f in r.failures)
    bad = next((r for r in rows if r.critical is False or (r.critical is None and r.failures)), None)
    decisions = Counter(str((r.signature or {}).get("decision")) for r in rows if r.kind == "qualifier")
    return {
        "case_id": case_id, "kind": rows[0].kind, "tags": rows[0].tags, "runs": len(rows), "critical_pass_rate": _mean(crit),
        "failing_runs": sum(1 for r in rows if r.critical is False), "statuses": dict(sorted(Counter(r.status for r in rows).items())),
        "decisions": dict(sorted(decisions.items())) if decisions else None, "failure_classes": dict(sorted(fails.items())),
        "example_diff": {"repeat": bad.repeat, "failures": bad.failures, "details": bad.details, "error": bad.error} if bad else None,
        "unreadable_inputs": rows[0].unreadable_inputs, "run_ids": [r.run_id for r in rows if r.run_id],
    }


def build_report(rows: list[ResultRow], *, meta: dict[str, Any], generated_at: str = "") -> dict[str, Any]:
    """Assemble the report (a plain JSON-able dict) from scored rows. ``meta`` is free-form context (agent, version, settings...)."""
    by_kind: dict[str, list[ResultRow]] = {}
    for r in rows:
        by_kind.setdefault(r.kind, []).append(r)
    summary: dict[str, Any] = {}
    by_tag: dict[str, Any] = {}
    stability: dict[str, Any] = {}
    for kind, rs in sorted(by_kind.items()):
        summary[kind] = summarize_rows(rs)
        tags: dict[str, list[ResultRow]] = {}
        for r in rs:
            for t in r.tags:
                tags.setdefault(t, []).append(r)
        by_tag[kind] = {t: summarize_rows(trs) for t, trs in sorted(tags.items())}
        runs_by_case: dict[str, list[dict[str, Any]]] = {}
        for r in rs:
            if r.signature:
                runs_by_case.setdefault(r.case_id, []).append(r.signature)
        var = scoring.run_variation(runs_by_case)
        if var.get("cases_with_repeats"):
            stability[kind] = var
    cases_by_id: dict[tuple[str, str], list[ResultRow]] = {}
    for r in rows:
        cases_by_id.setdefault((r.kind, r.case_id), []).append(r)
    return {
        "schema": SCHEMA, "generated_at": generated_at, "meta": meta, "summary": summary, "cost": _cost(rows), "by_tag": by_tag,
        "failure_classes": dict(sorted(Counter(f for r in rows for f in r.failures).items())),
        "stability": stability,
        "cases": [_case_entry(cid, rs) for (_k, cid), rs in sorted(cases_by_id.items())],
    }


# ------------------------------------------------------------------ rendering
def pct(x: Optional[float]) -> str:
    return "-" if x is None else f"{x * 100:.1f}%"


def fmt_metric(key: str, x: Optional[float]) -> str:
    if x is None:
        return "-"
    return f"{x:.2f}%" if key in PERCENT_POINT_KEYS else pct(x)


def _table(header: list[str], rows: Iterable[list[Any]]) -> str:
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join("---" for _ in header) + "|"]
    lines += ["| " + " | ".join(str(c) for c in r) + " |" for r in rows]
    return "\n".join(lines)


def _metric_rows(kind: str, block: dict[str, Any]) -> list[list[Any]]:
    rows: list[list[Any]] = [["critical pass rate", pct(block.get("critical_pass_rate")), block.get("critical_n", 0)]]
    m = block.get("metrics", {})
    for key in HEADLINE.get(kind, []):
        if key in m:
            rows.append([LABELS.get(key, key), fmt_metric(key, m[key]["mean"]), m[key]["n"]])
    rows.append(["runner failures", pct(block.get("failed_rate")), block.get("runs", 0)])
    return rows


def render_diff(details: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for key, val in details.items():
        if key == "decision":
            out.append(f"decision: expected `{val['expected']}`, got `{val['actual']}`")
        elif key == "project_type":
            out.append(f"project type: expected `{val['expected']}`, got `{val['actual']}`")
        elif key.endswith("missing_lines") or key.endswith("missing_items") or key.endswith("missing_excluded") or "missing_items_vs_raw" == key:
            out.append(f"{key.replace('_', ' ')}: " + ", ".join(f"`{v}`" for v in val))
        elif key.endswith("extra_lines") or key.endswith("extra_items") or "extra_items_vs_raw" == key:
            out.append(f"{key.replace('_', ' ')}: " + ", ".join(f"`{v}`" for v in val))
        elif key.endswith("qty_mismatch"):
            out.append("quantity: " + "; ".join(f"`{x['code']}` expected {x['expected']:g}, got {x['actual']:g}" for x in val))
        elif key.endswith("price_mismatch"):
            out.append("price: " + "; ".join(f"`{x['code']}` expected {x['expected']}, got {x['actual']}" for x in val))
        elif key.endswith("freight"):
            out.append(f"freight: expected {val['expected']}, got {val['actual']}")
        elif key.endswith("arithmetic"):
            out.append("arithmetic: " + "; ".join(f"{k} stated {v['stated']}, computed {v['computed']}" for k, v in val.items()))
        elif key.endswith("total"):
            out.append(f"total: expected {val['expected']}, got {val['actual']}")
        else:
            out.append(f"{key}: {json.dumps(val, ensure_ascii=False, sort_keys=True)}")
    return out


def render_markdown(report: dict[str, Any]) -> str:
    meta = report.get("meta", {})
    L: list[str] = [f"# Evaluation report: {meta.get('title') or meta.get('agent') or 'agent'}", ""]
    ctx = [["mode", meta.get("mode", "candidate")], ["agent / version", f"{meta.get('agent', '-')} / {meta.get('version', '-')}"],
           ["case set", meta.get("case_set", "-")], ["split", meta.get("split", "-")], ["repeats", meta.get("repeats", "-")],
           ["generated", report.get("generated_at") or "-"]]
    for k, v in (meta.get("settings") or {}).items():
        ctx.append([k, v])
    if meta.get("notes"):
        ctx.append(["notes", "; ".join(map(str, meta["notes"]))])
    L += [_table(["", ""], ctx), ""]

    L.append("## Summary")
    for kind, block in report.get("summary", {}).items():
        L += ["", f"### {kind} ({block['runs']} runs over {block['cases']} cases)", "", _table(["metric", "value", "n"], _metric_rows(kind, block))]
        if block.get("vs_raw"):
            L += ["", "Against the recorded raw output of the old agent (informational):", "",
                  _table(["metric", "value", "n"], [[LABELS.get(k, k), fmt_metric(k, v["mean"]), v["n"]] for k, v in block["vs_raw"].items()])]
    cost = report.get("cost", {})
    L += ["", "## Cost and latency", "", _table(["", ""], [
        ["runs", cost.get("runs")], ["tokens in / out / total", f"{cost.get('tokens_in', 0):,} / {cost.get('tokens_out', 0):,} / {cost.get('tokens_total', 0):,}"],
        ["mean tokens per run", cost.get("mean_tokens_per_run") if cost.get("mean_tokens_per_run") is not None else "-"],
        ["latency ms (mean / p50 / p95)", " / ".join(str((cost.get("latency_ms") or {}).get(k) if (cost.get("latency_ms") or {}).get(k) is not None else "-") for k in ("mean", "p50", "p95"))]])]

    if report.get("extra"):
        L += ["", "## Details"]
        for key, val in report["extra"].items():
            if isinstance(val, dict):
                L += ["", f"{key.replace('_', ' ')}:"] + [f"- {k}: {v}" for k, v in val.items()]
            else:
                L += ["", f"{key.replace('_', ' ')}: {val}"]

    L += ["", "## By tag"]
    for kind, tags in report.get("by_tag", {}).items():
        if not tags:
            continue
        cols = HEADLINE[kind][:3] if kind in HEADLINE else []
        L += ["", f"### {kind}", "", _table(["tag", "runs", "critical", *[LABELS.get(c, c) for c in cols]], [
            [t, b["runs"], pct(b["critical_pass_rate"]), *[fmt_metric(c, (b["metrics"].get(c) or {}).get("mean")) for c in cols]] for t, b in tags.items()])]

    if report.get("stability"):
        L += ["", "## Run-to-run variation (noise floor)"]
        for kind, v in report["stability"].items():
            rows = [["cases with repeats", v["cases_with_repeats"]], ["runs in those cases", v["runs_in_those_cases"]]]
            for key, label in (("decision_unstable_case_rate", "cases with more than one decision"), ("decision_pairwise_agreement", "decision pairwise agreement"),
                               ("decision_modal_share", "decision modal share"), ("items_pairwise_f1", "matched items pairwise F1"),
                               ("line_set_unstable_case_rate", "cases with more than one line set")):
                if key in v:
                    rows.append([label, pct(v[key])])
            L += ["", f"### {kind}", "", _table(["", ""], rows)]

    L += ["", "## Failure classes", ""]
    fc = report.get("failure_classes") or {}
    L.append(_table(["class", "runs"], sorted(fc.items(), key=lambda kv: (-kv[1], kv[0]))) if fc else "None.")

    failing = [c for c in report.get("cases", []) if c["failure_classes"] or c["failing_runs"]]
    L += ["", f"## Failing cases ({len(failing)})"]
    for c in failing[:MAX_DIFF_CASES]:
        L += ["", f"### {c['case_id']} ({c['kind']}; tags: {', '.join(c['tags']) or '-'})",
              f"- runs: {c['runs']}, failed critical: {c['failing_runs']}, critical pass rate {pct(c['critical_pass_rate'])}, statuses {c['statuses']}"]
        if c.get("decisions"):
            L.append(f"- decisions over runs: {c['decisions']}")
        L.append("- failure classes: " + (", ".join(f"{k} x{v}" for k, v in c["failure_classes"].items()) or "-"))
        if c.get("unreadable_inputs"):
            L.append("- unreadable inputs: " + ", ".join(f"{u['name']} ({u['reason']})" for u in c["unreadable_inputs"]))
        ex = c.get("example_diff")
        if ex:
            if ex.get("error"):
                L.append(f"- run {ex['repeat']} error: {str(ex['error'])[:300]}")
            L += [f"- run {ex['repeat']}: {line}" for line in render_diff(ex.get("details") or {})]
    if len(failing) > MAX_DIFF_CASES:
        L += ["", f"... and {len(failing) - MAX_DIFF_CASES} more failing cases (see report.json)."]

    L += ["", "## All cases", "", _table(["case", "kind", "runs", "critical", "statuses", "failure classes"], [
        [c["case_id"], c["kind"], c["runs"], pct(c["critical_pass_rate"]), c["statuses"], ", ".join(c["failure_classes"]) or "-"] for c in report.get("cases", [])])]
    return "\n".join(L) + "\n"


# ------------------------------------------------------------------ comparison
def _delta(a: Optional[float], b: Optional[float]) -> Optional[float]:
    return None if a is None or b is None else round(b - a, 4)


def compare_reports(base: dict[str, Any], cand: dict[str, Any], *, base_label: str = "baseline", cand_label: str = "candidate") -> dict[str, Any]:
    """Candidate vs baseline: per kind the critical pass rate and every shared metric with deltas (candidate minus baseline),
    per-tag critical rates, cases that improved / regressed, failure-class counts and cost ratios."""
    out: dict[str, Any] = {"labels": {"baseline": base_label, "candidate": cand_label},
                           "meta": {"baseline": base.get("meta", {}), "candidate": cand.get("meta", {})}, "kinds": {}}
    for kind in sorted(set(base.get("summary", {})) | set(cand.get("summary", {}))):
        b, c = base.get("summary", {}).get(kind), cand.get("summary", {}).get(kind)
        if not b or not c:
            out["kinds"][kind] = {"missing_in": base_label if not b else cand_label}
            continue
        metrics: dict[str, Any] = {}
        for key in sorted(set(b["metrics"]) & set(c["metrics"])):
            bm, cm = b["metrics"][key]["mean"], c["metrics"][key]["mean"]
            metrics[key] = {"baseline": bm, "candidate": cm, "delta": _delta(bm, cm)}
        tags: dict[str, Any] = {}
        for t in sorted(set(base.get("by_tag", {}).get(kind, {})) & set(cand.get("by_tag", {}).get(kind, {}))):
            bt, ct = base["by_tag"][kind][t], cand["by_tag"][kind][t]
            tags[t] = {"baseline": bt["critical_pass_rate"], "candidate": ct["critical_pass_rate"], "delta": _delta(bt["critical_pass_rate"], ct["critical_pass_rate"]),
                       "baseline_runs": bt["runs"], "candidate_runs": ct["runs"]}
        bc = {x["case_id"]: x for x in base.get("cases", []) if x["kind"] == kind}
        cc = {x["case_id"]: x for x in cand.get("cases", []) if x["kind"] == kind}
        improved: list[dict[str, Any]] = []
        regressed: list[dict[str, Any]] = []
        same = 0
        for cid in sorted(set(bc) & set(cc)):
            d = _delta(bc[cid]["critical_pass_rate"], cc[cid]["critical_pass_rate"])
            entry = {"case_id": cid, "baseline": bc[cid]["critical_pass_rate"], "candidate": cc[cid]["critical_pass_rate"]}
            if not d:
                same += 1
            elif d > 0:
                improved.append(entry)
            else:
                regressed.append(entry)
        out["kinds"][kind] = {
            "critical_pass_rate": {"baseline": b["critical_pass_rate"], "candidate": c["critical_pass_rate"], "delta": _delta(b["critical_pass_rate"], c["critical_pass_rate"])},
            "failed_rate": {"baseline": b["failed_rate"], "candidate": c["failed_rate"], "delta": _delta(b["failed_rate"], c["failed_rate"])},
            "runs": {"baseline": b["runs"], "candidate": c["runs"]}, "metrics": metrics, "by_tag": tags,
            "cases": {"improved": improved, "regressed": regressed, "unchanged": same, "only_in_baseline": sorted(set(bc) - set(cc)), "only_in_candidate": sorted(set(cc) - set(bc))},
        }
    classes = sorted(set(base.get("failure_classes", {})) | set(cand.get("failure_classes", {})))
    out["failure_classes"] = {k: {"baseline": base.get("failure_classes", {}).get(k, 0), "candidate": cand.get("failure_classes", {}).get(k, 0)} for k in classes}
    bt, ct = base.get("cost", {}).get("mean_tokens_per_run"), cand.get("cost", {}).get("mean_tokens_per_run")
    bl, cl = (base.get("cost", {}).get("latency_ms") or {}).get("mean"), (cand.get("cost", {}).get("latency_ms") or {}).get("mean")
    out["cost"] = {"mean_tokens_per_run": {"baseline": bt, "candidate": ct, "ratio": round(ct / bt, 2) if bt and ct else None},
                   "mean_latency_ms": {"baseline": bl, "candidate": cl, "ratio": round(cl / bl, 2) if bl and cl else None}}
    out["stability"] = {"baseline": base.get("stability", {}), "candidate": cand.get("stability", {})}
    return out


def _signed(key: str, d: Optional[float]) -> str:
    if d is None:
        return "-"
    txt = f"{d:+.2f} pts" if key in PERCENT_POINT_KEYS else f"{d * 100:+.1f} pts"
    return txt


def _mark(key: str, d: Optional[float]) -> str:
    if not d:
        return ""
    better = d < 0 if key in LOWER_IS_BETTER else d > 0
    return " better" if better else " worse"


def render_compare_markdown(cmp: dict[str, Any]) -> str:
    bl, cl = cmp["labels"]["baseline"], cmp["labels"]["candidate"]
    L = [f"# Comparison: {cl} vs {bl}", ""]
    for kind, k in cmp["kinds"].items():
        L += [f"## {kind}", ""]
        if "missing_in" in k:
            L += [f"Not present in {k['missing_in']}.", ""]
            continue
        rows = [["critical pass rate", pct(k["critical_pass_rate"]["baseline"]), pct(k["critical_pass_rate"]["candidate"]),
                 _signed("critical_pass_rate", k["critical_pass_rate"]["delta"]) + _mark("critical_pass_rate", k["critical_pass_rate"]["delta"])]]
        for key in HEADLINE.get(kind, []):
            m = k["metrics"].get(key)
            if m:
                rows.append([LABELS.get(key, key), fmt_metric(key, m["baseline"]), fmt_metric(key, m["candidate"]), _signed(key, m["delta"]) + _mark(key, m["delta"])])
        rows.append(["runner failures", pct(k["failed_rate"]["baseline"]), pct(k["failed_rate"]["candidate"]), _signed("failed_rate", k["failed_rate"]["delta"]) + _mark("failed_rate", k["failed_rate"]["delta"])])
        L += [f"Runs: {bl} {k['runs']['baseline']}, {cl} {k['runs']['candidate']}.", "", _table(["metric", bl, cl, "delta"], rows), ""]
        if k["by_tag"]:
            L += ["### By tag (critical pass rate)", "", _table(["tag", bl, cl, "delta"], [
                [t, f"{pct(v['baseline'])} ({v['baseline_runs']})", f"{pct(v['candidate'])} ({v['candidate_runs']})", _signed("critical", v["delta"])] for t, v in k["by_tag"].items()]), ""]
        c = k["cases"]
        L += [f"Cases: {len(c['improved'])} improved, {len(c['regressed'])} regressed, {c['unchanged']} unchanged.", ""]
        for title, items in (("Regressed", c["regressed"]), ("Improved", c["improved"])):
            if items:
                L += [f"{title}: " + ", ".join(f"{i['case_id']} ({pct(i['baseline'])} -> {pct(i['candidate'])})" for i in items), ""]
    if cmp["failure_classes"]:
        L += ["## Failure classes", "", _table(["class", bl, cl], [[k, v["baseline"], v["candidate"]] for k, v in cmp["failure_classes"].items()]), ""]
    cost = cmp["cost"]
    L += ["## Cost", "", _table(["", bl, cl, "ratio"], [
        ["mean tokens per run", cost["mean_tokens_per_run"]["baseline"] or "-", cost["mean_tokens_per_run"]["candidate"] or "-", cost["mean_tokens_per_run"]["ratio"] or "-"],
        ["mean latency ms", cost["mean_latency_ms"]["baseline"] or "-", cost["mean_latency_ms"]["candidate"] or "-", cost["mean_latency_ms"]["ratio"] or "-"]]), ""]
    return "\n".join(L)


def write_report(report: dict[str, Any], out_dir: str, *, stem: str = "report") -> tuple[str, str]:
    import os

    os.makedirs(out_dir, exist_ok=True)
    jp, mp = os.path.join(out_dir, f"{stem}.json"), os.path.join(out_dir, f"{stem}.md")
    with open(jp, "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=1, ensure_ascii=False, sort_keys=True, default=str)
    with open(mp, "w", encoding="utf-8") as fh:
        fh.write(render_markdown(report))
    return jp, mp
