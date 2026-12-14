"""``derive_variant``: deterministic, table-driven variants (generic tool) and the FTL rules table it reads.

Part 1 uses a toy rules table with invented codes: nothing FTL specific is needed by the tool.
Part 2 runs the real ``ftl-recommendations`` rows and the real price-book asset on synthetic and parity-target base quotes."""
import csv
import json
from decimal import Decimal

import pytest

from app.agent_builder.builtin import BUILTIN_DIR
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.tools import IMPLEMENTED, ToolContext, registry_for
from app.agent_builder.tools.variants import derive
from tests.agent_builder.runner_support import MemoryRepo, definition

TOOLS = ["submit_output", "derive_variant"]


# ------------------------------------------------------------------ part 1: generic, toy data
TOY_PRICES = {
    "BOX-S": {"category": "box", "price_cents": 1000, "status": "OK", "description": "small box"},
    "LID-S": {"category": "lid", "price_cents": 250, "status": "OK", "description": "small lid"},
    "LID-HELD": {"category": "lid", "price_cents": 300, "status": "HOLD", "description": "held lid"},
    "TAG": {"category": "tag", "price_cents": 50, "status": "OK", "description": "tag"},
    "NOPRICE-L": {"category": "lid", "status": "OK", "description": "no price"},
}
TOY_RULES = [
    {"key": "lids", "variant": "2", "order": "1", "title": "Add a lid per box", "rule_ids": "R-1 R-2", "action": "add", "requires_categories": "box",
     "forbids_categories": "lid", "forbids_facts": "no_lids", "source_category": "box", "source_code_regex": r"^BOX-(?P<size>[A-Z])$",
     "target_codes": "LID-{size}", "target_category": "lid", "qty_multiplier": "1", "place": "after_source", "line_note": "added by rule R-1",
     "no_option_reason": "nothing applies"},
    {"key": "tags", "variant": "2", "order": "2", "title": "Tag", "rule_ids": "R-3", "action": "add", "source_category": "box", "target_codes": "TAG",
     "target_category": "tag", "place": "append", "no_option_reason": "nothing applies"},
    {"key": "manual", "variant": "3", "order": "1", "title": "Manual", "rule_ids": "R-9", "action": "", "no_option_reason": "no third"},
]


async def toy_price(code):
    r = TOY_PRICES.get(code)
    return {"row": {"code": code, "category": r["category"], "automation_status": r["status"], "description": r["description"],
                    **({"price_cad_cents": r["price_cents"]} if "price_cents" in r else {})}} if r else None


def box(code="BOX-S", qty=2):
    return {"code": code, "category": "box", "qty": qty, "unit_price": 10.0, "description": "box"}


async def test_toy_rules_apply_in_order_and_report_the_difference():
    r = await derive(TOY_RULES, 2, [box()], {}, toy_price)
    assert r["status"] == "generated" and r["rule_ids"] == ["R-1", "R-2", "R-3"]
    assert [(l["code"], l["qty"]) for l in r["lines"]] == [("BOX-S", 2), ("LID-S", 2), ("TAG", 2)]  # lid directly below its box, tag at the end
    assert r["lines"][1]["needs_engineering_review"] and r["lines"][1]["unit_price"] == 2.5 and r["lines"][1]["note"] == "added by rule R-1"
    assert [a["code"] for a in r["added"]] == ["LID-S", "TAG"] and r["removed"] == [] and r["subtotal_delta"] == 6.0  # 2 x 2.50 + 2 x 0.50
    assert [a["key"] for a in r["applied"]] == ["lids", "tags"]


