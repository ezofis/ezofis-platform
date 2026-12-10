"""Helpers for the FTL Qualify tests: the shipped definition, a synthetic rule book / price book (no FTL data), valid outputs."""
from __future__ import annotations

import copy
from pathlib import Path
from typing import Any, Optional

from app.agent_builder.contracts import ValidationContext
from app.agent_builder.definition import load_definition_file
from app.agent_builder.validators.adapter import CelValidator

DEF_PATH = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin" / "ftl-qualify.yaml"

# rule ids the definition cites (the real rule book has them all; see the PG test for the import)
RULE_IDS = {"QUAL-001": "Qualification", "DET-002": "Detector", "RT-014": "Review Triggers", "RT-018": "Review Triggers", "SAFE-001": "Safety Gear",
            "DOOR-005": "Car Door", "DOOR-006": "Car Door", "RT-004": "Review Triggers"}
PRICE_BOOK = [
    {"code": "SGV2_DOOR_OP_1S42_L", "description": "SGV2 door operator 1S 42 L", "price_cad": 1500.0},
    {"code": "WRG_ROLLER_GUIDE_RG100", "description": "Roller guide RG100", "price_cad": 300.0},
    {"code": "OL35-RC", "description": "Governor remote control", "price_cad": 2100.0},
    {"code": "FS_VISIONPLUS_3D", "description": "VisionPlus 3D detector", "price_cad": 800.0},
    {"code": "WS_CSGB_CAR_SAFETIES", "description": "Car safeties", "price_cad": 4000.0},
]


def definition():
    return load_definition_file(DEF_PATH)


def group(name: str = "all units", *, requested: str = "yes", equipment: str = "", reason: str = "The request points at it.") -> dict[str, Any]:
    return {"name": name, "existing_equipment": equipment, "door_type": "", "entrances": "", "doc_id": "email-att1", "page": 3, "requested": requested, "reason": reason}


def item(category: str = "roller_guide", *, match: str = "exact", ref: Optional[str] = None, review: Optional[bool] = None, quote: str = "Provide new roller guides for car 1") -> dict[str, Any]:
    return {"item": f"new {category.replace('_', ' ')}", "category": category, "match": match, "catalog_ref": ref, "unit_group": "all units",
            "needs_engineering_review": (match == "ambiguous") if review is None else review, "note": "", "evidence": {"doc_id": "email-att1", "page": 3, "quote": quote}}


def insight(decision: str) -> str:
    return {"qualify": "Pursue — modernization with roller guides. Confirm qty, then quote.", "disqualify": "Skip — new construction; nothing FTL sells is grounded.",
            "needs_review": "Review — project type unclear. Confirm before quoting."}[decision]


NEWCON_EVIDENCE = {"doc_id": "email-att1", "page": 1, "quote": "PART 1 GENERAL - supply and install new passenger elevators"}


def output(decision: str = "qualify", project_type: str = "modernization", items: Optional[list] = None, **over: Any) -> dict[str, Any]:
    o = {"decision": decision, "project_type": project_type, "matched_items": [item()] if items is None else items, "excluded_items": [],
         "requested_make": "", "unit_groups": [group()],
         "reasons": [{"text": "A grounded roller guide call-out settles it.", "rule_id": "QUAL-001"}], "rule_ids": ["QUAL-001"], "flags": [], "deadline": None,
         "project_name": "10 Example Street", "customer_name": "Example Elevator Co", "reasoning": "Roller guides are requested for car 1 in the schedule.",
         "confidence": 0.8, "missing_content": False, "ai_insight": insight(decision)}
    if project_type == "new_construction":  # FTL-NEWCON-EVIDENCE: new construction comes with its proof
        o["project_type_evidence"] = NEWCON_EVIDENCE
    o.update(over)
    return o


class Validate:
    """Runs the shipped validators through the real CEL engine; ``errors(out)`` -> sorted ids of failing error-level validators."""

    def __init__(self, definition_=None, price_book=None, rule_ids=None):
        self.d = definition_ or definition()
        self.v = CelValidator(self.d)
        book = {r["code"]: {"revision": 1, "row": r} for r in (PRICE_BOOK if price_book is None else price_book)}
        self.ctx = ValidationContext(agent=self.d.agent, lookup=self._lookup(book), rule_ids=frozenset(rule_ids or RULE_IDS), tables=frozenset({"ftl-price-book"}))

    @staticmethod
    def _lookup(book):
        async def lookup(table, key):
            return book.get(key)
        return lookup

    async def issues(self, out):
        return await self.v.validate(copy.deepcopy(out), self.ctx)

    async def errors(self, out):
        return sorted({i.id for i in await self.issues(out) if i.severity == "error"})
