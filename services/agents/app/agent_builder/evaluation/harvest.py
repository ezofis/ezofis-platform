"""Build benchmark case records from a folder of real enquiries and issued estimates (read-only on the source).

Ported from the prototype ``benchmark/harvest.py``. Local tool: the cases it writes (and the customer files they point
to) are NOT part of the repository. Needs ``pdftotext`` (poppler) for the estimate PDFs.

    python -m app.agent_builder.evaluation.harvest FTL_ROOT OUT_DIR [--holdout-fraction 0.3 --seed 7]

Layout read under ``FTL_ROOT`` (override with the flags):

* qualifier cases: ``<samples>/INCOMING ENQUIRY (RFP EMAIL)/{QUALIFY,DISQUALIFY,WITHOUT ATTACHMENT}`` (label = folder name)
  plus recorded runs of the old qualifier from ``FTL-Qualifier/data/runs.json``;
* quote cases: ``<samples>/SALES QUOTE ESTIMATE FOR AN RFP`` (``.eml`` enquiries + issued estimate PDFs grouped by the
  ``[PROJECT_EST-...]`` filename prefix, parsed into lines and totals) plus ``FTL-Quote-Estimator/data/quotes.json``.

Writes ``OUT/qualifier/*.json``, ``OUT/quote/*.json`` and ``OUT/manifest.json``. An estimate PDF without a text layer is
flagged ``needs_ocr`` (it goes through the platform OCR agent, never through this tool).
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from typing import Any, Optional

TEXT_EXT = (".eml", ".pdf", ".docx")
QUALIFIER_FOLDERS = {"QUALIFY": "qualify", "DISQUALIFY": "disqualify", "WITHOUT ATTACHMENT": None}


def sha(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def money(s: str) -> float:
    return float(s.replace(",", ""))


def assign_split(case_id: str, holdout_fraction: float, seed: int = 0) -> str:
    """Deterministic dev/holdout split from a hash of the case id (stable when cases are added later)."""
    h = int(hashlib.sha256(f"{seed}:{case_id}".encode()).hexdigest()[:8], 16) / 0xFFFFFFFF
    return "holdout" if h < holdout_fraction else "dev"


def _h(seed: int, case_id: str) -> str:
    return hashlib.sha256(f"{seed}:{case_id}".encode()).hexdigest()


def assign_splits(strata: dict[str, str], fraction: float, seed: int = 0, existing: Optional[dict[str, str]] = None, reassign: bool = False) -> dict[str, str]:
    """Deterministic dev/holdout assignment, STRATIFIED: ``strata`` maps case id -> stratum key (kind + label + tags). Inside each
    stratum the cases are ordered by a seeded hash and the first ``round(fraction * n)`` go to the holdout, so every stratum is
    represented in both splits in proportion. An ``existing`` assignment is kept unless ``reassign``; cases new to it are
    assigned one by one with :func:`assign_split` (stable as the set grows)."""
    existing = {} if reassign or not existing else dict(existing)
    out = {cid: existing[cid] for cid in strata if cid in existing}
    if reassign or not out:
        groups: dict[str, list[str]] = collections.defaultdict(list)
        for cid, key in strata.items():
            groups[key].append(cid)
        for key, ids in sorted(groups.items()):
            ids.sort(key=lambda c: _h(seed, c))
            k = int(round(fraction * len(ids)))
            for i, cid in enumerate(ids):
                out[cid] = "holdout" if i < k else "dev"
    else:
        for cid in strata:
            out.setdefault(cid, assign_split(cid, fraction, seed))
    return out


# ------------------------------------------------------------ estimate parsing
# Layouts seen in issued "Sales Estimate" PDFs: (A) numbered rows "1 CODE" with qty/price on the next line (newer);
# (B) unnumbered rows with the code at the start of the line (older, may include a discount); (C) a Discount column,
# either a percentage ("0%") or a per-unit dollar amount ("$145.00").
_CODE_A = re.compile(r"^\s*(\d{1,3})\s+([A-Za-z][A-Za-z0-9_().+/\-]*)\s*$")
_CODE_B = re.compile(r"^\s{1,6}([A-Z][A-Za-z0-9().+/\-]*_[A-Za-z0-9_().+/\-]*)(?:\s{2,}.*)?$")
_NUM = re.compile(r"(\d+(?:\.\d+)?)\s+\$([\d,]+\.\d\d)\s+\$([\d,]+\.\d\d)\s*$")
_NUM_C = re.compile(r"(\d+(?:\.\d+)?)\s+\$([\d,]+\.\d\d)\s+(?:(\d+(?:\.\d+)?)%|\$([\d,]+\.\d\d))\s+\$([\d,]+\.\d\d)\s*$")
_TOTALS = (("subtotal", r"Subtotal\s+\$([\d,]+\.\d\d)"), ("freight", r"Freight\s+\$([\d,]+\.\d\d)"),
           ("hst", r"(?:HST|Tax)[^\n$]*\$([\d,]+\.\d\d)"), ("total", r"\bTotal\s+\$([\d,]+\.\d\d)"))


def parse_estimate_text(txt: str) -> dict[str, Any]:
    """Parse the text of an issued estimate (``pdftotext -layout``) into lines and totals (best effort).

    A line gets ``discounted: True`` when ``qty * unit_price`` differs from its printed subtotal, and
    ``discount_pct`` / ``discount_per_unit`` when the Discount column states one."""
    out: dict[str, Any] = {"estimate_number": None, "lines": [], "subtotal": None, "freight": None, "hst": None, "total": None,
                           "text_chars": len(txt)}
    m = re.search(r"Estimate No\.?\s+(EST-\d+[A-Z\-0-9]*)", txt) or re.search(r"(EST-\d{6})", txt)
    if m:
        out["estimate_number"] = m.group(1)
    cur: Optional[dict[str, Any]] = None
    for line in txt.splitlines():
        cm = _CODE_A.match(line) or _CODE_B.match(line)
        if cm and "Estimate" not in line:
            cur = {"product_code": cm.group(2) if cm.lastindex == 2 else cm.group(1)}
            out["lines"].append(cur)
        nc = _NUM_C.search(line)
        nm = None if nc else _NUM.search(line)
        if nc and cur is not None and "qty" not in cur:
            cur.update(qty=float(nc.group(1)), unit_price=money(nc.group(2)), subtotal=money(nc.group(5)))
            if nc.group(3) is not None and float(nc.group(3)) > 0:
                cur["discount_pct"] = float(nc.group(3))
            if nc.group(4) is not None:
                cur["discount_per_unit"] = money(nc.group(4))
        elif nm and cur is not None and "qty" not in cur:
            cur.update(qty=float(nm.group(1)), unit_price=money(nm.group(2)), subtotal=money(nm.group(3)))
        if cur is not None and "qty" in cur and "discounted" not in cur:
            if cur["unit_price"] and abs(cur["qty"] * cur["unit_price"] - cur["subtotal"]) > 0.02:
                cur["discounted"] = True
    for key, rx in _TOTALS:
        mm = re.search(rx, txt)
        if mm:
            out[key] = money(mm.group(1))
    out["lines"] = [l for l in out["lines"] if "qty" in l]
    out["needs_ocr"] = len(txt.strip()) == 0
    return out


def reconciles(estimate: dict[str, Any]) -> bool:
    """Do the parsed line subtotals add up to the printed subtotal (within a cent)? The parser's own sanity check."""
    if estimate.get("subtotal") is None or not estimate.get("lines"):
        return False
    return abs(sum(l["subtotal"] for l in estimate["lines"]) - estimate["subtotal"]) <= 0.011


