"""Replay of RECORDED legacy FTL qualifier runs through the new definition (offline; no model, no network).

Why: without model credentials the evaluation runner can still exercise the whole path (prepared inputs -> runner -> schema -> CEL
validators -> routing -> scoring) if the "model" answers with what the legacy agent recorded for the same input. This measures the
plumbing and what the validators accept or reject; it does NOT measure how well a model follows the new instructions. A real model run
is the only measurement of that.

``legacy_to_output`` maps a recorded legacy result (``qualify``, ``matched_items``, ...) onto the new output schema. Nothing is invented
that the legacy run did not say, except the evidence of each matched item: legacy runs did not record it, so it is the explicit marker
text ``(recorded legacy run: no evidence recorded)`` (the grounding check only asks for non-empty evidence). ``catalog_ref`` values that are
not price-book codes (legacy runs often wrote prose) become null with a flag.

    python -m app.agent_builder.builtin.ftl_replay --cases DIR [--split dev] --out script.json [--price-book-codes codes.txt]

The script is ``{<file name of the case input>: [turn, turn, turn]}`` for ``evaluation run --fake-script``: the same answer three times, so a
rejected output ends in ``review`` after the allowed repair rounds (a replay cannot repair).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from typing import Any, Iterable, Optional

from app.agent_builder.evaluation.cases import load_cases

NO_EVIDENCE = "(recorded legacy run: no evidence recorded)"
INSIGHT = {"qualify": "Pursue — recorded legacy decision; confirm before quoting.", "disqualify": "Skip — recorded legacy decision; nothing FTL sells is grounded.",
           "needs_review": "Review — recorded legacy decision; a person should confirm."}
_CATEGORY_ORDER = (
    ("power_supply", ("power supply",)),
    ("roller_guide", ("roller guide",)),
    ("governor", ("governor",)),
    ("car_safety", ("car safet", "unidirectional", "safeties", "safety gear")),
    ("clutch", ("clutch", "interlock")),
    ("car_door_panel", ("panel adaptor", "panel adapter", "car door panel", "door panel", "universal door", "universal car door")),
    ("detector", ("detector", "protective device", "light curtain", "curtain")),
    ("door_operator", ("door operator", "operator", "sgv", "supra")),
)
_CODE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_().\-/]*$")


def _canon(v: Any) -> str:
    s = re.sub(r"[\s-]+", "_", str(v or "").strip().lower())
    return {"needs_review": "needs_review", "review": "needs_review", "human_review": "needs_review", "disqualified": "disqualify", "qualified": "qualify"}.get(s, s)


def category_of(entry: dict[str, Any]) -> str:
    text = f"{entry.get('item') or ''} {entry.get('category') or ''}".lower()
    for cat, words in _CATEGORY_ORDER:
        if any(w in text for w in words):
            return cat
    return "other"


def _item(entry: dict[str, Any], known_codes: Optional[set[str]], flags: list[str], *, force_ambiguous: bool = False) -> dict[str, Any]:
    ref = entry.get("catalog_ref")
    ref = str(ref).strip() if ref else None
    if ref and not (_CODE.match(ref) and (known_codes is None or ref in known_codes)):
        flags.append(f"legacy catalog_ref dropped: {ref[:60]}")
        ref = None
    cat = category_of(entry)
    match = "ambiguous" if (force_ambiguous or cat == "car_safety" or entry.get("match") != "exact") else "exact"
    return {"item": str(entry.get("item") or "")[:500] or "(unnamed)", "category": cat, "match": match, "catalog_ref": ref,
            "needs_engineering_review": match == "ambiguous", "note": str(entry.get("note") or "")[:500],
            "evidence": {"doc_id": "legacy-recorded", "page": None, "quote": NO_EVIDENCE}}


def legacy_to_output(result: dict[str, Any], known_codes: Optional[set[str]] = None) -> dict[str, Any]:
    r = result.get("qualifier_result") if isinstance(result.get("qualifier_result"), dict) else result
    decision = _canon(r.get("qualify") or r.get("decision"))
    flags = [str(f) for f in (r.get("flags") or []) if f]
    items = [_item(e, known_codes, flags) for e in (r.get("matched_items") or []) if isinstance(e, dict)]
    items += [_item(e, known_codes, flags, force_ambiguous=True) for e in (r.get("hold_items") or []) if isinstance(e, dict)]
    reasoning = str(r.get("reasoning") or "").strip() or "(no reasoning recorded)"
    first = re.split(r"(?<=[.!?])\s", reasoning, maxsplit=1)[0][:300]
    insight = str(r.get("ai_insight") or "").strip()
    if not insight or len(insight) > 120 or not insight.startswith({"qualify": "Pursue", "disqualify": "Skip"}.get(decision, "Review")):
        insight = INSIGHT.get(decision, INSIGHT["needs_review"])
    conf = r.get("confidence")
    conf = float(conf) / 100 if isinstance(conf, (int, float)) and conf > 1 else float(conf) if isinstance(conf, (int, float)) else 0.5
    return {
        "decision": decision, "project_type": r.get("project_type") if r.get("project_type") in ("modernization", "new_construction", "unknown") else "unknown",
        "matched_items": [{**i, "unit_group": "all units"} for i in items],
        # a recorded legacy run does not split the units: one group, so the unit-group checks do not judge what was never recorded
        "requested_make": "", "unit_groups": [{"name": "all units", "existing_equipment": "", "door_type": "", "entrances": "", "doc_id": "", "page": None,
                                               "requested": "yes", "reason": "Recorded legacy run: units not split."}],
        "excluded_items": [{"item": str(e.get("item") or "")[:500], "reason": str(e.get("reason") or "")[:500]} for e in (r.get("excluded_items") or []) if isinstance(e, dict)],
        "reasons": [{"text": first if len(first) >= 3 else "recorded legacy decision", "rule_id": "QUAL-001"}], "rule_ids": ["QUAL-001"], "flags": flags,
        "deadline": r.get("deadline") if isinstance(r.get("deadline"), str) else None, "project_name": str(r.get("project_name") or ""),
        "customer_name": str(r.get("customer_name") or ""), "reasoning": reasoning if len(reasoning) >= 10 else reasoning + " (recorded)",
        "confidence": max(0.0, min(1.0, conf)), "missing_content": False, "ai_insight": insight,
    }


def replay_script(cases: Iterable[Any], known_codes: Optional[set[str]] = None, repeats: int = 3) -> tuple[dict[str, list[dict[str, Any]]], list[str]]:
    """``(script, skipped)``: script keyed by the case's file name; ``skipped`` lists cases without a usable recorded run."""
    script: dict[str, list[dict[str, Any]]] = {}
    skipped: list[str] = []
    for c in cases:
        files = [f for f in (c.inputs.get("files") or []) if f]
        runs = [x for x in c.raw_runs if isinstance(x.get("result"), dict) and x["result"]]
        if len(files) != 1 or not runs:
            skipped.append(c.case_id)
            continue
        out = legacy_to_output(runs[-1]["result"], known_codes)  # the latest recorded run
        script[os.path.basename(str(files[0]))] = [{"tool_calls": [{"name": "submit_output", "arguments": {"output": out}}]} for _ in range(repeats)]
    return script, skipped


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cases", required=True)
    ap.add_argument("--split", default="dev", choices=["dev", "holdout"])
    ap.add_argument("--allow-holdout", action="store_true")
    ap.add_argument("--out", required=True)
    ap.add_argument("--price-book-codes", help="text file with one price-book code per line; other catalog_refs are dropped")
    a = ap.parse_args(argv)
    if a.split == "holdout" and not a.allow_holdout:
        print("error: the holdout is opened on purpose only (--allow-holdout)", file=sys.stderr)
        return 3
    cases = load_cases(a.cases, kinds=["qualifier"], split=a.split)
    codes = {ln.strip() for ln in open(a.price_book_codes, encoding="utf-8") if ln.strip()} if a.price_book_codes else None
    script, skipped = replay_script(cases, codes)
    with open(a.out, "w", encoding="utf-8") as fh:
        json.dump(script, fh, indent=1, ensure_ascii=False)
    print(f"{len(script)} case(s) scripted, {len(skipped)} without a recorded run: {', '.join(skipped) or '-'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
