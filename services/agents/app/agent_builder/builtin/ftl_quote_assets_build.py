"""Generator for the ``ftl-quote`` data assets (the folder ``ftl_quote_assets/`` next to this file).

Reads ONLY the plain legacy JSON (``app/ftl/quote_estimator/data``): it never imports the legacy engine, so the parity tests
(``tests/agent_builder/test_ftl_quote_assets.py``) compare this independent re-derivation with ``rules_engine`` itself.

    python -m app.agent_builder.builtin.ftl_quote_assets_build            # rewrite the assets
    python -m app.agent_builder.builtin.ftl_quote_assets_build --check    # exit 1 when the committed assets are stale

Authority of the price (rule book v1.1 hierarchy): the inFlow snapshot (a dated copy of FTL's live inFlow product list) wins over
the September price book (overlay, REV. 09.2026), which wins over the Stage 2 product master. A product with no exact inFlow record
keeps its price-book / product-master price. Items that exist only in inFlow are NOT quotable (the legacy estimator holds them as
"no exact record"): they are in the reference table ``ftl-inflow`` and not in the price book.

Output (CSV, one file per table; rule books are one folder of CSV per sheet, assembled into a workbook at import):
    ftl-quote-price-book.csv   104 rows: the quote price book (code, description, category, price_cad, uom, source, sku, aliases, ...)
    ftl-inflow.csv             146 rows: every inFlow item (reference; ``price_book_code`` names the quotable row, empty when none)
    ftl-freight.csv            controlled freight: ship-to places, Toronto postal prefix, zone rates
    ftl-recommendations.csv    the approved recommendation rules of Quote 2 / Quote 3
    ftl-rulebook/<Sheet>.csv   rule book v1.1 (9 sheets), ftl-overrides/<Sheet>.csv written overrides (4 sheets)
    ftl-training-cases.json    T-001..T-016 as test cases
    manifest.json              row counts and sha256 of every file
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import sys
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
ASSETS = HERE / "ftl_quote_assets"
LEGACY = HERE.parents[1] / "ftl" / "quote_estimator" / "data"

PRICE_BOOK_COLUMNS = [
    "code", "description", "category", "price_cad", "uom", "source", "sku", "aliases", "family", "type", "oem", "hand", "width_in",
    "automation_status", "price_basis", "quantity_basis", "companion_selection_rule", "release_gate", "notes",
    "price_before_inflow_cad", "price_book_previous_price_cad",
]
INFLOW_COLUMNS = ["product_name", "sku", "category", "item_type", "description", "price_cad", "active", "price_book_code"]
FREIGHT_COLUMNS = ["place", "kind", "zone", "rate_cad", "note"]
RECOMMENDATION_COLUMNS = ["key", "quote", "title", "rule_ids", "applies_when", "never_when", "adds", "removes", "status_when_none", "note",
                          # machine-readable part: read by the generic `derive_variant` tool (format: app/agent_builder/tools/variants.py)
                          "variant", "order", "action", "requires_categories", "forbids_categories", "requires_facts", "forbids_facts", "source_category",
                          "source_code_regex", "target_codes", "target_category", "remove_category", "skip_target_regex", "skip_reason", "qty_multiplier",
                          "place", "line_note", "no_option_reason", "qty_multiplier_by"]

# the price book's `family` -> the master's family, for rows that are new in the price book (as the legacy engine does)
_FAMILY_TO_MASTER = {"door_operator": "Door System", "door_tools": "Door System", "panel_adaptor": "Door System", "clutch": "Door System",
                     "roller_guide": "Roller Guides", "governor": "Governors", "car_safety": "Safety Gear"}
# inFlow names the legacy engine matches by hand (the sheet does not carry them)
_INFLOW_NAME_FALLBACKS = {
    "WRG_MOTION_GEAR80": "WRG80_CAR", "WRG_MOTION_GEAR100": "WRG100_CAR", "WRG_MOTION_GEAR125": "WRG125_CAR",
    "WRG_MOTION_GEAR150": "WRG150_CAR", "WRG_MOTION_GEAR200": "WRG200_CAR", "WRG_MOTION_GEAR300": "WRG300_CAR",
    "WG_OL35_GOVERNOR_RC": "WG_OL35_GOVERNOR_RC_LH", "WG_OL35_GOVERNOR_RE": "WG_OL35_GOVERNOR_RE_LH",
}
# codes FTL renamed or merged in workbook v1.1 (old -> current)
_V11_RENAMES = {"OL35_TENSION_SHEAVE_SWINGARM": "WG_OL35_TENSION_SHEAVE_SWINGARM", "WG_OL100_GOVERNOR_RE_LH/RH": "WG_OL100_GOVERNOR_RE_LH"}
_ALIAS_BAD_CHARS = ",;|\n"  # the table importer splits an alias cell on these


def _load(rel: str) -> Any:
    return json.loads((LEGACY / rel).read_text(encoding="utf-8"))


def line_category(row: dict[str, Any], overlay_family: Optional[str]) -> str:
    """The category of a quote line item for this product (the quote schema's enum)."""
    if overlay_family in ("door_operator", "door_tools", "panel_adaptor", "clutch", "roller_guide", "governor", "car_safety"):
        return overlay_family
    code, fam = row["ftl_product_code"], row.get("family")
    if code.startswith("SGV2_DOOR_OP_"):
        return "door_operator"
    if code == "SGV2_DOOR_TOOLS":
        return "door_tools"
    if fam == "Detector":
        return "door_protective_device"
    if "UNIVERSAL_CAR_DOOR_PANEL" in code:
        return "car_door_panel"
    if fam == "Roller Guides":
        return "roller_guide"
    if fam == "Governors":
        return "governor"  # includes the OL35 swingarm and OL100 tension companions
    if fam == "Safety Gear":
        return "car_safety"
    return "other"  # spare parts, the $0 restriction-function value line


def _money(v: Any) -> str:
    if v is None or v == "":
        return ""
    d = round(float(v), 2)
    if abs(d - float(v)) > 1e-9:
        raise ValueError(f"price {v!r} has fractions of a cent")
    return f"{d:.2f}"


def merged_products() -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    """Product master + September price book + inFlow snapshot -> ([product rows with their final price], overlay, inflow)."""
    master: list[dict[str, Any]] = [dict(r) for r in _load("rulebook/product_master.json")]
    overlay = _load("rulebook/price_book_overlay.json")
    inflow = _load("rulebook/inflow_snapshot.json")
    book_source = overlay.get("source", "price book")
    overlay_family: dict[str, str] = {}
    position = {p["ftl_product_code"]: i for i, p in enumerate(master)}
    for row in overlay["rows"]:
        code, aliases = row["code"], list(row.get("aliases") or [])
        overlay_family[code] = row.get("family") or ""
        idx = position.get(code)
        if idx is None:
            idx = next((position[a] for a in aliases if a in position), None)
        if idx is not None:
            old = master[idx]
            new = dict(old)
            new["ftl_product_code"] = code
            if old.get("price_cad") is not None and abs(float(old["price_cad"]) - float(row["price_cad"])) > 0.005:
                new["price_book_previous_price_cad"] = old["price_cad"]
            new["price_cad"] = row["price_cad"]
            new["source"] = book_source
            if aliases:
                new["aliases"] = aliases
            master[idx] = new
            position.pop(old["ftl_product_code"], None)
            position[code] = idx
        else:
            fam = row.get("family")
            master.append({
                "family": _FAMILY_TO_MASTER.get(fam, "Door System"), "type": row.get("type") or "", "oem": row.get("oem") or "ALL",
                "ftl_product_code": code, "description": row.get("description") or code, "hand": row.get("hand") or "N/A",
                "width_in": row.get("width_in"), "uom": "pair" if fam == "car_safety" else "each", "price_cad": row["price_cad"],
                "automation_status": "HOLD" if fam == "car_safety" else "CONDITIONAL", "quantity_basis": "Per price book",
                "companion_selection_rule": "Never auto-add; engineering selection required" if fam == "car_safety" else "Add only when scope calls for it",
                "source": book_source, "notes_issue": "Added from the price book; not in the Stage 2 Product Master.", "aliases": aliases,
            })
            position[code] = len(master) - 1
    for p in master:
        if p["ftl_product_code"] == "SGV2_DOOR_TOOLS" and "I-001" in (overlay.get("resolves_conflicts") or {}):
            p["notes_issue"] = "I-001 resolved: " + overlay["resolves_conflicts"]["I-001"]
    by_name = {(i.get("product_name") or "").strip(): i for i in inflow["items"] if i.get("product_name")}
    snap = f"inFlow snapshot {inflow.get('snapshot_date') or 'undated'}"
    for p in master:
        code = p["ftl_product_code"]
        candidates = [code]
        if p.get("inflow_product_name"):
            candidates.insert(0, str(p["inflow_product_name"]).strip())
        candidates += list(p.get("aliases") or [])
        if code in _INFLOW_NAME_FALLBACKS:
            candidates.append(_INFLOW_NAME_FALLBACKS[code])
        item = next((by_name[c.strip()] for c in map(str, candidates) if c.strip() in by_name), None)
        if item and item.get("price_cad") is not None and item.get("active", True):
            if p.get("price_cad") is not None and abs(float(p["price_cad"]) - float(item["price_cad"])) > 0.005:
                p["price_before_inflow_cad"] = p["price_cad"]
            p["price_cad"] = float(item["price_cad"])
            p["price_source"], p["price_source_kind"] = snap, "inflow"
            p["inflow_sku"], p["inflow_product_name"] = item.get("sku") or p.get("inflow_sku"), item.get("product_name")
        else:
            is_book = str(p.get("source") or "").startswith("FTL Contractor Price Book")
            kind = "price_book" if is_book else "master"
            label = f"FTL Contractor Price Book {overlay.get('revision') or ''}".strip() if is_book else f"Stage 2 Product Master v{_load('rulebook/rulebook_meta.json')['version']} ({_load('rulebook/rulebook_meta.json')['date']})"
            p["price_source"], p["price_source_kind"] = label, kind
        p["_overlay_family"] = overlay_family.get(code, "")
    return master, overlay, inflow


def alias_map(products: list[dict[str, Any]]) -> dict[str, str]:
    """old / alternative code -> current code: price-book aliases, the v1.1 renames, inFlow product names that differ from the code and
    the long legacy price-list names of the universal car door panels. Never maps a string that is itself a current code."""
    codes = {p["ftl_product_code"] for p in products}
    out: dict[str, str] = {}
    for p in products:
        for a in p.get("aliases") or []:
            out.setdefault(a, p["ftl_product_code"])
    for old, new in _V11_RENAMES.items():
        out.setdefault(old, new)
    for p in products:
        n = p.get("inflow_product_name")
        if n and p.get("price_source_kind") == "inflow":
            out.setdefault(str(n), p["ftl_product_code"])
    # the legacy price-list index names each universal car door panel by the product-master code plus a long description tail
    import re
    texts = [c.get("text") or "" for page in _load("pricelist_index.json").get("pages", []) for c in page.get("chunks", [])]
    for p in products:
        code = p["ftl_product_code"]
        if "UNIVERSAL_CAR_DOOR_PANEL" not in code:
            continue
        for text in texts:
            m = re.search(re.escape(code) + r"\s+(CAR_LANDING.*?\(MOD\))", text)
            if m:
                out.setdefault(f"{code} {m.group(1)}", code)
                break
    return {a: c for a, c in out.items() if a not in codes and a != c and not any(ch in a for ch in _ALIAS_BAD_CHARS)}


# Agent-builder-only price book rows (NOT in the legacy JSON, so the legacy estimator is unchanged). Each carries its honest source.
_HUMAN_QUOTE_SOURCE = "human FTL quote 2026-11-18, FTL confirmation pending"
_AMD_GATE = ("AMD-type (hanger-mounted) existing car door: clutch code and price come from an issued FTL quote, not from the price book; "
             "needs FTL confirmation (CLUTCH-AMD-001)")
EXTRA_PRICE_ROWS: list[dict[str, Any]] = [
    {"code": code, "description": f"AMD hanger-mounted car door clutch - {door} - LH (REVIEW: price seen on an issued FTL quote)", "category": "clutch",
     "price_cad": "3976.00", "uom": "each", "source": _HUMAN_QUOTE_SOURCE, "sku": "", "aliases": "", "family": "Door System",
     "type": "Clutch + Car Door Interlock", "oem": "AMD", "hand": "LH", "width_in": 42, "automation_status": "REVIEW", "price_basis": "human_quote",
     "quantity_basis": "1 per car door side", "companion_selection_rule": "Instead of the GMD clutch when the retained OEM is an AMD-type / hanger-mounted door",
     "release_gate": _AMD_GATE, "notes": "Added by EZOFIS owner decision 2026-11-20 (Seth). " + _HUMAN_QUOTE_SOURCE + "."}
    for code, door in (("AMD_HANGER_CLUTCH - 2C_42-LH", "2C 42"), ("SPL_AMD_HANGER_CLUTCH - 1S_42 - LH", "1S 42"))
]
# I-004 (universal 2C/2T door unit of measure) is closed by owner decision 2026-11-20: the price is per PHYSICAL panel.
_I004_NOTE = "I-004 closed by EZOFIS owner decision 2026-11-20 (Seth); FTL confirmation pending: the price is per physical panel, 2 panels per car door side."


def price_book_rows() -> list[dict[str, Any]]:
    products, _overlay, _inflow = merged_products()
    aliases = alias_map(products)
    by_code: dict[str, list[str]] = {}
    for a, c in aliases.items():
        by_code.setdefault(c, []).append(a)
    rows = []
    for p in products:
        code = p["ftl_product_code"]
        rows.append({
            "code": code, "description": p.get("description") or code, "category": line_category(p, p.get("_overlay_family") or None),
            "price_cad": _money(p.get("price_cad")), "uom": p.get("uom") or "", "source": p["price_source"], "sku": p.get("inflow_sku") or "",
            "aliases": ", ".join(sorted(by_code.get(code, []))), "family": p.get("family") or "", "type": p.get("type") or "", "oem": p.get("oem") or "",
            "hand": p.get("hand") or "", "width_in": "" if p.get("width_in") is None else p["width_in"],
            "automation_status": p.get("automation_status") or "", "price_basis": p["price_source_kind"],
            "quantity_basis": p.get("quantity_basis") or "", "companion_selection_rule": p.get("companion_selection_rule") or "",
            "release_gate": p.get("release_gate") or "", "notes": p.get("notes_issue") or "",
            "price_before_inflow_cad": _money(p.get("price_before_inflow_cad")),
            "price_book_previous_price_cad": _money(p.get("price_book_previous_price_cad")),
        })
    for r in rows:
        if r["category"] == "car_door_panel" and r["code"].startswith(("2C_", "2T_")):
            r["uom"] = "panel"  # was "VERIFY UOM" while I-004 was open
            r["notes"] = (r["notes"] + " " if r["notes"] else "") + _I004_NOTE
    for extra in EXTRA_PRICE_ROWS:
        rows.append({c: extra.get(c, "") for c in PRICE_BOOK_COLUMNS})
    return rows


def inflow_rows() -> list[dict[str, Any]]:
    products, _o, inflow = merged_products()
    linked: dict[str, str] = {}
    for p in products:
        if p.get("price_source_kind") == "inflow":
            linked.setdefault(str(p["inflow_product_name"]), p["ftl_product_code"])
    return [{"product_name": i["product_name"], "sku": i.get("sku") or "", "category": i.get("category") or "", "item_type": i.get("item_type") or "",
             "description": i.get("description") or "", "price_cad": _money(i.get("price_cad")), "active": "yes" if i.get("active", True) else "no",
             "price_book_code": linked.get(i["product_name"], "")} for i in inflow["items"]]


def freight_rows() -> list[dict[str, Any]]:
    z = _load("freight_zones.json")
    rates = z["rates_cad"]
    rows = [{"place": zone, "kind": "zone", "zone": zone, "rate_cad": _money(rate),
             "note": "Flat freight for ONE SGV2 package (COMM-004 / I-009)." + (" Greater Toronto Area." if zone == "gta" else " Up to approx. 150 km outside downtown Toronto.")}
            for zone, rate in rates.items()]
    rows.append({"place": z["toronto_postal_prefix"], "kind": "postal_prefix", "zone": "gta", "rate_cad": _money(rates["gta"]),
                 "note": "Postal codes starting with this letter are the City of Toronto."})
    for zone in ("gta", "within_150km"):
        for place in z[zone]:
            rows.append({"place": place, "kind": "place", "zone": zone, "rate_cad": _money(rates[zone]),
                         "note": "Compiled from Ontario geography; FTL has not confirmed the list. An unlisted place is manual freight review, never guessed."})
    return rows


def recommendation_rows() -> list[dict[str, Any]]:
    """Approved recommendation rules (legacy ``quote_variants.RECOMMENDATION_RULES`` and the Quote 3 branch), as data."""
    return [
        {"key": "universal_car_doors", "quote": 2, "title": "New Wittur universal car doors", "rule_ids": "DOOR-004 DOOR-005 QUOTE-002",
         "applies_when": "Always when Quote 1 has a door operator: Quote 1 keeps the existing car doors and Quote 2 offers new ones, also when the RFQ asks for new doors (DOOR-OPT-001)",
         "never_when": "no door operator; a car door panel is already in Quote 1",
         "adds": "car_door_panel (matched to each operator's type and width, 84 in; 1 panel for 1S, 2 physical panels for 2C/2T, I-004 closed)", "removes": "panel_adaptor",
         "status_when_none": "NO VALID RECOMMENDED VARIANT", "note": "Labelled 'FTL recommended'; height 84 in and finish #4 brushed are assumed and flagged for confirmation.",
         "variant": 2, "order": 1, "action": "replace", "requires_categories": "door_operator", "forbids_categories": "car_door_panel",
         "source_category": "door_operator", "source_code_regex": r"^SGV2_DOOR_OP_(?P<type>1S|2C|2T)(?P<width>\d+)_",
         "target_codes": "{type}_T1_UNIVERSAL_CAR_DOOR_PANEL - {width} X 84|{type}_UNIVERSAL_CAR_DOOR_PANEL - {width} X 84 (2-DOOR/SET)", "target_category": "car_door_panel",
         "remove_category": "panel_adaptor", "qty_multiplier": 1, "qty_multiplier_by": "type:1S=1 2C=2 2T=2", "place": "after_source",
         "line_note": "FTL recommended (DOOR-005): new universal car door instead of the panel adaptor. Height 84 in and finish #4 brushed are assumed; confirm.",
         "no_option_reason": "No approved FTL recommendation rule applies to this scope (QUOTE-002): the base quote already contains the FTL solution, or the trigger conditions are not met. An upgrade is never invented to raise the quote value."},
        {"key": "formula_3d_detector", "quote": 2, "title": "Formula VisionPlus 3D detector (24 V plug-and-play)", "rule_ids": "DET-001 DET-002 QUOTE-002",
         "applies_when": "Quote 1 has a door operator and no detector, and the specification neither calls for a 3D edge nor says detection is not required from FTL",
         "never_when": "a door_protective_device line is already in Quote 1; the customer says detection is not FTL's scope",
         "adds": "door_protective_device (one per SGV2 opening)", "removes": "",
         "status_when_none": "NO VALID RECOMMENDED VARIANT", "note": "No separate power supply is added automatically (DET-002).",
         "variant": 2, "order": 2, "action": "add", "requires_categories": "door_operator", "forbids_categories": "door_protective_device",
         "forbids_facts": "rfq_calls_for_3d_detector detection_not_required_from_ftl", "source_category": "door_operator", "source_code_regex": r"^SGV2_DOOR_OP_",
         "target_codes": "FS_VISIONPLUS_3D_CAR_DOOR_DET", "target_category": "door_protective_device", "qty_multiplier": 1, "place": "append",
         "line_note": "FTL recommended (DET-001): Formula VisionPlus 3D detector, one per opening; 24 V plug-and-play. No separate power supply (DET-002).",
         "no_option_reason": "No approved FTL recommendation rule applies to this scope (QUOTE-002): the base quote already contains the FTL solution, or the trigger conditions are not met. An upgrade is never invented to raise the quote value."},
        {"key": "alternate_car_doors", "quote": 3, "title": "Alternate / complete solution", "rule_ids": "QUOTE-003 DOOR-004 DOOR-006",
         "applies_when": "an alternate other than new car doors is defined by the RFQ, the consultant or the customer",
         "never_when": "no consultant / customer alternate and no approved broader FTL configuration: a third quote is never filled for the sake of having three; new car doors are Quote 2 (DOOR-OPT-001)",
         "adds": "alternate defined by the RFQ", "removes": "", "status_when_none": "NO VALID THIRD OPTION",
         "note": "Status ALTERNATE DETECTED - ESTIMATOR TO BUILD when an alternate exists but is not mechanically derivable.",
         "variant": 3, "order": 1, "action": "", "source_category": "door_operator",
                  "no_option_reason": "No third option: new car doors are already Quote 2 (DOOR-OPT-001). Another alternate the RFQ defines is built by an estimator (QUOTE-003)."},
    ]


# ------------------------------------------------------------------ rule books
RULEBOOK_SHEETS = [("Decision Rules", "decision_rules"), ("Review Triggers", "review_triggers"), ("Conflicts", "conflicts"),
                   ("Source Register", "source_register"), ("Training Examples", "training_examples"), ("Required Inputs", "required_inputs"),
                   ("Technical Limits", "technical_limits"), ("Quote Logic", "quote_logic"), ("Pricing Control", "pricing_control")]
OVERRIDE_SHEETS = [("Decision Rules", "decision_rules"), ("Review Triggers", "review_triggers"), ("Source Register", "source_register")]


def _cols(rows: list[dict[str, Any]]) -> list[str]:
    cols: list[str] = []
    for r in rows:
        for k in r:
            if k not in cols:
                cols.append(k)
    return cols


# Wording clarified by owner decision 2026-11-20 (Seth): "opening" in rule book v1.1 means a CAR DOOR SIDE, never a landing / stop / hoistway entrance
# (the agent read "operator quantity equals confirmed openings" as landings). Only these cells change; nothing else of the v1.1 book is touched.
_QTY_NOTE = "Wording clarified by EZOFIS owner decision 2026-11-20 (Seth); FTL confirmation pending."
_QTY002_ACTION = ("Number of cars is not number of operators. Operator, clutch, restriction-line and detector quantities equal the number of CAR DOOR SIDES "
                  "added over all cars (a front-only car = 1, a car with a rear door = 2); 'opening' in this book means a car door side. Stops, landings and "
                  "'front openings' in the RFQ are hoistway entrances: they never multiply car-door equipment, and hoistway-entrance hardware is not FTL scope. "
                  "The programming tool is 1 per quote.")
RULEBOOK_PATCHES: dict[str, list[tuple[dict[str, str], dict[str, str]]]] = {
    "decision_rules": [({"rule_id": "QTY-002"}, {"agent_action": _QTY002_ACTION, "required_inputs": "Front/rear car door sides per car",
                                                   "human_review_if": "Any inferred car door side", "authority": "Telegram test; " + _QTY_NOTE})],
    "required_inputs": [({"family": "Opening Schedule", "field": "Entrance ID (Front/Rear)"},
                         {"validation_allowed_values": "One row per car door side (front / rear of each car); landings are not rows",
                          "agent_behaviour": "Operator quantity is the count of car door sides over all cars (QTY-002), never the landing or stop count"})],
}


def _patched(name: str, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for match, changes in RULEBOOK_PATCHES.get(name, []):
        hit = [r for r in rows if all(r.get(k) == v for k, v in match.items())]
        if len(hit) != 1:
            raise ValueError(f"rule book patch {match} matched {len(hit)} rows")
        hit[0].update(changes)
    return rows


def rulebook_sheets() -> dict[str, list[dict[str, Any]]]:
    out: dict[str, list[dict[str, Any]]] = {}
    for title, name in RULEBOOK_SHEETS:
        rows = _patched(name, [dict(r) for r in _load(f"rulebook/{name}.json")])
        if name == "training_examples":
            for r in rows:
                r["category"] = "example"  # a worked example (T-001..T-016), not a rule: the agent cites it as evidence only
        out[title] = rows
    return out


# Agent-builder-only overrides (NOT in the legacy JSON, so the legacy estimator is unchanged). Each carries its honest source.
_OWNER_SOURCE = "EZOFIS owner decision 2026-11-18 (Seth); FTL confirmation pending"
EXTRA_OVERRIDES: dict[str, list[dict[str, Any]]] = {
    "Overrides": [{"id": "OVR-2026-11-18-HIST-SCOPE", "source": _OWNER_SOURCE,
                   "summary": "A DisQualify / empty-match RFQ whose only scope is a forwarded prior estimate: price those lines as an unconfirmed, flagged scope list (HIST-001). Overrides QUAL-001 and CORE-005 for this case."}],
    "Decision Rules": [{
        "rule_id": "HIST-001", "category": "Scope source",
        "trigger_spec_says": "The Qualify step ended DisQualify or matched no item, AND the only scope source in the documents is a forwarded prior estimate (a historical FTL sales estimate), with no current specification, survey or schedule",
        "agent_action": "Treat the prior estimate's lines as an UNCONFIRMED scope list (its quantities are scope only). Price each line whose code exists in the price book at the CURRENT price-book price, never the old estimate's price; set needs_engineering_review true on every such line with a note 'scope taken from a prior estimate, unconfirmed'; add a REVIEW hold item 'confirm scope with the specification' citing HIST-001; release REVIEW. A line whose code is not in the price book, or has no approved price, is held on its own, never invented. No historical discount, freight, free item or payment term is carried over. A governor still gets its own separate tension line (GOV-003). Items the customer's own email says are retained, optional or not required stay off the quote and are named in assumptions.",
        "rule_status": "Owner decision (REVIEW)",
        "required_inputs": "The current specification or survey, to confirm every line and quantity",
        "human_review_if": "Always: scope is unconfirmed until the specification is seen",
        "authority": _OWNER_SOURCE + ". Amends QUAL-001 and CORE-005 for this case only"}],
    "Source Register": [{"source_id": "S-OWNER-2026-11-18", "file_source": _OWNER_SOURCE, "role": "Owner override (FTL confirmation pending)",
                         "primary_use": "Prior-estimate lines as flagged unconfirmed scope when the RFQ is disqualified (HIST-001)",
                         "control_note": "Amends QUAL-001 and CORE-005 for this case until FTL confirms or withdraws it."}],
}


_OWNER_SOURCE_2 = "EZOFIS owner decision 2026-11-20 (Seth); FTL confirmation pending"
_OWNER_AMENDS = ". Amends QUAL-001 and CORE-005 for this case only"


def _dr(rule_id: str, category: str, trigger: str, action: str, status: str, required: str, review: str, authority: str) -> dict[str, Any]:
    return {"rule_id": rule_id, "category": category, "trigger_spec_says": trigger, "agent_action": action, "rule_status": status,
            "required_inputs": required, "human_review_if": review, "authority": authority}


EXTRA_OVERRIDES["Overrides"].append({
    "id": "OVR-2026-11-20-MANUAL-QUOTES", "source": _OWNER_SOURCE_2,
    "summary": "Closer to the expert's manual quotes: operator substitution (SUBST-001, overrides QUAL-001 / DOOR-003 / BUNDLE-001 for operators), I-004 closed "
               "(per physical panel), AMD hanger clutch (CLUTCH-AMD-001), freight as a remark when the customer ships separately (FRT-002), standard remarks (REM-001), "
               "customer master header (HDR-001). Quantity basis wording of QTY-002 clarified (car door sides)."})
EXTRA_OVERRIDES["Decision Rules"] += [
    _dr("SUBST-001", "Operator substitution",
        "A modernization specification names a door operator (and often a clutch) of a manufacturer other than Wittur for the car doors FTL supplies",
        "Do NOT hold the package. Quote the Wittur SGV2 MOD kit that fits the stated door type, width and hand: the operator, its clutch (own code; the family follows the retained OEM, "
        "see CLUTCH-AMD-001), the $0 restriction line, the programming tool (1 per quote) and the detector when the RFQ asks for one, each at the price-book price with "
        "needs_engineering_review true and a note naming the operator the specification asks for. Add ONE REVIEW hold item 'substitution approval' citing SUBST-001 (needed: "
        "FTL / customer approval of the Wittur kit instead of the named operator). The named non-Wittur part is never a line (not in the price book). A single line is held only when "
        "a rule says that line cannot be priced. Quantities follow QTY-002. Release REVIEW.",
        "Owner decision (REVIEW)", "Door type, clear width and hand from the specification or survey",
        "Always: the substitution is not approved until FTL / the customer confirm it",
        _OWNER_SOURCE_2 + ". Overrides QUAL-001, DOOR-003 and BUNDLE-001 for operators (the package is no longer held for a named competitor operator)"),
    _dr("I-004", "Conflict closed",
        "Universal 2C / 2T car door panel: unit of measure and price (conflict I-004, was OPEN)",
        "CLOSED. Price per PHYSICAL panel at the current price-book price of the code; quantity = 2 panels per car door side (PANEL-002). Never halve or double the price. No hold for "
        "the unit of measure. Select the panel code by door type, width x height from the price book (1S, 2C and 2T alike); hold only a size the price book does not list.",
        "Owner decision (REVIEW)", "Door type, width, height 84 in, car door sides", "A size or finish the price book does not list",
        _OWNER_SOURCE_2 + ". Closes I-004 (rule book v1.1 listed it OPEN)"),
    _dr("CLUTCH-AMD-001", "Clutch selection",
        "A retained existing car door is an AMD-type / KONE hanger-mounted door",
        "Use the AMD hanger-mounted clutch of the door type (price-book codes with AMD_HANGER in the name: `AMD_HANGER_CLUTCH - 2C_42-LH` for 2C, `SPL_AMD_HANGER_CLUTCH - 1S_42 - LH` for 1S; "
        "confirm each with lookup) instead of the SGV2 GMD clutch; any other retained OEM keeps the clutch family of its own rule (Otis, Westinghouse, GAL/MAC/Dover -> GMD). "
        "The line is flagged needs_engineering_review with a note 'AMD hanger clutch: code and price from an issued FTL quote, confirm'. A door type or hand with no AMD code in the price book keeps "
        "the GMD clutch flagged and a REVIEW hold item. With a retained AMD-type door no adaptor and no universal panel is quoted for that car.",
        "Owner decision (REVIEW)", "Retained car-door OEM, door type, hand", "Always: the codes come from an issued quote and wait for FTL confirmation",
        "human FTL quote 2026-11-18, FTL confirmation pending; added to the agent by " + _OWNER_SOURCE_2),
    _dr("FRT-002", "Freight",
        "The ship-to is not a place of the controlled freight table AND the customer ships separately (the customer's own address / its own carrier is the ship-to, not the job site)",
        "Freight stays 0 and ship_to_place stays empty. Do NOT add a REVIEW hold item 'freight'; write the quote remark 'Freight to <ship-to place> - not included'. Any other freight "
        "uncertainty (addresses that disagree, several packages, ship-to unknown) keeps the RT-015 hold.",
        "Owner decision (REVIEW)", "Customer's ship-to (customer master or RFQ)", "The ship-to is the job site or unknown",
        _OWNER_SOURCE_2 + ". Narrows RT-015 for this case only"),
    _dr("REM-001", "Output",
        "Every generated quote",
        "Quote 1 `remarks` carries the standard block, one item per line: the project line; the system type (HYDRO or Traction) and the car ids; the door info per car "
        "(door type and clear opening, e.g. 'SSSO (42X84)'); 'SPEC says replace car door' or 'SPEC says retain car door'; 'FTL/Wittur Survey to be completed once order is confirmed'; "
        "'Door handing confirmation per car is required'; and 'Freight to <ship-to> - not included' when freight is not priced (FRT-002). Facts the documents do not state are left out, never invented.",
        "Owner decision (REVIEW)", "Project name, car ids, door type and size, car-door statement", "A remark item that the documents contradict", _OWNER_SOURCE_2),
    _dr("HDR-001", "Output",
        "Customer header of the Sales Estimate",
        "header: customer legal name, billing address, shipping address, contact, phone and payment terms come from the customer / RFQ-master tables when the agent has such a table "
        "(search_table), otherwise from the RFQ. Billing and shipping addresses are different fields; when the customer ships separately the shipping address is the customer's own "
        "ship-to address, NOT the job site. payment_terms only from a customer record or the RFQ, never invented. A field no source states stays empty.",
        "Owner decision (REVIEW)", "Customer master record", "Master record and RFQ disagree", _OWNER_SOURCE_2),
]
EXTRA_OVERRIDES["Source Register"] += [
    {"source_id": "S-OWNER-2026-11-20", "file_source": _OWNER_SOURCE_2, "role": "Owner override (FTL confirmation pending)",
     "primary_use": "Operator substitution, I-004 closed, quantity basis, freight remark, remarks and header",
     "control_note": "SUBST-001 amends QUAL-001, DOOR-003 and BUNDLE-001 for operators; I-004 closed; until FTL confirms or withdraws it."},
    {"source_id": "S-HUMAN-QUOTE-2026-11-18", "file_source": _HUMAN_QUOTE_SOURCE, "role": "Issued FTL quote (evidence, FTL confirmation pending)",
     "primary_use": "AMD hanger clutch codes and price (CLUTCH-AMD-001)", "control_note": "Codes and price seen on an issued quote; not in the price book of record."},
]


_OWNER_SOURCE_3 = "EZOFIS owner decision 2026-12-14 (Seth), requested by FTL"
EXTRA_OVERRIDES["Overrides"].append({
    "id": "OVR-2026-12-14-DOOR-OPTIONS", "source": _OWNER_SOURCE_3,
    "summary": "Every door operator package is quoted two ways: Quote 1 keeps the existing car doors, Quote 2 has new universal car doors (DOOR-OPT-001)."})
EXTRA_OVERRIDES["Decision Rules"].append(
    _dr("DOOR-OPT-001", "Car door options",
        "Any RFQ whose quote has a door operator",
        "Quote 1 keeps the existing car doors (panel adaptor, or the retained-door clutch of CLUTCH-AMD-001) and has no universal car door panel. Quote 2 is Quote 1 with new universal car "
        "door panels, derived from the recommendation rules. This applies also when the RFQ or specification asks for new car doors: add a REVIEW hold item saying Quote 1 leaves the new "
        "doors out and Quote 2 includes them. A request for car doors with no door operator is quoted in Quote 1 as asked.",
        "Owner decision", "Door type, clear width and car door sides", "The request asks for new car doors",
        _OWNER_SOURCE_3 + ". Amends DOOR-004 (new doors move from Quote 1 to Quote 2) for door operator packages"))
EXTRA_OVERRIDES["Source Register"].append(
    {"source_id": "S-OWNER-2026-12-14", "file_source": _OWNER_SOURCE_3, "role": "Owner override",
     "primary_use": "Two car door options on every door operator package (DOOR-OPT-001)", "control_note": "Amends DOOR-004 for door operator packages."})


def override_sheets() -> dict[str, list[dict[str, Any]]]:
    ov = _load("rulebook/ftl_overrides.json")
    out = {"Overrides": [{"id": o.get("id"), "source": o.get("source"), "summary": o.get("summary")} for o in ov["overrides"]]}
    for title, name in OVERRIDE_SHEETS:
        out[title] = [dict(r) for r in ov.get(name, [])]
    for title, rows in EXTRA_OVERRIDES.items():
        out[title] = out.get(title, []) + [dict(r) for r in rows]
    return out


def training_cases() -> list[dict[str, Any]]:
    return [{"id": r["test_id"], "scenario": r["scenario"], "confirmed_scope": r["confirmed_scope"],
             "expected_quote_logic": r["expected_quote_logic"], "must_not_do": r["must_not_do"], "notes": r.get("notes") or ""}
            for r in _load("rulebook/training_examples.json")]


# ------------------------------------------------------------------ files
def _csv(rows: list[dict[str, Any]], columns: Optional[list[str]] = None) -> str:
    cols = columns or _cols(rows)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(cols)
    for r in rows:
        w.writerow(["" if r.get(c) is None else r.get(c) for c in cols])
    return buf.getvalue()


def build_files() -> dict[str, str]:
    """relative path -> text of every asset (without the manifest)."""
    files = {"ftl-quote-price-book.csv": _csv(price_book_rows(), PRICE_BOOK_COLUMNS), "ftl-inflow.csv": _csv(inflow_rows(), INFLOW_COLUMNS),
             "ftl-freight.csv": _csv(freight_rows(), FREIGHT_COLUMNS), "ftl-recommendations.csv": _csv(recommendation_rows(), RECOMMENDATION_COLUMNS),
             "ftl-training-cases.json": json.dumps(training_cases(), indent=2, ensure_ascii=False) + "\n"}
    for title, rows in rulebook_sheets().items():
        files[f"ftl-rulebook/{title}.csv"] = _csv(rows)
    for title, rows in override_sheets().items():
        files[f"ftl-overrides/{title}.csv"] = _csv(rows)
    return files


def manifest(files: dict[str, str]) -> dict[str, Any]:
    meta = _load("rulebook/rulebook_meta.json")
    overlay, inflow = _load("rulebook/price_book_overlay.json"), _load("rulebook/inflow_snapshot.json")
    entries = {}
    for path, text in sorted(files.items()):
        rows = len(list(csv.reader(io.StringIO(text)))) - 1 if path.endswith(".csv") else len(json.loads(text))
        entries[path] = {"rows": rows, "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()}
    return {"generated_from": "services/agents/app/ftl/quote_estimator/data (legacy JSON; no FTL workbook needed)",
            "rulebook": f"{meta['workbook']} v{meta['version']} ({meta['date']})", "price_book": f"{overlay['source']} ({overlay['revision']})",
            "inflow_snapshot": f"{inflow['source']} {inflow['snapshot_date']}", "files": entries}


def write(root: Path = ASSETS) -> dict[str, Any]:
    files = build_files()
    for path, text in files.items():
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8", newline="\n")
    man = manifest(files)
    (root / "manifest.json").write_text(json.dumps(man, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return man


def stale(root: Path = ASSETS) -> list[str]:
    """Paths whose committed text differs from a fresh build (empty when the assets are current)."""
    files = build_files()
    bad = [p for p, t in files.items() if not (root / p).is_file() or (root / p).read_text(encoding="utf-8") != t]
    man = json.dumps(manifest(files), indent=2, ensure_ascii=False) + "\n"
    if not (root / "manifest.json").is_file() or (root / "manifest.json").read_text(encoding="utf-8") != man:
        bad.append("manifest.json")
    return bad


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Generate the ftl-quote data assets from the legacy JSON.")
    ap.add_argument("--check", action="store_true", help="do not write; exit 1 when the committed assets are stale")
    a = ap.parse_args(argv)
    if a.check:
        bad = stale()
        print("assets are current" if not bad else "stale: " + ", ".join(bad))
        return 1 if bad else 0
    man = write()
    for p, e in man["files"].items():
        print(f"{e['rows']:5d}  {p}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