def pdf_text(path: str) -> str:
    exe = shutil.which("pdftotext")
    if not exe:
        raise RuntimeError("pdftotext (poppler) is not installed")
    return subprocess.run([exe, "-layout", path, "-"], capture_output=True, text=True, timeout=60).stdout


def parse_estimate_pdf(path: str) -> dict[str, Any]:
    try:
        return parse_estimate_text(pdf_text(path))
    except Exception as exc:  # noqa: BLE001 - one bad PDF must not stop the harvest
        return {"error": str(exc), "lines": [], "needs_ocr": False}


# --------------------------------------------------------------------- harvest
def _load_json(path: str) -> list[dict[str, Any]]:
    if not os.path.exists(path):
        return []
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _dump(path: str, obj: Any) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)


def harvest(root: str, out: str, *, samples: str = "FTL DISTRIBUTION SAMPLES", enquiry_dir: str = "INCOMING ENQUIRY (RFP EMAIL)",
            quote_dir: str = "SALES QUOTE ESTIMATE FOR AN RFP", holdout_fraction: float = 0.0, seed: int = 0, reassign: bool = False) -> dict[str, Any]:
    enq = os.path.join(root, samples, enquiry_dir)
    quo = os.path.join(root, samples, quote_dir)
    os.makedirs(os.path.join(out, "qualifier"), exist_ok=True)
    os.makedirs(os.path.join(out, "quote"), exist_ok=True)
    manifest: dict[str, Any] = {"qualifier": [], "quote": []}
    pending: list[tuple[str, str, dict[str, Any], str]] = []  # (kind, path, case, stratum)
    previous: dict[str, str] = {}
    mp = os.path.join(out, "manifest.json")
    if os.path.exists(mp):
        with open(mp, encoding="utf-8") as fh:
            previous = (json.load(fh).get("splits") or {})

    raw_q: dict[str, list] = collections.defaultdict(list)
    for r in _load_json(os.path.join(root, "FTL-Qualifier", "data", "runs.json")):
        raw_q[r.get("input_filename")].append({"decision": r.get("decision"), "project_type": r.get("project_type"),
                                               "confidence": r.get("confidence"), "started_at": r.get("started_at"), "result": r.get("result")})
    raw_quote: dict[str, list] = collections.defaultdict(list)
    for r in _load_json(os.path.join(root, "FTL-Quote-Estimator", "data", "quotes.json")):
        raw_quote[r.get("input_filename")].append({"estimate_number": r.get("estimate_number"), "started_at": r.get("started_at"), "result": r.get("result")})

    n = 0
    for dirpath, _dirs, files in sorted(os.walk(enq)):
        rel = os.path.relpath(dirpath, enq)
        top = rel.split(os.sep)[0]
        if top != "." and top not in QUALIFIER_FOLDERS:
            continue
        if os.sep in rel.strip("."):  # sub-folders hold photos/specs of one project
            continue
        label = QUALIFIER_FOLDERS.get(top)
        for fn in sorted(files):
            if not fn.lower().endswith(TEXT_EXT):
                continue
            p = os.path.join(dirpath, fn)
            n += 1
            cid = f"ftl-q-{n:03d}"
            case = {"case_id": cid, "set": "ftl-qualifier", "split": "dev", "inputs": {"files": [p]},
                    "input_hash": sha(p), "expected_accepted": {"decision": label} if label else None, "expected_raw": raw_q.get(fn) or None,
                    "tags": [top.lower().replace(" ", "-") if top != "." else "root", os.path.splitext(fn)[1].lstrip(".")],
                    "provenance": {"accepted_source": f"folder:{top}" if label else None,
                                   "raw_source": "FTL-Qualifier/data/runs.json" if raw_q.get(fn) else None}}
            pending.append(("qualifier", os.path.join(out, "qualifier", cid + ".json"), case, "qualifier|" + "|".join(sorted(case["tags"]))))
            manifest["qualifier"].append({"case_id": cid, "file": fn, "label": label, "raw_runs": len(raw_q.get(fn) or [])})

    groups: dict[str, dict[str, list]] = collections.defaultdict(lambda: {"eml": [], "pdf": []})
    for fn in sorted(os.listdir(quo)) if os.path.isdir(quo) else []:
        m = re.match(r"^\[([^\]]+)\]\s*(.*)$", fn)
        key = m.group(1) if m else os.path.splitext(fn)[0]
        ext = os.path.splitext(fn)[1].lower().lstrip(".")
        if ext in ("eml", "pdf"):
            groups[key][ext].append(os.path.join(quo, fn))
    for i, (key, g) in enumerate(sorted(groups.items()), 1):
        cid = f"ftl-quote-{i:03d}"
        est_all = [parse_estimate_pdf(p) | {"file": os.path.basename(p)} for p in g["pdf"]]
        est = [e for e in est_all if e.get("lines") or e.get("total")]
        raws: list = []
        for p in g["eml"]:
            raws += raw_quote.get(os.path.basename(p), [])
        case = {"case_id": cid, "set": "ftl-quote", "split": "dev", "project_key": key,
                "inputs": {"files": g["eml"]}, "input_hashes": [sha(p) for p in g["eml"]],
                "expected_accepted": {"estimates": est} if est else None, "expected_raw": raws or None,
                "tags": ["multi-estimate"] if len(est) > 1 else [],
                "provenance": {"accepted_source": "issued estimate PDFs (parsed with pdftotext; needs human spot-check)",
                               "raw_source": "FTL-Quote-Estimator/data/quotes.json" if raws else None}}
        pending.append(("quote", os.path.join(out, "quote", cid + ".json"), case, "quote|" + ("estimates" if est else "no-estimate") + "|" + "|".join(sorted(case["tags"]))))
        manifest["quote"].append({"case_id": cid, "project": key, "emls": len(g["eml"]), "estimate_pdfs": len(g["pdf"]), "parsed_estimates": len(est),
                                  "needs_ocr": sum(1 for e in est_all if e.get("needs_ocr")), "parsed_lines": sum(len(e["lines"]) for e in est),
                                  "reconciling_estimates": sum(1 for e in est if reconciles(e)),
                                  "estimates_with_total": sum(1 for e in est if e.get("total") is not None), "raw_runs": len(raws)})
    splits = assign_splits({c["case_id"]: st for _k, _p, c, st in pending}, holdout_fraction, seed, previous, reassign)
    for _k, path, case, _st in pending:
        case["split"] = splits[case["case_id"]]
        _dump(path, case)
    manifest["splits"] = dict(sorted(splits.items()))
    manifest["split_settings"] = {"holdout_fraction": holdout_fraction, "seed": seed, "stratified_by": "kind, label and tags", "reassigned": reassign}
    _dump(mp, manifest)
    return manifest


