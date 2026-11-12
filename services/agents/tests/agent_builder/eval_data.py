"""Synthetic benchmark data for the evaluation tests. NO customer data: invented codes, names and numbers."""
from __future__ import annotations

import json
import os
from typing import Any, Optional

ESTIMATE_A = """\
                 Sales Estimate
Estimate No. EST-260001
  1 WG_TEST_GOVERNOR_LH
      2   $2,654.40   $5,308.80
  2 WG_TEST_GOVERNOR_RH
      2   $2,654.40   $5,308.80
Subtotal   $10,617.60
HST 13%    $1,380.29
Total      $11,997.89
"""

ESTIMATE_B = """\
Sales Estimate   EST-260002
  SGV2_TEST_OPERATOR_LH   2   $4,955.28   $9,910.56
  SGV2_TEST_CLUTCH_LH
      2   $1,161.94   $2,323.88
Subtotal   $12,234.44
Freight    $375.00
HST 13%    $1,639.21
Total      $14,248.65
"""

ESTIMATE_C = """\
Sales Estimate
Estimate No. EST-260003
  1 TEST_PART_A
      4   $1,000.00   10%   $3,600.00
  2 TEST_PART_B
      2   $500.00   $145.00   $710.00
  3 TEST_PART_C
      1   $50.00   0%   $50.00
Subtotal   $4,360.00
Total      $4,926.80
"""

ESTIMATE_BAD = """\
Estimate No. EST-260004
  1 TEST_PART_A
      1   $100.00   $100.00
Subtotal   $350.00
Total      $395.50
"""


def qualifier_case(case_id: str, label: Optional[str], *, text: str = "", tags: Optional[list[str]] = None, split: str = "dev",
                   raw: Optional[list[dict[str, Any]]] = None, accepted_extra: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    return {"case_id": case_id, "set": "toy-qualifier", "split": split, "inputs": {"text": text or f"{case_id} enquiry"},
            "expected_accepted": ({"decision": label, **(accepted_extra or {})} if label else None), "expected_raw": raw, "tags": tags or [label or "unlabelled"]}


def raw_run(decision: str, *, items: Optional[list[dict[str, Any]]] = None, started: str = "2026-01-01T00:00:00+00:00", project_type: str = "modernization") -> dict[str, Any]:
    return {"decision": decision, "project_type": project_type, "started_at": started,
            "result": {"qualify": decision, "project_type": project_type, "matched_items": items or [], "excluded_items": []}}


def quote_case(case_id: str, estimates: list[dict[str, Any]], *, tags: Optional[list[str]] = None, split: str = "dev", raw: Optional[list] = None) -> dict[str, Any]:
    return {"case_id": case_id, "set": "toy-quote", "split": split, "inputs": {"text": f"{case_id} request"},
            "expected_accepted": {"estimates": estimates} if estimates else None, "expected_raw": raw, "tags": tags or []}


def estimate(lines: list[tuple[str, float, float]], *, freight: Optional[float] = None) -> dict[str, Any]:
    sub = round(sum(q * p for _c, q, p in lines), 2)
    hst = round((sub + (freight or 0)) * 0.13, 2)
    return {"lines": [{"product_code": c, "qty": q, "unit_price": p} for c, q, p in lines], "subtotal": sub, "freight": freight, "hst": hst,
            "total": round(sub + (freight or 0) + hst, 2)}


def write_cases(directory: str, qualifier: list[dict[str, Any]] = (), quote: list[dict[str, Any]] = ()) -> str:
    for kind, cases in (("qualifier", qualifier), ("quote", quote)):
        os.makedirs(os.path.join(directory, kind), exist_ok=True)
        for c in cases:
            with open(os.path.join(directory, kind, c["case_id"] + ".json"), "w", encoding="utf-8") as fh:
                json.dump(c, fh)
    with open(os.path.join(directory, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump({"note": "ignored by the loader"}, fh)
    return directory