async def test_toy_rule_conditions_facts_and_all_or_nothing():
    base = [box()]
    r = await derive(TOY_RULES, 2, base, {"no_lids": True}, toy_price)
    assert [a["key"] for a in r["applied"]] == ["tags"] and any(s["key"] == "lids" and "no_lids" in s["why"] for s in r["skipped"])
    r = await derive(TOY_RULES, 2, base + [{"code": "LID-S", "category": "lid", "qty": 1}], {}, toy_price)
    assert [a["key"] for a in r["applied"]] == ["tags"]  # a lid is already there: the lid rule does not apply
    r = await derive(TOY_RULES, 2, [box("BOX-Q")], {}, toy_price)  # LID-Q is not in the price table: nothing half-built
    assert [a["key"] for a in r["applied"]] == ["tags"] and any("no price-book row" in s["why"] for s in r["skipped"])
    r = await derive(TOY_RULES, 3, base, {}, toy_price)  # a rule with no action is never applied
    assert r["status"] == "no_valid_option" and r["reason"] == "no third" and r["lines"] == [] and r["subtotal_delta"] == 0
    assert r["skipped"][0]["why"].startswith("not derivable")
    r = await derive([{**TOY_RULES[0], "key": "x", "target_codes": "LID-HELD"}], 2, base, {}, toy_price)
    assert r["status"] == "no_valid_option" and "status HOLD" in r["skipped"][0]["why"]  # a held product is never added
    r = await derive([{**TOY_RULES[0], "key": "x", "target_codes": "NOPRICE-L"}], 2, base, {}, toy_price)
    assert "no approved price" in r["skipped"][0]["why"]


async def test_replace_removes_the_category_and_compare_equal_is_no_extra_option():
    rule = {"key": "swap", "variant": "2", "order": "1", "title": "swap", "rule_ids": "R-5", "action": "replace", "source_category": "box",
            "source_code_regex": r"^BOX-(?P<size>[A-Z])$", "target_codes": "LID-{size}", "target_category": "lid", "remove_category": "tag", "no_option_reason": "none"}
    base = [box(), {"code": "TAG", "category": "tag", "qty": 2, "unit_price": 0.5}]
    r = await derive([rule], 2, base, {}, toy_price)
    assert [l["code"] for l in r["lines"]] == ["BOX-S", "LID-S"] and [x["code"] for x in r["removed"]] == ["TAG"] and r["subtotal_delta"] == 4.0
    same = await derive([rule], 3, base, {}, toy_price)  # variant 3 has no rows here
    assert same["status"] == "no_valid_option"
    r3 = await derive([{**rule, "variant": "3"}], 3, base, {}, toy_price, compare_with_lines=r["lines"])
    assert r3["status"] == "no_valid_option" and any("equals the variant" in s["why"] for s in r3["skipped"])
    r_same_input = await derive([rule], 2, base, {}, toy_price)
    assert r_same_input == r  # deterministic


# ------------------------------------------------------------------ part 2: the real FTL rows and price book
ASSETS = BUILTIN_DIR / "ftl_quote_assets"
BOOK = {r["code"]: r for r in csv.DictReader(open(ASSETS / "ftl-quote-price-book.csv", encoding="utf-8"))}
RULES = list(csv.DictReader(open(ASSETS / "ftl-recommendations.csv", encoding="utf-8")))


async def book_price(code):
    r = BOOK.get(code)
    if not r:
        return None
    row = {"code": code, "category": r["category"], "automation_status": r["automation_status"], "description": r["description"]}
    if r["price_cad"] != "":
        row["price_cad_cents"] = int(Decimal(r["price_cad"]) * 100)
    return {"row": row}


def fline(code, cat, qty=1):
    return {"code": code, "category": cat, "qty": qty, "unit_price": float(Decimal(BOOK[code]["price_cad"])), "description": BOOK[code]["description"]}


def totals(lines):
    sub = sum(int(Decimal(str(l["unit_price"])) * 100) * int(l["qty"]) for l in lines)
    hst = int((Decimal(sub) * 13 / 100).quantize(Decimal(1), rounding="ROUND_HALF_UP"))
    return sub, hst, sub + hst


def test_the_three_ftl_rows_fit_the_table_format():
    assert {r["key"]: (r["variant"], r["action"]) for r in RULES} == {"universal_car_doors": ("2", "replace"), "formula_3d_detector": ("2", "add"), "alternate_car_doors": ("3", "")}
    for r in RULES:
        assert r["rule_ids"] and r["no_option_reason"] and r["source_category"] == "door_operator"
        assert r["variant"] == r["quote"]  # the legacy column and the tool column agree