def summarise(manifest: dict[str, list]) -> list[str]:
    q, z = manifest["qualifier"], manifest["quote"]
    return [
        f"qualifier cases: {len(q)} (labelled {sum(1 for c in q if c['label'])}, with raw runs {sum(1 for c in q if c['raw_runs'])})",
        f"quote cases: {len(z)}; with parsed accepted estimates {sum(1 for c in z if c['parsed_estimates'])}; with raw runs {sum(1 for c in z if c['raw_runs'])}",
        f"parsed estimate PDFs: {sum(c['parsed_estimates'] for c in z)} of {sum(c['estimate_pdfs'] for c in z)}; "
        f"reconciling {sum(c['reconciling_estimates'] for c in z)}; with totals {sum(c['estimates_with_total'] for c in z)}",
        f"image-only estimate PDFs (need OCR): {sum(c['needs_ocr'] for c in z)}",
    ]


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.agent_builder.evaluation.harvest", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root", help="folder that contains 'FTL DISTRIBUTION SAMPLES', FTL-Qualifier/, FTL-Quote-Estimator/")
    ap.add_argument("out", help="output cases directory (keep it OUTSIDE the repository)")
    ap.add_argument("--holdout-fraction", type=float, default=0.0, help="share of cases assigned to the sealed holdout (default 0: all dev)")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--reassign", action="store_true", help="recompute the dev/holdout assignment (otherwise an existing one in manifest.json is kept)")
    a = ap.parse_args(argv)
    for line in summarise(harvest(a.root, a.out, holdout_fraction=a.holdout_fraction, seed=a.seed, reassign=a.reassign)):
        print(line)
    print("written to", a.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
