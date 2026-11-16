"""Frozen dev/holdout split of a benchmark: a small, hashed file that holds case ids only (no customer data, no expected values).

The split file lives in the repository (``evaluation/benchmarks/<set>/split.json``) and a copy sits in the local cases directory as
``split.json``. :func:`~app.agent_builder.evaluation.cases.load_cases` applies it, so a case record that was never split (and
therefore says ``dev``) cannot end up in the wrong set, and a changed assignment is detected by the hash.

``freeze`` builds the file from the harvest ``manifest.json`` only (the strata come from the manifest, never from the expected
values), so the holdout case files are not opened. Only the dev cases are loaded, to record a hash of each dev label.

    python -m app.agent_builder.evaluation.split freeze --cases DIR --out split.json [--fraction 0.333333 --seed 42]
    python -m app.agent_builder.evaluation.split verify split.json [--cases DIR]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from typing import Any, Optional

from .harvest import assign_splits

SPLIT_FILE = "split.json"
FORMAT = 1


class SplitError(ValueError):
    pass


def _canonical(doc: dict[str, Any]) -> bytes:
    body = {"format": doc.get("format"), "set": doc.get("set"), "method": doc.get("method"), "seed": doc.get("seed"),
            "fraction": doc.get("fraction"), "cases": {k: {"split": v["split"], "stratum": v["stratum"]} for k, v in sorted(doc.get("cases", {}).items())}}
    return json.dumps(body, sort_keys=True, separators=(",", ":")).encode()


def split_hash(doc: dict[str, Any]) -> str:
    """sha256 over the assignment (case id, split, stratum) and the settings; not over notes or label hashes."""
    return hashlib.sha256(_canonical(doc)).hexdigest()


def load_split(path: str) -> dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as fh:
            doc = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        raise SplitError(f"{path}: {exc}") from None
    if doc.get("format") != FORMAT:
        raise SplitError(f"{path}: unsupported split format {doc.get('format')!r}")
    if not isinstance(doc.get("cases"), dict) or any(v.get("split") not in ("dev", "holdout") for v in doc["cases"].values()):
        raise SplitError(f"{path}: every case needs split dev or holdout")
    if doc.get("sha256") != split_hash(doc):
        raise SplitError(f"{path}: hash mismatch: the assignment was changed after it was frozen (expected {split_hash(doc)})")
    return doc


def assignment(doc: dict[str, Any]) -> dict[str, str]:
    return {cid: v["split"] for cid, v in doc["cases"].items()}


def excluded(doc: dict[str, Any]) -> dict[str, str]:
    """Case id -> reason for cases kept in the manifest but out of scoring, baseline and gate counts (outside the hash)."""
    return dict(doc.get("excluded") or {})


def scored_ids(doc: dict[str, Any], split: str) -> list[str]:
    ex = excluded(doc)
    return [c for c, v in sorted(doc["cases"].items()) if v["split"] == split and c not in ex]


def quote_strata(manifest: dict[str, Any]) -> dict[str, str]:
    """Stratum of each quote case from the MANIFEST counts only: what kind of issued estimate exists (text layer, image only, none)
    and whether there are several. Chosen so that every kind of case is in both splits."""
    out: dict[str, str] = {}
    for q in manifest.get("quote", []):
        if not q.get("estimate_pdfs"):
            s = "no-estimate"
        elif q.get("needs_ocr") and not q.get("parsed_estimates"):
            s = "image-only"
        elif q.get("needs_ocr"):
            s = "mixed"
        else:
            s = "text-estimate"
        if (q.get("estimate_pdfs") or 0) > 1:
            s += "|multi"
        out[q["case_id"]] = "quote|" + s
    return out


def freeze(cases_dir: str, *, fraction: float = 1 / 3, seed: int = 42, set_name: str = "ftl-quote") -> dict[str, Any]:
    with open(os.path.join(cases_dir, "manifest.json"), encoding="utf-8") as fh:
        strata = quote_strata(json.load(fh))
    split = assign_splits(strata, fraction, seed)
    doc: dict[str, Any] = {"format": FORMAT, "set": set_name, "method": "stratified by manifest counts, seeded sha256 order, assign_splits()",
                           "seed": seed, "fraction": round(fraction, 6),
                           "cases": {cid: {"split": split[cid], "stratum": strata[cid]} for cid in sorted(strata)}}
    doc["sha256"] = split_hash(doc)
    return doc


def add_dev_label_hashes(doc: dict[str, Any], cases_dir: str) -> dict[str, Any]:
    """Record a hash of each DEV case's inputs and accepted values. Holdout case files are never loaded here."""
    from .cases import case_from_record  # local import: cases imports this module

    hashes: dict[str, str] = {}
    for cid, v in sorted(doc["cases"].items()):
        if v["split"] != "dev":
            continue
        with open(os.path.join(cases_dir, "quote", cid + ".json"), encoding="utf-8") as fh:
            hashes[cid] = case_from_record(json.load(fh), "quote").content_hash()
    doc["dev_label_hashes"] = hashes
    return doc


