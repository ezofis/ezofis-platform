#!/usr/bin/env python3
"""Where do an Agent Builder run's input tokens go? READ-ONLY and offline: reads saved run files and prints one table. No network, no login,
nothing written, nothing imported from the app.

Accepts any mix of files and folders (searched for *.json), in two shapes:

* a RUN RECORD, the JSON of ``GET /tenants/{tenant}/agent-runs/{run_id}`` (has ``trace``). It carries one entry per model round, so the table can
  split the input into the fixed prompt (system prompt + tool specs, resent every round) and the history (user message, assistant turns, tool
  results), and shows the provider's cached tokens when the run was made after the cached-token recording existed.
* a DEV-RUN FILE saved by ``scripts/agent-builder-dev-run.py`` (``runs/<case>/run-N.json``): only per-step totals (cached tokens from the
  step usage when recorded). The fixed/history split is shown as "n/a" for these.

Per step: total input tokens, cached share, fixed-prompt share, history share, rounds, tool calls.
MEASURED = a number the provider reported (input tokens, cached tokens). ESTIMATED = derived from character counts / the round's real input
tokens (fixed and history share). The shares are marked ``~``.

    python3 -I scripts/agent-builder-token-report.py ~/agent-builder-dev-run/runs ~/algonquin-quote/runs
    python3 -I scripts/agent-builder-token-report.py run-record.json --json     # machine-readable
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Iterable, Optional


def _int(v: Any) -> int:
    try:
        return int(v or 0)
    except (TypeError, ValueError):
        return 0


def analyse_record(rec: dict[str, Any]) -> dict[str, Any]:
    """One run record (the API's run-record JSON) -> numbers for that run."""
    trace = rec.get("trace") or {}
    calls = [c for c in trace.get("model_calls") or [] if c.get("status") != "failed"]
    tin = sum(_int(c.get("tokens_in")) for c in calls)
    cached = sum(_int(c.get("cached_tokens")) for c in calls)
    fixed_t = hist_t = 0.0
    have_break = 0
    hashes: set[tuple[str, str]] = set()
    fixed_hashes: list[str] = []
    for c in calls:
        b = (c.get("stats") or {}).get("breakdown")
        if not b:
            continue
        have_break += 1
        f, h = _int(b.get("fixed_chars")), _int(b.get("history_chars"))
        if f + h > 0:
            fixed_t += _int(c.get("tokens_in")) * f / (f + h)
            hist_t += _int(c.get("tokens_in")) * h / (f + h)
        hashes.add((b.get("system_sha") or "", b.get("tools_sha") or ""))
        fixed_hashes.append(b.get("system_sha") or "")
    run = rec.get("run") or {}
    usage = run.get("usage") or {}
    return {
        "agent": run.get("agent"), "version": run.get("agent_version"), "status": run.get("status"), "outcome": run.get("outcome"),
        "tokens_in": tin or _int((rec.get("record") or {}).get("tokens_in")), "tokens_out": _int((rec.get("record") or {}).get("tokens_out")),
        "cached_tokens_in": cached or _int(usage.get("cached_tokens_in")), "cached_recorded": any("cached_tokens" in c for c in calls),
        "rounds": len(calls), "tool_calls": len(trace.get("tool_calls") or []),
        "fixed_share": (fixed_t / tin) if have_break and tin else None, "history_share": (hist_t / tin) if have_break and tin else None,
        "distinct_prefixes": len(hashes) if have_break else None,
        "system_stable": (len(set(fixed_hashes)) == 1) if fixed_hashes else None,
    }


def analyse_devrun(d: dict[str, Any]) -> list[dict[str, Any]]:
    """A dev-run file -> one row per step (Document Preparation, Qualify, Quote...)."""
    rows = []
    for name, s in (d.get("steps") or {}).items():
        tin = _int(s.get("tokens_in")) or None
        total = _int(s.get("tokens"))
        rows.append({"agent": name, "version": d.get("agent_version"), "status": s.get("status"), "outcome": s.get("outcome"),
                     "tokens_in": tin if tin is not None else total, "tokens_in_is_total": tin is None,
                     "tokens_out": None, "cached_tokens_in": _int(s.get("cached_tokens_in")), "cached_recorded": "cached_tokens_in" in s,
                     "rounds": None, "tool_calls": s.get("tool_calls"), "fixed_share": None, "history_share": None,
                     "distinct_prefixes": None, "system_stable": None})
    return rows


def load(paths: Iterable[str]) -> list[tuple[str, dict[str, Any]]]:
    files: list[Path] = []
    for p in map(Path, paths):
        files.extend(sorted(p.rglob("*.json")) if p.is_dir() else [p])
    out = []
    for f in files:
        try:
            out.append((str(f), json.loads(f.read_text(encoding="utf-8"))))
        except (OSError, ValueError):
            continue
    return out


def rows_for(items: list[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for name, d in items:
        if not isinstance(d, dict):
            continue
        if "trace" in d:
            rows.append({"file": name, **analyse_record(d)})
        elif isinstance(d.get("steps"), dict) and "tokens_in" in d:
            rows.extend({"file": name, **r} for r in analyse_devrun(d))
    return rows


def _pct(x: Optional[float]) -> str:
    return "n/a" if x is None else f"~{x * 100:.0f}%"


def render(rows: list[dict[str, Any]]) -> str:
    if not rows:
        return "no run records or dev-run files found"
    head = ["file", "step", "input tok", "cached", "fixed", "history", "rounds", "tools", "prefix"]
    lines = [head]
    tot_in = tot_cached = 0
    for r in rows:
        tin = r["tokens_in"] or 0
        cached = r["cached_tokens_in"] if r.get("cached_recorded") else None
        tot_in += tin
        tot_cached += r["cached_tokens_in"] if r.get("cached_recorded") else 0
        prefix = "n/a" if r["system_stable"] is None else ("stable" if r["system_stable"] else "SYSTEM PROMPT CHANGED")
        if r.get("distinct_prefixes") and r["distinct_prefixes"] > 1 and r["system_stable"]:
            prefix += f" (tool set differs in {r['distinct_prefixes']} variants, expected on forced final rounds)"
        lines.append([Path(r.get("file", "")).parent.name + "/" + Path(r.get("file", "")).name, str(r.get("agent") or ""),
                      f"{tin:,}" + ("*" if r.get("tokens_in_is_total") else ""),
                      "not recorded" if cached is None else f"{cached:,} ({cached / tin * 100:.0f}%)" if tin else "0",
                      _pct(r["fixed_share"]), _pct(r["history_share"]), "n/a" if r["rounds"] is None else str(r["rounds"]),
                      "n/a" if r["tool_calls"] is None else str(r["tool_calls"]), prefix])
    w = [max(len(row[i]) for row in lines) for i in range(len(head))]
    out = ["  ".join(c.ljust(w[i]) for i, c in enumerate(row)) for row in lines]
    out.insert(1, "  ".join("-" * x for x in w))
    out.append("")
    out.append(f"total input tokens {tot_in:,} (measured); cached tokens {tot_cached:,} where recorded.")
    out.append("fixed / history = ESTIMATED from character counts weighted by each round's measured input tokens; '*' = tokens in+out (no split saved).")
    return "\n".join(out)


def main(argv: list[str]) -> int:
    as_json = "--json" in argv
    paths = [a for a in argv if not a.startswith("--")]
    if not paths:
        print(__doc__)
        return 2
    rows = rows_for(load(paths))
    print(json.dumps(rows, indent=1) if as_json else render(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