async def test_one_operator_survey_quote_gets_the_universal_door_swap():
    q1 = [fline("SGV2_DOOR_OP_1S42_L", "door_operator"), fline("SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "panel_adaptor"), fline("SGV2_CLUTCH_G.M.D._L", "clutch"),
          fline("SGV2_DOOR_TOOLS", "door_tools"), fline("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function"), fline("FS_VISIONPLUS_3D_CAR_DOOR_DET", "door_protective_device")]
    r = await derive(RULES, 2, q1, {}, book_price)
    assert r["status"] == "generated" and r["rule_ids"] == ["DOOR-004", "DOOR-005", "QUOTE-002"]  # the detector branch does not apply: Quote 1 has one
    assert [l["code"] for l in r["lines"]] == ["SGV2_DOOR_OP_1S42_L", "1S_T1_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84", "SGV2_CLUTCH_G.M.D._L", "SGV2_DOOR_TOOLS",
                                              "SGV2_CAR_DOOR_RESTRICTOR", "FS_VISIONPLUS_3D_CAR_DOOR_DET"]  # the door sits where the adaptor was
    assert r["subtotal_delta"] == 1533.28 and [a["code"] for a in r["removed"]] == ["SGV2(1S)_PANEL_ADAPTOR_GAL42_LH"]
    assert r["lines"][1]["unit_price"] == 1797.60 and r["lines"][1]["qty"] == 1 and r["lines"][1]["needs_engineering_review"]
    s1, h1, t1 = totals(q1)
    s2, h2, t2 = totals(r["lines"])
    assert (s1, h1, t1) == (837504, 108876, 946380) and (s2, h2, t2) == (990832, 128808, 1119640)  # exact half-up: +1,732.60 (the legacy display rounded to .61)
    assert t2 - t1 == 173260
    # a second call is identical, and Quote 3 has no alternate here
    assert await derive(RULES, 2, q1, {}, book_price) == r
    r3 = await derive(RULES, 3, q1, {}, book_price)
    assert r3["status"] == "no_valid_option" and r3["reason"].startswith("No third option")


async def test_group_quantity_multiplier_by_value_is_generic():
    rule = {"key": "m", "variant": "2", "order": "1", "title": "m", "rule_ids": "R-1", "action": "add", "source_category": "box", "source_code_regex": r"^BOX-(?P<size>[A-Z])$",
            "target_codes": "LID-{size}", "target_category": "lid", "qty_multiplier": "1", "qty_multiplier_by": "size:S=3 q=5", "no_option_reason": "none"}
    r = await derive([rule], 2, [box("BOX-S", 2)], {}, toy_price)
    assert [(l["code"], l["qty"]) for l in r["lines"]] == [("BOX-S", 2), ("LID-S", 6)]  # S -> x3 (value match is case-insensitive)
    r = await derive([{**rule, "qty_multiplier_by": "size:Z=9"}], 2, [box("BOX-S", 2)], {}, toy_price)
    assert r["lines"][1]["qty"] == 2  # a value that is not listed keeps qty_multiplier
    r = await derive([{**rule, "qty_multiplier_by": ""}], 2, [box("BOX-S", 2)], {}, toy_price)
    assert r["lines"][1]["qty"] == 2


async def test_2t_doors_get_two_physical_panels_per_car_door_side_and_the_detector_branch_applies_too():
    q1 = [fline("SGV2_DOOR_OP_2T48_R", "door_operator", 2), fline("SGV2_CLUTCH_OTIS_R", "clutch", 2), fline("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function", 2),
          fline("SGV2(2T)_PANEL_ADAPTOR_GAL48_RH", "panel_adaptor", 2)]
    r = await derive(RULES, 2, q1, {}, book_price)
    assert [a["key"] for a in r["applied"]] == ["universal_car_doors", "formula_3d_detector"] and r["skipped"] == []  # I-004 is closed: 2C/2T doors are offered too
    panels = [l for l in r["lines"] if l["category"] == "car_door_panel"]
    assert [(l["code"], l["qty"], l["unit_price"]) for l in panels] == [("2T_UNIVERSAL_CAR_DOOR_PANEL - 48 X 84 (2-DOOR/SET)", 4, 2161.60)]  # 2 car door sides x 2 physical panels
    assert [l["code"] for l in r["removed"]] == ["SGV2(2T)_PANEL_ADAPTOR_GAL48_RH"]
    assert [(l["code"], l["qty"]) for l in r["lines"]][-1] == ("FS_VISIONPLUS_3D_CAR_DOOR_DET", 2)
    # the customer says detection is not FTL's scope: nothing applies
    r = await derive(RULES, 2, q1, {"detection_not_required_from_ftl": True}, book_price)
    assert [a["key"] for a in r["applied"]] == ["universal_car_doors"]  # only the detector branch is switched off
    r = await derive(RULES, 2, q1, {"detection_not_required_from_ftl": True, "rfq_replaces_doors": True}, book_price)
    assert [a["key"] for a in r["applied"]] == ["universal_car_doors"]  # the RFQ asking for new doors still gets them in Quote 2 (DOOR-OPT-001)


async def test_quote_2_always_offers_new_doors_and_quote_3_never_repeats_them():
    q1 = [fline("SGV2_DOOR_OP_1S36_L", "door_operator"), fline("SGV2(1S)_PANEL_ADAPTOR_GAL36_LH", "panel_adaptor"), fline("FS_VISIONPLUS_3D_CAR_DOOR_DET", "door_protective_device")]
    for fact in ("rfq_replaces_doors", "rfq_prices_doors_as_alternate", "car_door_statement_contradictory"):
        r = await derive(RULES, 2, q1, {fact: True}, book_price)
        assert r["status"] == "generated", fact
        assert [l["category"] for l in r["lines"]] == ["door_operator", "car_door_panel", "door_protective_device"], fact
    r3 = await derive(RULES, 3, q1, {"rfq_prices_doors_as_alternate": True}, book_price)
    assert r3["status"] == "no_valid_option" and "already Quote 2" in r3["reason"]  # never a copy of Quote 2


async def test_a_retained_door_clutch_with_no_adaptor_still_gets_new_doors_in_quote_2():
    q1 = [fline("SGV2_DOOR_OP_1S42_L", "door_operator"), fline("SGV2_CLUTCH_G.M.D._L", "clutch"), fline("FS_VISIONPLUS_3D_CAR_DOOR_DET", "door_protective_device")]
    r = await derive(RULES, 2, q1, {}, book_price)
    assert r["status"] == "generated" and r["removed"] == []
    assert [l["category"] for l in r["lines"]] == ["door_operator", "car_door_panel", "clutch", "door_protective_device"]


# ------------------------------------------------------------------ the registered tool
def test_tool_is_registered_and_allowed_in_definitions():
    assert "derive_variant" in IMPLEMENTED


async def test_tool_through_the_registry_reads_the_tenant_tables():
    repo = MemoryRepo()
    rule_rows = [{**r, "variant": r["variant"]} for r in RULES]
    repo.add_table("agent-1", "ftl-recommendations", ["key"], rule_rows)
    repo.add_table("agent-1", "ftl-price-book", ["code"], [
        {"code": c, "category": r["category"], "automation_status": r["automation_status"], "description": r["description"],
         **({"price_cad_cents": int(Decimal(r["price_cad"]) * 100)} if r["price_cad"] != "" else {})} for c, r in BOOK.items()])
    d = definition_from_dict(definition(tools=TOOLS, resources=[{"name": "ftl-recommendations", "kind": "table"}, {"name": "ftl-price-book", "kind": "table"}]))
    ctx = ToolContext(repo=repo, agent_id="agent-1", definition=d, output_schema=d.output.json_schema, tables={"ftl-recommendations": None, "ftl-price-book": None})
    q1 = [fline("SGV2_DOOR_OP_1S42_L", "door_operator"), fline("SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "panel_adaptor")]
    res = await registry_for(TOOLS).execute("derive_variant", json.dumps({"table": "ftl-recommendations", "price_table": "ftl-price-book", "variant": 2, "lines": q1}), ctx)
    assert res.ok and res.content["status"] == "generated" and res.content["subtotal_delta"] == 2828.28  # door swap + the detector Quote 1 does not have
    assert [a["key"] for a in res.content["applied"]] == ["universal_car_doors", "formula_3d_detector"]
    bad = await registry_for(TOOLS).execute("derive_variant", json.dumps({"table": "nope", "price_table": "ftl-price-book", "variant": 2, "lines": q1}), ctx)
    assert not bad.ok


# ------------------------------------------------------------------ evidence for true facts (generic)
async def _evidence_ctx(documents=None, inputs=None):
    repo = MemoryRepo()
    repo.add_table("agent-1", "rules", ["key"], TOY_RULES)
    repo.add_table("agent-1", "prices", ["code"], [{"code": c, "category": r["category"], "automation_status": r["status"], "description": r["description"],
                                                 **({"price_cad_cents": r["price_cents"]} if "price_cents" in r else {})} for c, r in TOY_PRICES.items()])
    d = definition_from_dict(definition(tools=TOOLS, resources=[{"name": "rules", "kind": "table"}, {"name": "prices", "kind": "table"}]))
    return ToolContext(repo=repo, agent_id="agent-1", definition=d, output_schema=d.output.json_schema, tables={"rules": None, "prices": None},
                       documents=documents or {}, inputs=inputs or {})


async def _call(ctx, **args):
    return await registry_for(TOOLS).execute("derive_variant", json.dumps({"table": "rules", "price_table": "prices", "variant": 2, "lines": [box()], **args}), ctx)


async def test_true_facts_need_evidence_that_is_really_in_the_source():
    docs = {"form-1": {"name": "form.pdf", "pages": [{"page": 2, "text": "Door protection [Config #1] = None (selected)\nPanel: retain existing"}]}}
    ctx = await _evidence_ctx(docs, {"email": {"subject": "Quote", "body": "No lids wanted, thanks."}, "steps": {"qualify": {"output": {"flags": ["ok"]}}}})
    r = await _call(ctx, facts={"no_lids": True})
    assert not r.ok and "no_lids: no evidence" in r.error  # a true fact without evidence is refused
    r = await _call(ctx, facts={"no_lids": True}, evidence={"no_lids": {"doc_id": "email", "quote": "Lids are fine"}})
    assert not r.ok and "does not appear" in r.error  # an invented quote is refused
    r = await _call(ctx, facts={"no_lids": True}, evidence={"no_lids": {"doc_id": "nope", "quote": "No lids wanted"}})
    assert not r.ok and "unknown source" in r.error
    r = await _call(ctx, facts={"no_lids": True}, evidence={"no_lids": {"doc_id": "email", "page": None, "quote": "No lids wanted"}})
    assert r.ok and r.content["facts"] == {"no_lids": True} and r.content["evidence"]["no_lids"]["doc_id"] == "email"  # echoed
    assert [a["key"] for a in r.content["applied"]] == ["tags"]  # and the fact then blocks the lid rule
    r = await _call(ctx, facts={"no_lids": True}, evidence={"no_lids": {"doc_id": "form-1", "page": 2, "quote": "panel retain existing"}})
    assert r.ok  # case, punctuation and spacing do not matter; a prepared document is a source
    r = await _call(ctx, facts={"no_lids": True}, evidence={"no_lids": {"doc_id": "steps.qualify", "quote": "flags ok"}})
    assert r.ok  # a dotted input path is a source
    r = await _call(ctx, facts={"no_lids": False})
    assert r.ok and r.content["facts"] == {} and r.content["evidence"] == {}  # false or absent facts need none
    r = await _call(ctx, facts={"no_lids": True}, require_evidence=False)
    assert r.ok  # tables whose facts are not read from documents