def apply_split(cases: list[Any], doc: dict[str, Any]) -> None:
    """Set ``case.split`` from the frozen split (cases not in the file keep their own split)."""
    mapping = assignment(doc)
    for c in cases:
        if c.case_id in mapping:
            c.split = mapping[c.case_id]


def verify(doc: dict[str, Any], cases_dir: Optional[str] = None) -> list[str]:
    """Problems found, empty when fine. With ``cases_dir``: every case id of the file exists, and each dev label still matches its
    recorded hash (the holdout files are not loaded)."""
    problems: list[str] = []
    if cases_dir:
        from .cases import case_from_record

        for cid, v in sorted(doc["cases"].items()):
            path = os.path.join(cases_dir, "quote", cid + ".json")
            if not os.path.isfile(path):
                problems.append(f"{cid}: case file missing")
                continue
            if v["split"] != "dev":
                continue
            with open(path, encoding="utf-8") as fh:
                h = case_from_record(json.load(fh), "quote").content_hash()
            want = (doc.get("dev_label_hashes") or {}).get(cid)
            if want and want != h:
                problems.append(f"{cid}: dev label changed since the freeze (hash {h}, recorded {want}); re-record with `refresh-labels` after review")
    return problems


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="split")
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("freeze")
    f.add_argument("--cases", required=True)
    f.add_argument("--out", required=True)
    f.add_argument("--fraction", type=float, default=1 / 3)
    f.add_argument("--seed", type=int, default=42)
    v = sub.add_parser("verify")
    v.add_argument("file")
    v.add_argument("--cases")
    r = sub.add_parser("refresh-labels", help="re-record the dev label hashes after a reviewed label change (the split hash stays the same)")
    r.add_argument("file")
    r.add_argument("--cases", required=True)
    a = ap.parse_args(argv)
    if a.cmd == "freeze":
        if os.path.exists(a.out):
            print(f"{a.out} exists: a frozen split is never overwritten", file=sys.stderr)
            return 2
        doc = add_dev_label_hashes(freeze(a.cases, fraction=a.fraction, seed=a.seed), a.cases)
        with open(a.out, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1)
            fh.write("\n")
        n = {s: sum(1 for x in doc["cases"].values() if x["split"] == s) for s in ("dev", "holdout")}
        print(f"frozen {n} sha256 {doc['sha256']}")
        return 0
    doc = load_split(a.file)
    if a.cmd == "refresh-labels":
        add_dev_label_hashes(doc, a.cases)
        with open(a.file, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1)
            fh.write("\n")
        print("dev label hashes refreshed; split hash unchanged", doc["sha256"])
        return 0
    problems = verify(doc, a.cases)
    for p in problems:
        print(p)
    print("ok" if not problems else f"{len(problems)} problem(s)", doc["sha256"])
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
