"""FTL Quote (Phase 3, P3-DEF): the directory-form definition, the output contract and the first validator set (V1).

Runs the shipped validators and the computed fields through the REAL CEL engine with a synthetic price book and freight table (no FTL data)."""
import copy
import json
import re
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any, Optional

import pytest

pytest.importorskip("cel_expr_python")

import jsonschema  # noqa: E402

from app.agent_builder.builtin import BUILTIN_DIR, builtin_definition, builtin_definition_dict, builtin_definition_text, builtin_path  # noqa: E402
from app.agent_builder.builtin.directory import DirectoryDefinitionError, load_directory_dict  # noqa: E402
from app.agent_builder.contracts import ValidationContext  # noqa: E402
from app.agent_builder.definition import definition_from_dict, load_definition  # noqa: E402
from app.agent_builder.run_facts import RunFacts  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from app.agent_builder.validators.schema_info import strip_computed_schema  # noqa: E402

REPO = Path(__file__).resolve().parents[4]
TABLES = {"ftl-price-book", "ftl-freight", "ftl-recommendations"}
RULE_IDS = {"QUAL-001", "RT-014", "DOOR-004", "DOOR-005", "DOOR-006", "DET-001", "QUOTE-002", "QUOTE-003"}
# synthetic rows as the table import produces them: price_cad_cents next to price_cad, category, automation_status (no price = no price_cad_cents)
BOOK = {
    "SGV2_DOOR_OP_1S42_L": (150000, "door_operator", "ACTIVE"), "SGV2_CLUTCH_OTIS_L": (40000, "clutch", "CONDITIONAL"),
    "SGV2(1S)_PANEL_ADAPTOR_GAL42_LH": (26432, "panel_adaptor", "CONDITIONAL"), "SGV2_DOOR_TOOLS": (69850, "door_tools", "CONDITIONAL"),
    "SGV2_CAR_DOOR_RESTRICTOR": (0, "other", "REQUIRED COMPANION"), "WG_OL35_GOVERNOR_RC": (210000, "governor", "CONDITIONAL"),
    "WG_OL35_TENSION_SHEAVE_SWINGARM": (184900, "governor", "REQUIRED COMPANION"), "TBD_OL100_TENSION_ASSEMBLY": (295000, "governor", "HOLD"),
    "WS_CSGB_CAR_SAFETIES": (400000, "car_safety", "HOLD"), "WRG_MOTION_GEAR150HD": (None, "roller_guide", "HOLD"),
    "WRG_MOTION_GEAR150": (78500, "roller_guide", "CONDITIONAL"), "1S_T1_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84": (179760, "car_door_panel", "CONDITIONAL"),
    "2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)": (170520, "car_door_panel", "REVIEW"), "SGV2_DOOR_OP_2C42_L": (160000, "door_operator", "ACTIVE"),
    "FS_VISIONPLUS_3D_CAR_DOOR_DET": (95000, "door_protective_device", "CONDITIONAL"),
    "AMD_HANGER_CLUTCH - 2C_42-LH": (397600, "clutch", "REVIEW"), "SGV2_CLUTCH_G.M.D._L": (116194, "clutch", "CONDITIONAL"),
}
FREIGHT = {"mississauga": 37500, "guelph": 45000}


def definition():
    return builtin_definition("ftl-quote")


class Harness:
    def __init__(self):
        self.d = definition()
        self.v = CelValidator(self.d)

        async def lookup(table, key):
            if table == "ftl-freight":
                return {"revision": 1, "row": {"place": key, "rate_cad_cents": FREIGHT[key]}} if key in FREIGHT else None
            if key not in BOOK:
                return None
            cents_, cat, status = BOOK[key]
            row = {"code": key, "category": cat, "automation_status": status}
            if cents_ is not None:
                row["price_cad_cents"] = cents_
            return {"revision": 1, "row": row}

        self.ctx = ValidationContext(agent=self.d.agent, lookup=lookup, rule_ids=frozenset(RULE_IDS), tables=frozenset(TABLES))

    async def finalized(self, out):
        return (await self.v.finalize(copy.deepcopy(out), self.ctx)).output

    async def errors(self, out):
        return sorted({i.id for i in await self.v.validate(copy.deepcopy(out), self.ctx) if i.severity == "error"})


# ------------------------------------------------------------------ fixtures
def cents(x: float) -> int:
    return int(Decimal(str(x)) * 100)


def line(code: str, category: str, qty: int = 1, price: Optional[float] = None, desc: str = "", **over: Any) -> dict[str, Any]:
    price = BOOK[code][0] / 100 if price is None else price
    out = {"line_no": 1, "code": code, "description": desc or code, "qty": qty, "unit_price": price, "discount": 0, "line_total": qty * price, "category": category,
           "needs_engineering_review": False, "note": "", "rule_ids": [],
           "trace": {"source_quote": "New door operator, car 1", "doc_id": "email-att1", "page": 2, "why": "RFQ scope calls for it", "quantity_source": "1 per operator"}}
    out.update(over)
    return out


def totals(lines: list, freight: float = 0) -> dict[str, Any]:
    sub = sum(cents(l["qty"] * l["unit_price"]) for l in lines)
    hst = int((Decimal(sub + cents(freight)) * 13 / 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return {"freight": freight, "subtotal": sub / 100, "discount": 0, "hst": hst / 100, "total": (sub + cents(freight) + hst) / 100}


def quote(variant: int = 1, lines: Optional[list] = None, freight: float = 0, **over: Any) -> dict[str, Any]:
    if lines is None:
        return {"variant": variant, "status": "no_valid_option", "reason": "No approved FTL rule applies to this RFQ.", "rule_ids": [], "lines": [],
                "freight": 0, "subtotal": 0, "discount": 0, "hst": 0, "total": 0, "remarks": "", "order_number": ""}
    for i, l in enumerate(lines, 1):
        l["line_no"] = i
    q = {"variant": variant, "status": "generated", "reason": "Customer specification", "rule_ids": [], "lines": lines, "remarks": "Confirm door hand before release",
         "order_number": "", **totals(lines, freight)}
    q.update(over)
    return q


def NO_COMPARE():
    return [{"variant": v, "total_delta": 0, "added": [], "removed": [], "changed": [], "summary": "No valid option."} for v in (2, 3)]


def valid_output() -> dict[str, Any]:
    lines = [line("SGV2_DOOR_OP_1S42_L", "door_operator"), line("SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "panel_adaptor", needs_engineering_review=True, note="DEFAULT adaptor per FTL: existing OEM not stated, GAL assumed"), line("SGV2_CLUTCH_OTIS_L", "clutch"),
             line("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function", desc="SGV2 Car Door Restriction Function - Included"),
             line("SGV2_DOOR_TOOLS", "door_tools")]
    q1 = quote(1, lines, freight=375)
    out = {
        "outcome": "QUOTED", "quotes": [q1, quote(2), quote(3)], "quote_1_total": q1["total"], "estimate_number": "", "ship_to_place": "mississauga",
        "header": {"company_name": "Example Elevator Co", "contact": "Pat Example", "email": "pat@example.com", "phone": "416-555-0100", "date": "2026-11-01",
                   "billing_address": "", "shipping_address": "10 Example Street, Toronto", "invoice_type": "", "payment_terms": ""},
        "unit_groups": [{"name": "all units", "result": "quoted", "door_sides": 1, "page": 1, "reason": "The request covers it."}],
        "hold_items": [{"item": "Car safeties", "reason": "Never auto-quoted", "rule_ids": ["RT-014"], "level": "HOLD", "needed": "Speed, load, rail type, Fmax, linkage"},
                       {"item": "Car doors - default adaptor priced", "reason": "Existing OEM not stated", "rule_ids": ["DOOR-006"], "level": "REVIEW", "needed": "Confirm the existing car-door OEM"}],
        "estimator_alignment": {"aligned": True, "items": [
            {"item": "New door operator", "category": "door_operator", "result": "quoted", "reason": "", "rule_ids": []},
            {"item": "Car safeties", "category": "car_safety", "result": "held", "reason": "Technical review required", "rule_ids": ["RT-014"]}]},
        "release_status": "HOLD", "release_reasons": ["Car safeties - Never auto-quoted"], "assumptions": [], "compare": NO_COMPARE(), "rulebook_version": "v1.1", "price_basis": "price book 2026-09", "car_door_decision": "default_adaptor",
        "internal_notes": "Hand not stated: LH used for all.", "warnings": [], "confidence": 0.8, "ai_insight": "Quote 1 total ready; safeties held for review.",
        "project_name": "10 Example Street",
    }
    with_q2(out)
    return out


# ------------------------------------------------------------------ definition and contract
def test_definition_loads_as_a_directory_and_matches_the_contract():
    d = definition()
    assert builtin_path("ftl-quote").is_dir() and d.agent == "ftl-quote" and d.kind == "generate" and d.model.source == "tenant_default"
    assert [r.name for r in d.rulebooks] == ["ftl-overrides", "ftl-rulebook"]  # ORDER = precedence, as in Qualify
    assert {r.name for r in d.resources} == TABLES
    assert d.inputs.fields == ["email", "steps.qualify"]
    from app.agent_builder.tools import IMPLEMENTED

    assert set(d.tools) <= IMPLEMENTED and {"submit_output", "lookup", "lookup_many", "search_table"} <= set(d.tools) and "search_memory" not in d.tools
    contract = json.loads((REPO / "contracts/agent-builder/quote/output.schema.json").read_text())
    assert contract == d.output.json_schema  # the contract file and the shipped schema are one document
    assert d.display.headline_amount_field == "quote_1_total" and d.display.reference_field == "estimate_number"
    assert d.output.routing.map == {"QUOTED": "QUOTED", "NEEDS_REVIEW": "NEEDS_REVIEW", "NO_QUOTE": "NO_QUOTE"}


def test_output_schema_is_the_frozen_contract():
    s = definition().output.json_schema
    jsonschema.Draft202012Validator.check_schema(s)
    top = set(s["properties"])
    assert {"outcome", "quotes", "quote_1_total", "estimate_number", "ship_to_place", "header", "hold_items", "estimator_alignment", "release_status", "rulebook_version",
            "price_basis", "car_door_decision", "internal_notes", "warnings", "confidence", "assumptions", "release_reasons", "compare"} <= top
    q = s["properties"]["quotes"]
    assert q["minItems"] == q["maxItems"] == 3
    assert set(q["items"]["properties"]) == {"variant", "status", "reason", "rule_ids", "lines", "freight", "subtotal", "discount", "hst", "total", "remarks", "order_number"}
    assert q["items"]["properties"]["status"]["enum"] == ["generated", "no_valid_option", "alternate_manual"]
    assert set(q["items"]["properties"]["lines"]["items"]["properties"]) == {"line_no", "code", "description", "qty", "unit_price", "discount", "line_total", "category", "needs_engineering_review", "note", "rule_ids", "trace"}
    assert s["properties"]["outcome"]["enum"] == ["QUOTED", "NEEDS_REVIEW", "NO_QUOTE"]
    assert s["properties"]["release_status"]["enum"] == ["CLEAR", "REVIEW", "HOLD"]
    assert set(s["properties"]["header"]["properties"]) == {"company_name", "contact", "email", "phone", "date", "billing_address", "shipping_address", "invoice_type", "payment_terms"}
    assert "car_safety" not in q["items"]["properties"]["lines"]["items"]["properties"]["category"]["enum"]  # safeties are never lines
    qp = q["items"]["properties"]
    assert all(qp[k].get("computed") for k in ("freight", "subtotal", "hst", "total")) and qp["lines"]["items"]["properties"]["line_total"].get("computed")
    assert s["properties"]["quote_1_total"]["computed"] and s["properties"]["release_status"]["computed"]
    cats = qp["lines"]["items"]["properties"]["category"]["enum"]
    assert {"door_protective_device", "door_tools", "restriction_function", "governor_tension"} <= set(cats) and "detector" not in cats


def test_valid_output_fits_the_schema_and_the_empty_variants_do_too():
    jsonschema.validate(valid_output(), definition().output.json_schema)
    only_held = valid_output()
    only_held["outcome"] = "NO_QUOTE"
    only_held["quotes"] = [quote(1), quote(2), quote(3)]
    jsonschema.validate(only_held, definition().output.json_schema)


def test_text_is_generic_and_the_prompt_is_bounded():
    from app.agent_builder.runner.prompt import build_system_prompt

    d = definition()
    prompt = build_system_prompt(d, {}, {}, d.output.json_schema)
    assert len(prompt) < 52_000  # about 7.5k tokens (was 50k before the 2026-11-20 owner rules: substitution, per-physical panels, remarks); the output schema is about half of it
    assert sum(len(s.body) for s in d.skills if s.mode == "always") < 23_000  # (was 20k before the 2026-11-20 owner rules, 22k before the 2026-12-14 width and clutch rules) the core skills arrive in the first prompt: no round trip per load_skill
    text = " ".join([d.instructions, *[s.body for s in d.skills], *[r.body for r in d.rules]])
    for needle in ("Telegram", "Hurontario", "Bloor", "Lorne", "EST-26", "SO-26", "search_pricelist", "submit_quote", "_enforce"):
        assert needle not in text, needle
    assert {r.mode for r in d.rules} == {"example"} and len(d.rules) == 9
    core = {"price-book-and-codes", "output-fields", "door-package", "flag-dont-hold", "variants", "panel-pricing", "survey-form", "door-configuration"}
    assert core == {s.name for s in d.skills if s.mode == "always"}
    required = [k for k in d.output.json_schema["required"] if "computed" not in d.output.json_schema["properties"][k]]
    shape = next(s.body for s in d.skills if s.name == "output-fields")
    assert all(f"`{k}`" in shape for k in required), [k for k in required if f"`{k}`" not in shape]  # the shape checklist lists every key the model must send
    assert "load_skill" in d.tools and "search_memory" not in text
    # The prior-estimate override (owner decision, FTL confirmation pending) is stated once, cited by id, and the survey skill no longer holds a whole package.
    flag = next(s.body for s in d.skills if s.name == "flag-dont-hold")
    assert "HIST-001" in flag and "GOV-003" in flag and "unconfirmed" in flag and "CURRENT price-book price" in flag and "HIST-001" in d.instructions
    survey = next(s.body for s in d.skills if s.name == "survey-form")
    assert "price no door package at all" not in survey and "flagged question" in survey


def test_directory_loader_is_stable_and_rejects_duplicates(tmp_path):
    a = builtin_definition_dict("ftl-quote")
    b = load_directory_dict(BUILTIN_DIR / "ftl-quote")
    assert a == b
    assert load_definition(builtin_definition_text("ftl-quote")).to_dict() == definition().to_dict()  # the text the import recipe will store
    ids = [v["id"] for v in a["validators"]]
    assert len(ids) == len(set(ids)) and all(re.match(r"^Q[1-7]-[A-Z0-9-]+$", i) for i in ids)
    # a duplicate validator id across two files is refused
    d = tmp_path / "x"
    (d / "validators").mkdir(parents=True)
    (d / "agent.yaml").write_text("agent: x\n")
    (d / "instructions.md").write_text("hello")
    for n in ("a", "b"):
        (d / "validators" / f"{n}.yaml").write_text("validators:\n- id: DUP\n  expect: 'true'\n")
    with pytest.raises(DirectoryDefinitionError):
        load_directory_dict(d)


def test_static_publish_check():
    assert [str(i) for i in check_definition_validators(definition(), known_rule_ids=RULE_IDS, known_tables=TABLES)] == []


# ------------------------------------------------------------------ validators
V = Harness()


async def test_valid_output_passes_every_validator_and_computed_fields_agree():
    out = valid_output()
    assert await V.errors(out) == []
    done = await V.finalized(out)
    assert done["quote_1_total"] == out["quotes"][0]["total"] and done["release_status"] == "HOLD"
    done["hold_items"] = []
    assert (await V.finalized(done))["release_status"] == "REVIEW"  # a flagged Quote 1 line (the default adaptor) cannot auto-release
    for l in done["quotes"][0]["lines"]:
        l["needs_engineering_review"] = False
    assert (await V.finalized(done))["release_status"] == "REVIEW"  # default adaptor: the platform puts the flag and DOOR-006 item back
    done["car_door_decision"] = "panel_adaptor"
    assert (await V.finalized(done))["release_status"] == "CLEAR"
    fin = await V.finalized(out)
    assert fin["release_reasons"] == ["Car safeties - Never auto-quoted", "Car doors - default adaptor priced - Existing OEM not stated",
                                      "Line SGV2(1S)_PANEL_ADAPTOR_GAL42_LH cannot auto-release."]
    done["hold_items"] = [{**out["hold_items"][0], "level": "REVIEW"}]
    assert (await V.finalized(done))["release_status"] == "REVIEW"


@pytest.mark.parametrize("sent", [None, True, False])
async def test_aligned_is_set_by_the_platform_from_the_alignment_items(sent):
    # The model kept getting this flag wrong (Q1-ALIGNED-FLAG used up the repairs): it is computed, whatever the model sends.
    s = definition().output.json_schema["properties"]["estimator_alignment"]
    assert s["properties"]["aligned"].get("computed") and "aligned" not in s["required"]
    out = valid_output()
    if sent is None:
        del out["estimator_alignment"]["aligned"]
    else:
        out["estimator_alignment"]["aligned"] = sent
    done = await V.finalized(out)
    assert done["estimator_alignment"]["aligned"] is True  # one item quoted, one held: none dropped
    assert "Q1-ALIGNED-FLAG" not in await V.errors(done)

    out["estimator_alignment"]["items"][1].update(result="dropped")
    done = await V.finalized(out)
    assert done["estimator_alignment"]["aligned"] is False
    assert "Q1-ALIGNED-FLAG" not in await V.errors(done)


async def test_default_adaptor_flag_note_and_hold_are_added_by_the_platform():
    """DOOR-006: with car_door_decision default_adaptor the platform flags every panel adaptor line, writes the DEFAULT note on an
    empty one and adds the REVIEW hold item, so Q5-DEFAULT-ADAPTOR and Q5-FLAG-NOTE never cost a repair. It only adds."""
    s = definition().output.json_schema["properties"]
    ln = s["quotes"]["items"]["properties"]["lines"]["items"]
    assert {"needs_engineering_review", "note"} <= set(ln["required"]) and "hold_items" in definition().output.json_schema["required"]  # model input, adjusted
    contract = strip_computed_schema(definition().output.json_schema)["properties"]
    assert "hold_items" in contract and "needs_engineering_review" in contract["quotes"]["items"]["properties"]["lines"]["items"]["properties"]

    out = valid_output()
    adaptor = out["quotes"][0]["lines"][1]
    adaptor.update(needs_engineering_review=False, note="")
    out["hold_items"] = [h for h in out["hold_items"] if "DOOR-006" not in h["rule_ids"]]
    assert {"Q5-DEFAULT-ADAPTOR"} <= set(await V.errors(out))  # the check itself still catches it
    done = await V.finalized(out)
    a = done["quotes"][0]["lines"][1]
    assert a["needs_engineering_review"] is True and a["note"].startswith("DEFAULT adaptor per FTL")
    added = [h for h in done["hold_items"] if "DOOR-006" in h["rule_ids"]]
    assert len(added) == 1 and added[0]["level"] == "REVIEW" and added[0]["needed"]
    assert await V.errors(done) == []
    assert any(r.startswith("Car doors - default adaptor priced") for r in done["release_reasons"])
    assert [l["needs_engineering_review"] for l in done["quotes"][0]["lines"] if l["category"] != "panel_adaptor"] == [False] * 4

    again = await V.finalized(done)  # nothing is added twice
    assert again["hold_items"] == done["hold_items"]
    mine = await V.finalized(valid_output())  # the model's own note and hold item are kept
    assert mine["quotes"][0]["lines"][1]["note"] == valid_output()["quotes"][0]["lines"][1]["note"]
    assert mine["hold_items"] == valid_output()["hold_items"]

    flagged = valid_output()
    flagged["quotes"][0]["lines"][2].update(needs_engineering_review=True, note="Hand not stated")
    assert (await V.finalized(flagged))["quotes"][0]["lines"][2]["needs_engineering_review"] is True  # another flag stays


async def test_no_adaptor_additions_when_the_decision_is_not_default_adaptor():
    out = valid_output()
    out["car_door_decision"] = "panel_adaptor"
    out["quotes"][0]["lines"][1].update(needs_engineering_review=False, note="")
    out["hold_items"] = out["hold_items"][:1]
    done = await V.finalized(out)
    assert done["quotes"][0]["lines"][1]["needs_engineering_review"] is False and done["quotes"][0]["lines"][1]["note"] == ""
    assert done["hold_items"] == out["hold_items"]


async def test_nested_computed_fields_replace_the_models_figures():
    out = valid_output()
    q = out["quotes"][0]
    q["lines"][0]["line_total"], q["subtotal"], q["hst"], q["total"], q["freight"] = 1.0, 1.0, 1.0, 1.0, 450  # all wrong on purpose
    out["quote_1_total"] = 1.0
    done = await V.finalized(out)
    expect = valid_output()["quotes"][0]
    assert done["quotes"][0] == expect  # line totals, freight 375 (one package, mississauga), subtotal, HST half up, total
    assert done["quote_1_total"] == expect["total"]
    assert done["quotes"][2]["subtotal"] == 0 and done["quotes"][2]["freight"] == 0 and done["quotes"][2]["total"] == 0  # an empty variant
    assert await V.errors(done) == []


async def test_freight_is_zero_beyond_one_package_or_for_an_unknown_place():
    out = valid_output()
    out["quotes"][0]["lines"] += [line("WG_OL35_GOVERNOR_RC", "governor"), line("WG_OL35_TENSION_SHEAVE_SWINGARM", "governor_tension")]
    assert (await V.finalized(out))["quotes"][0]["freight"] == 0
    out = valid_output()
    out["ship_to_place"] = "guelph"
    assert (await V.finalized(out))["quotes"][0]["freight"] == 450
    out["ship_to_place"] = "calgary"  # not in the table: manual review
    assert (await V.finalized(out))["quotes"][0]["freight"] == 0


def _set(path, value):
    def mut(o):
        cur = o
        for p in path[:-1]:
            cur = cur[p]
        cur[path[-1]] = value
    return mut


def _replace_lines(lines, freight=375, rules0=None, **top):
    def mut(o):
        o["quotes"][0] = quote(1, copy.deepcopy(lines), freight=freight)  # a copy: the shared BASE lines are never mutated by a case
        if rules0:  # rule ids cited on the lines other than the restriction line
            for l in o["quotes"][0]["lines"]:
                if l["category"] != "restriction_function":
                    l["rule_ids"] = list(rules0)
        o["quote_1_total"] = o["quotes"][0]["total"]
        o.update(top)
        if any(l["category"] == "door_operator" for l in o["quotes"][0]["lines"]) and not any(l["category"] == "car_door_panel" for l in o["quotes"][0]["lines"]):
            with_q2(o)
        else:
            o["quotes"][1], o["compare"] = quote(2), NO_COMPARE()
    return mut


def with_q2(o):
    """Quote 2 = Quote 1 with new universal car doors in place of the adaptor (DOOR-005, DOOR-OPT-001), plus its compare entry."""
    q1 = o["quotes"][0]
    op = next(l for l in q1["lines"] if l["category"] == "door_operator")
    two = "_2C" in op["code"]
    code = "2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)" if two else "1S_T1_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84"
    panel = line(code, "car_door_panel", qty=op["qty"] * (2 if two else 1), needs_engineering_review=True, note="Height 84 in and finish #4 brushed assumed; confirm")
    adaptor = next((l for l in q1["lines"] if l["category"] == "panel_adaptor"), None)
    lines = [copy.deepcopy(panel) if l is adaptor else copy.deepcopy(l) for l in q1["lines"]]
    if adaptor is None:
        lines.insert(q1["lines"].index(op) + 1, copy.deepcopy(panel))
    o["quotes"][1] = quote(2, lines, freight=q1["freight"], rule_ids=["QUOTE-002", "DOOR-005"], reason="Quote 1 plus universal car doors")
    view = lambda l: {"code": l["code"], "description": l["description"], "qty": l["qty"], "unit_price": l["unit_price"]}  # noqa: E731
    o["compare"][0] = {"variant": 2, "total_delta": o["quotes"][1]["total"] - q1["total"], "added": [view(panel)], "removed": [view(adaptor)] if adaptor else [],
                       "changed": [{"what": "Car door", "from": "existing door", "to": "universal car door"}], "summary": "Universal car doors instead of the existing ones"}


def _after_q2(*muts):
    def mut(o):
        with_q2(o)
        for m in muts:
            m(o)
    return mut


def _q2_lines(f):
    def mut(o):
        f(o["quotes"][1]["lines"])
    return mut


BASE = valid_output()["quotes"][0]["lines"]
RESTRICTOR = BASE[3]
TWO_C_BASE = [line("SGV2_DOOR_OP_2C42_L", "door_operator", qty=1), line("SGV2_CLUTCH_G.M.D._L", "clutch", qty=1),
              line("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function", qty=1, desc="SGV2 Car Door Restriction Function - Included"), BASE[4]]
TENSION = lambda: line("WG_OL35_TENSION_SHEAVE_SWINGARM", "governor_tension")  # noqa: E731
GOV = lambda: line("WG_OL35_GOVERNOR_RC", "governor")  # noqa: E731
CASES = {  # validator id -> (mutation of the valid output, [ids that must fail])
    "Q1-VARIANTS": (lambda o: o["quotes"].reverse(), ["Q1-VARIANTS"]),
    "Q1-UNUSED-EMPTY": (_set(["quotes", 2, "freight"], 375), ["Q1-UNUSED-EMPTY"]),
    "Q1-GENERATED-HAS-LINES": (lambda o: o["quotes"][2].update(status="generated"), ["Q1-GENERATED-HAS-LINES", "Q1-VARIANT-RULES"]),
    "Q1-OUTCOME": (_set(["outcome"], "NO_QUOTE"), ["Q1-OUTCOME"]),
    "Q1-VARIANT-RULES": (lambda o: o["quotes"][1].update(quote(2, [line("SGV2_DOOR_TOOLS", "door_tools")], rule_ids=[])), ["Q1-VARIANT-RULES"]),
    "Q1-HEADER-AMOUNT": (_set(["quote_1_total"], 1.0), ["Q1-HEADER-AMOUNT"]),
    "Q1-CODE-KNOWN": (_replace_lines(BASE + [{**line("SGV2_DOOR_TOOLS", "other", price=12.0), "code": "NOT_IN_THE_BOOK"}]), ["Q1-CODE-KNOWN"]),
    "Q1-PRICED": (_replace_lines(BASE + [line("WRG_MOTION_GEAR150HD", "roller_guide", qty=4, price=900.0)]), ["Q1-PRICED"]),
    "Q1-PRICE": (_replace_lines([line("SGV2_DOOR_OP_1S42_L", "door_operator", price=1400.0), *BASE[1:]]), ["Q1-PRICE"]),
    "Q1-CODE-NOT-HELD": (_replace_lines(BASE + [line("TBD_OL100_TENSION_ASSEMBLY", "governor")]), ["Q1-CODE-NOT-HELD"]),
    "Q1-CATEGORY": (_replace_lines([BASE[0], BASE[1], line("SGV2_CLUTCH_OTIS_L", "door_operator"), RESTRICTOR, BASE[4]]), ["Q1-CATEGORY"]),
    "Q1-NO-DISCOUNT": (lambda o: o["quotes"][0]["lines"][0].update(discount=50), ["Q1-NO-DISCOUNT"]),
    "Q1-NO-FREE-LINES": (_replace_lines(BASE + [line("SGV2_DOOR_TOOLS", "door_tools", price=0)]), ["Q1-NO-FREE-LINES", "Q1-PRICE"]),
    "Q1-NO-DISCOUNT-WORDS": (lambda o: o["quotes"][0]["lines"][1].update(description="Panel adaptor, no charge"), ["Q1-NO-DISCOUNT-WORDS"]),
    "Q1-FREIGHT-SET": (_replace_lines(BASE, freight=300), ["Q1-FREIGHT-SET"]),
    "Q1-FREIGHT-CONTROLLED": (_replace_lines(BASE + [GOV(), TENSION()]), ["Q1-FREIGHT-CONTROLLED"]),
    "Q4-FREIGHT-ZONE": (_set(["ship_to_place"], "guelph"), ["Q4-FREIGHT-ZONE"]),
    "Q4-FREIGHT-UNKNOWN-PLACE": (_replace_lines(BASE, freight=0, ship_to_place=""), ["Q4-FREIGHT-UNKNOWN-PLACE"]),
    "Q1-LINE-TOTAL": (lambda o: o["quotes"][0]["lines"][0].update(line_total=1.0), ["Q1-LINE-TOTAL"]),
    "Q1-SUBTOTAL": (lambda o: o["quotes"][0].update(subtotal=1.0), ["Q1-SUBTOTAL"]),
    "Q1-HST": (lambda o: o["quotes"][0].update(hst=1.0), ["Q1-HST", "Q1-TOTAL"]),
    "Q1-TOTAL": (lambda o: o["quotes"][0].update(total=1.0), ["Q1-TOTAL", "Q1-HEADER-AMOUNT"]),
    "Q1-CLUTCH-PER-OPERATOR": (_replace_lines([BASE[0], BASE[1], RESTRICTOR, BASE[4]]), ["Q1-CLUTCH-PER-OPERATOR"]),
    "Q1-CLUTCH-OWN-CODE": (_replace_lines([BASE[0], BASE[1], line("SGV2_DOOR_OP_1S42_L", "clutch"), RESTRICTOR, BASE[4]]), ["Q1-CLUTCH-OWN-CODE"]),
    "Q1-SAFETY-NEVER-PRICED": (_replace_lines(BASE + [line("WS_CSGB_CAR_SAFETIES", "other")]), ["Q1-SAFETY-NEVER-PRICED"]),
    "Q1-SAFETY-HELD": (_set(["estimator_alignment", "items", 1, "result"], "quoted"), ["Q1-SAFETY-HELD"]),
    "Q1-SAFETY-HOLD-ITEM": (_set(["hold_items"], []), ["Q1-SAFETY-HOLD-ITEM"]),
    "Q1-HOLD-COMPLETE": (_set(["hold_items", 0, "needed"], ""), ["Q1-HOLD-COMPLETE"]),
    "Q1-ALIGNED-FLAG": (_set(["estimator_alignment", "aligned"], False), ["Q1-ALIGNED-FLAG"]),
    "Q1-ALIGNMENT-REASON": (_set(["estimator_alignment", "items", 1, "reason"], ""), ["Q1-ALIGNMENT-REASON"]),
    "Q2-RESTRICTION-PER-OPERATOR": (_replace_lines([BASE[0], BASE[1], BASE[2], BASE[4]]), ["Q2-RESTRICTION-PER-OPERATOR"]),
    "Q2-ONE-PROGRAMMING-TOOL": (_replace_lines(BASE + [line("SGV2_DOOR_TOOLS", "door_tools")]), ["Q2-ONE-PROGRAMMING-TOOL"]),
    "Q2-TOOL-WITH-OPERATOR": (_replace_lines([BASE[4]]), ["Q2-TOOL-WITH-OPERATOR"]),
    "Q2-PANEL-PER-PHYSICAL": (_replace_lines(TWO_C_BASE + [line("2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)", "car_door_panel", qty=1)], freight=0, car_door_decision="universal_doors"), ["Q2-PANEL-PER-PHYSICAL"]),
    "Q5-SUBSTITUTION-HOLD": (_replace_lines([BASE[0], BASE[1], BASE[2], RESTRICTOR, BASE[4]], rules0=["SUBST-001"]), ["Q5-SUBSTITUTION-HOLD"]),
    "Q3-TENSION-PER-GOVERNOR": (_replace_lines(BASE + [GOV()], freight=0), ["Q3-TENSION-PER-GOVERNOR"]),
    "Q3-GUIDE-SETS-OF-4": (_replace_lines(BASE + [line("WRG_MOTION_GEAR150", "roller_guide", qty=6)], freight=0), ["Q3-GUIDE-SETS-OF-4"]),
    "Q5-FLAG-NOTE": (_set(["quotes", 0, "lines", 1, "note"], ""), ["Q5-FLAG-NOTE"]),
    "Q5-TRACE-COMPLETE": (_set(["quotes", 0, "lines", 0, "trace", "why"], ""), ["Q5-TRACE-COMPLETE"]),
    "Q5-DEFAULT-ADAPTOR": (_set(["quotes", 0, "lines", 1, "needs_engineering_review"], False), ["Q5-DEFAULT-ADAPTOR"]),
    "Q5-WHOLE-HOLD-NEEDS-CAUSE": (lambda o: (o.update(outcome="NO_QUOTE"), [h.update(rule_ids=[]) for h in o["hold_items"]]), []),  # severity warn: checked in its own test
    "Q5-Q2-ONLY-APPROVED-CHANGES": (_after_q2(_q2_lines(lambda ls: ls[2].update(qty=2))), ["Q5-Q2-ONLY-APPROVED-CHANGES"]),
    "Q5-Q2-BRANCH-CONDITIONS": (_after_q2(_q2_lines(lambda ls: ls.append(line("SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "panel_adaptor")))), ["Q5-Q2-BRANCH-CONDITIONS"]),
    "Q5-DOOR-OPTIONS": (lambda o: o["quotes"].__setitem__(1, quote(2)), ["Q5-DOOR-OPTIONS"]),
    "Q5-Q2-REAL-DIFFERENCE": (lambda o: o["quotes"].__setitem__(1, quote(2, copy.deepcopy(o["quotes"][0]["lines"]), freight=375, rule_ids=["QUOTE-002"])), ["Q5-Q2-REAL-DIFFERENCE"]),
    "Q5-Q2-CITES-RULE": (_after_q2(_set(["quotes", 1, "rule_ids"], ["DOOR-005"])), ["Q5-Q2-CITES-RULE"]),
    "Q5-Q3-CITES-RULE": (lambda o: o["quotes"].__setitem__(2, quote(3, copy.deepcopy(o["quotes"][0]["lines"]), freight=375, rule_ids=["X-1"])), ["Q5-Q3-CITES-RULE"]),
    "Q5-COMPARE-SHAPE": (lambda o: o["compare"].reverse(), ["Q5-COMPARE-SHAPE"]),
    "Q5-COMPARE-EMPTY-WHEN-NOT-GENERATED": (_set(["compare", 1, "added"], [{"code": "X", "description": "x", "qty": 1, "unit_price": 1.0}]), ["Q5-COMPARE-EMPTY-WHEN-NOT-GENERATED"]),
    "Q5-COMPARE-ADDED": (_after_q2(_set(["compare", 0, "added"], [])), ["Q5-COMPARE-ADDED"]),
    "Q5-COMPARE-REMOVED": (_after_q2(_set(["compare", 0, "removed"], [])), ["Q5-COMPARE-REMOVED"]),
    "Q6-ADAPTOR-PER-OPERATOR": (_replace_lines([BASE[0], BASE[2], RESTRICTOR, BASE[4]]), ["Q6-ADAPTOR-PER-OPERATOR", "Q5-DEFAULT-ADAPTOR"][:1]),
    "Q6-DECISION-MATCHES-LINES": (_set(["car_door_decision"], "universal_doors"), ["Q6-DECISION-MATCHES-LINES"]),
    "Q7-UNITS-LISTED": (_set(["unit_groups"], []), ["Q7-UNITS-LISTED"]),
    "Q7-UNITS-REASON": (_set(["unit_groups", 0, "reason"], ""), ["Q7-UNITS-REASON"]),
    "Q7-UNITS-DOOR-SIDES": (_set(["unit_groups", 0, "door_sides"], 2), ["Q7-UNITS-DOOR-SIDES"]),
    "Q4-NO-TBD": (_set(["header", "company_name"], "TBD"), ["Q4-NO-TBD"]),
    "Q4-REMARKS-STANDARD": (lambda o: o["quotes"][0].update(remarks=""), []),  # severity warn: checked in its own test
}


def test_every_shipped_validator_has_a_negative_case():
    assert set(CASES) | {"Q1-READ-NAMED"} == {v.id for v in definition().validators}


@pytest.mark.parametrize("vid", sorted(CASES))
async def test_validator_fails_its_negative_case(vid):
    if vid == "Q1-READ-NAMED":  # asks what the run has read, so it needs a run
        doc = {"pages": [{"page": 1, "text": "Contents"}, {"page": 2, "text": "Provide new roller guides."}]}
        for read, fails in (({1}, True), ({1, 2}, False)):
            h = Harness()
            h.ctx.run = RunFacts(documents={"spec": doc}, by_reference={"spec"}, pages_read={"spec": read})
            assert (vid in await h.errors(valid_output())) is fails
        return
    mutate, must_fail = CASES[vid]
    out = valid_output()
    mutate(out)
    errs = await V.errors(out)
    if vid in ("Q4-REMARKS-STANDARD",):
        assert vid in {i.id for i in await V.v.validate(out, V.ctx) if i.severity == "warn"}
        return
    if vid == "Q5-WHOLE-HOLD-NEEDS-CAUSE":
        warn = {i.id for i in await V.v.validate(out, V.ctx) if i.severity == "warn"}
        assert vid in warn
        return
    assert vid in errs, (vid, errs)
    assert set(must_fail) <= set(errs), (must_fail, errs)


async def test_the_legal_zero_line_one_s_panels_and_a_governor_with_tension_pass():
    out = valid_output()
    assert any(l["unit_price"] == 0 for l in out["quotes"][0]["lines"])  # the restriction line
    _replace_lines([BASE[0], BASE[2], BASE[3], BASE[4], BASE[1], GOV(), TENSION(), line("WRG_MOTION_GEAR150", "roller_guide", qty=4)], freight=0)(out)
    assert await V.errors(out) == []


async def test_computed_fields_do_not_depend_on_the_key_order_of_the_stored_schema():
    """PostgreSQL JSONB stores object keys sorted by length, not in the written order. The engine orders computed fields by dependency
    (hst and total read item.subtotal / item.freight), so any key order must publish and give the same numbers."""
    def jsonb_order(node):
        if isinstance(node, dict):
            return {k: jsonb_order(v) for k, v in sorted(node.items(), key=lambda kv: (len(kv[0]), kv[0]))}
        if isinstance(node, list):
            return [jsonb_order(v) for v in node]
        return node

    raw = definition().to_dict()
    raw["output"]["json_schema"] = jsonb_order(raw["output"]["json_schema"])
    d = definition_from_dict(raw)
    assert [str(i) for i in check_definition_validators(d, known_rule_ids=RULE_IDS, known_tables=TABLES)] == []
    h = Harness()
    h.d = d
    h.v = CelValidator(d)
    done = await h.finalized(valid_output())
    assert done["quotes"][0] == valid_output()["quotes"][0] and done["quote_1_total"] == valid_output()["quotes"][0]["total"]


async def test_line_no_is_the_one_based_row_in_each_quote():
    out = valid_output()
    out["quotes"][0]["lines"] = out["quotes"][0]["lines"] + [line("SGV2_DOOR_TOOLS", "door_tools")]
    for q in out["quotes"]:
        for l in q["lines"]:
            l["line_no"] = 99  # wrong on purpose; the platform computes it
    done = await V.finalized(out)
    assert [l["line_no"] for l in done["quotes"][0]["lines"]] == list(range(1, len(out["quotes"][0]["lines"]) + 1))
    assert done["quotes"][2]["lines"] == []  # an empty variant has no rows


def test_line_no_is_in_the_schema_as_a_computed_integer_and_in_the_table_columns():
    li = definition().output.json_schema["properties"]["quotes"]["items"]["properties"]["lines"]["items"]
    assert li["properties"]["line_no"] == {"type": "integer", "computed": "index + 1", "description": li["properties"]["line_no"]["description"]}
    assert "line_no" in li["required"] and li["x-display"]["columns"][0]["path"] == "line_no"


async def test_a_valid_quote_2_passes_and_the_compare_total_delta_is_computed():
    out = valid_output()
    with_q2(out)
    out["compare"][0]["total_delta"] = 0.0  # wrong on purpose; computed
    done = await V.finalized(out)
    assert done["compare"][0]["total_delta"] == pytest.approx(out["quotes"][1]["total"] - out["quotes"][0]["total"])
    assert done["compare"][1]["total_delta"] == pytest.approx(-out["quotes"][0]["total"])  # Quote 3 is empty: its total is 0
    assert await V.errors(done) == []


# ------------------------------------------------------------------ manual-quote alignment (owner decisions 2026-11-20): one synthetic case per rule
REMARKS = ("Example Tower retrofit\nHYDRO, Car 1\nDOOR INFO: SSSO (42X84)\nSPEC says replace car door\nFTL/Wittur Survey to be completed once order is confirmed\n"
           "Door handing confirmation per car is required")


def _text(name):
    d = definition()
    parts = {"instructions": d.instructions, **{f"skill:{s.name}": s.body for s in d.skills}, **{f"rule:{r.name}": r.body for r in d.rules}}
    return parts[name]


def _asset_rows(rel):
    import csv

    from app.agent_builder.builtin import ftl_quote_assets_build as G

    with (G.ASSETS / rel).open(newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


def test_quantity_basis_is_the_car_door_side_never_the_landing():
    """Rule 1: operator, clutch, restrictor, detector = car door sides over all cars; landings never multiply; 1 tool per quote."""
    book = {r["rule_id"]: r for r in _asset_rows("ftl-rulebook/Decision Rules.csv")}
    action = book["QTY-002"]["agent_action"]
    assert "CAR DOOR SIDES" in action and "hoistway entrances" in action and "never multiply" in action and "1 per quote" in action
    assert "confirmed openings" not in action  # the wording that was read as landings
    req = next(r for r in _asset_rows("ftl-rulebook/Required Inputs.csv") if r["field"] == "Entrance ID (Front/Rear)")
    assert "opening count" not in req["agent_behaviour"] and "car door sides" in req["agent_behaviour"] and "landing" in req["agent_behaviour"]
    for name in ("skill:quantities", "skill:door-package", "instructions", "rule:example-counting-bases"):
        t = _text(name)
        assert "car door side" in t.lower() and ("landing" in t.lower()), name
    assert "hoistway" in _text("skill:quantities") and "1 per QUOTE" in _text("skill:quantities")


async def test_one_car_six_landings_front_only_is_one_set_and_a_second_set_is_not_a_clutch_per_landing():
    one = [line("SGV2_DOOR_OP_2C42_L", "door_operator", qty=1), line("SGV2_CLUTCH_G.M.D._L", "clutch", qty=1), RESTRICTOR | {"qty": 1}, BASE[4]]
    out = valid_output()
    _replace_lines(one, freight=0, car_door_decision="not_applicable")(out)
    out["quotes"][0]["remarks"] = REMARKS
    assert await V.errors(out) == []
    wrong = valid_output()  # 6 clutches for 1 operator = landings counted: the per-operator checks catch it
    _replace_lines([one[0], line("SGV2_CLUTCH_G.M.D._L", "clutch", qty=6), one[2], one[3]], freight=0, car_door_decision="not_applicable")(wrong)
    assert "Q1-CLUTCH-PER-OPERATOR" in await V.errors(wrong)


async def test_substitute_kit_for_a_named_competitor_operator_is_flagged_with_one_review_hold():
    """Rule 2 (SUBST-001): the kit is quoted flagged + a REVIEW 'substitution approval' item; no flag or no item is refused."""
    flagged = dict(needs_engineering_review=True, note="Specification names another maker's operator; Wittur SGV2 kit quoted as substitute, approval pending", rule_ids=["SUBST-001"])
    lines = [line("SGV2_DOOR_OP_2C42_L", "door_operator", **flagged), line("SGV2_CLUTCH_G.M.D._L", "clutch", **flagged),
             line("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function", desc="SGV2 Car Door Restriction Function - Included"), line("SGV2_DOOR_TOOLS", "door_tools", **flagged)]
    out = valid_output()
    _replace_lines(lines, freight=0, car_door_decision="not_applicable")(out)
    out["hold_items"].append({"item": "Substitution approval", "reason": "Specification names another maker's operator", "rule_ids": ["SUBST-001"], "level": "REVIEW",
                              "needed": "FTL / customer approval of the Wittur kit"})
    out["quotes"][0]["remarks"] = REMARKS
    assert await V.errors(out) == []
    no_hold = copy.deepcopy(out)
    no_hold["hold_items"].pop()
    assert "Q5-SUBSTITUTION-HOLD" in await V.errors(no_hold)
    unflagged = copy.deepcopy(out)
    unflagged["quotes"][0]["lines"][0].update(needs_engineering_review=False)
    assert "Q5-SUBSTITUTION-HOLD" in await V.errors(unflagged)
    ov = {r["rule_id"]: r for r in _asset_rows("ftl-overrides/Decision Rules.csv")}["SUBST-001"]
    assert "EZOFIS owner decision 2026-11-20 (Seth); FTL confirmation pending" in ov["authority"]
    assert all(w in ov["authority"] for w in ("QUAL-001", "DOOR-003", "BUNDLE-001")) and "substitution approval" in ov["agent_action"]
    assert "never be held" not in _text("skill:door-package") and "SUBST-001" in _text("skill:door-package") and "SUBST-001" in _text("instructions")
    assert "SUBST-001" in _text("rule:example-substitute-operator")


async def test_i004_is_closed_panels_are_per_physical_panel_and_the_code_is_picked_by_size():
    """Rule 3: 2C/2T panel qty = 2 per car door side at the price-book unit price; no UOM hold; the panels are offered in Quote 2."""
    out = valid_output()
    _replace_lines(TWO_C_BASE, freight=0, car_door_decision="not_applicable")(out)
    out["quotes"][0]["remarks"] = REMARKS
    assert await V.errors(out) == []  # 1 car door side -> 2 physical panels, accepted (the old validator refused any 2C/2T panel)
    out2 = copy.deepcopy(out)
    panel = next(l for l in out2["quotes"][1]["lines"] if l["category"] == "car_door_panel")
    panel["qty"], panel["line_total"] = 4, 4 * panel["unit_price"]  # landings counted: 2 sides' worth for one side
    assert "Q2-PANEL-PER-PHYSICAL" in await V.errors(out2)
    rows = {r["rule_id"]: r for r in _asset_rows("ftl-overrides/Decision Rules.csv")}
    assert "CLOSED" in rows["I-004"]["agent_action"] and "PHYSICAL panel" in rows["I-004"]["agent_action"] and "width x height" in rows["I-004"]["agent_action"]
    price = {r["code"]: r for r in _asset_rows("ftl-quote-price-book.csv")}
    two = [r for c, r in price.items() if c.startswith(("2C_", "2T_")) and r["category"] == "car_door_panel"]
    assert two and all(r["uom"] == "panel" and "I-004 closed" in r["notes"] for r in two)
    assert price["2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)"]["price_cad"] == "1705.20"  # the current price-book price, unchanged
    for name in ("skill:panel-pricing", "skill:flag-dont-hold", "instructions"):
        assert "while I-004 is open" not in _text(name) and "while conflict I-004" not in _text(name), name
    assert "replace" in _text("skill:door-package") and "retain" in _text("skill:door-package") and "no adaptor" in _text("skill:door-package")
    assert "(a landing never adds a panel)" in _text("skill:panel-pricing")


async def test_a_door_operator_quote_without_the_new_door_option_is_refused():
    """DOOR-OPT-001: Quote 1 keeps the existing doors and Quote 2 offers new ones; only an unpriceable door (held) excuses Quote 2."""
    out = valid_output()
    out["quotes"][1], out["compare"] = quote(2), NO_COMPARE()
    assert "Q5-DOOR-OPTIONS" in await V.errors(out)
    out["hold_items"].append({"item": "Car door not priced", "reason": "Door width is not stated", "rule_ids": [], "level": "REVIEW", "needed": "Survey"})
    assert "Q5-DOOR-OPTIONS" in await V.errors(out)  # a missing fact is assumed and flagged, it is no reason to leave the option out
    out["hold_items"][-1]["reason"] = "No price-book panel of that size"
    assert "Q5-DOOR-OPTIONS" not in await V.errors(out)
    panel_in_q1 = valid_output()
    _replace_lines([BASE[0], line("1S_T1_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84", "car_door_panel"), BASE[2], BASE[3], BASE[4]], freight=0, car_door_decision="universal_doors")(panel_in_q1)
    assert "Q5-DOOR-OPTIONS" in await V.errors(panel_in_q1)
    assert "DOOR-OPT-001" in {r["rule_id"] for r in _asset_rows("ftl-overrides/Decision Rules.csv")} and "DOOR-OPT-001" in _text("skill:door-package")


async def test_retained_amd_type_door_has_its_hanger_clutch_and_no_adaptor():
    """Rule 4: AMD hanger clutch rows (REVIEW, human quote source), the CLUTCH-AMD-001 rule, and no adaptor when it applies; governor price untouched."""
    price = {r["code"]: r for r in _asset_rows("ftl-quote-price-book.csv")}
    for code in ("AMD_HANGER_CLUTCH - 2C_42-LH", "SPL_AMD_HANGER_CLUTCH - 1S_42 - LH"):
        r = price[code]
        assert r["price_cad"] == "3976.00" and r["category"] == "clutch" and r["automation_status"] == "REVIEW"
        assert r["source"] == "human FTL quote 2026-11-18, FTL confirmation pending" and "confirmation" in r["release_gate"]
    assert price["WG_OL35_GOVERNOR_RC"]["price_cad"] == "2654.40" and price["WG_OL35_GOVERNOR_RC_LH"]["price_cad"] == "2654.40"  # the governor price is an open question, not changed
    rule = {r["rule_id"]: r for r in _asset_rows("ftl-overrides/Decision Rules.csv")}["CLUTCH-AMD-001"]
    assert "GMD clutch" in rule["agent_action"] or "GMD" in rule["agent_action"] and "AMD" in rule["trigger_spec_says"]
    assert "human FTL quote 2026-11-18, FTL confirmation pending" in rule["authority"] and "REVIEW" in rule["rule_status"]
    lines = [line("SGV2_DOOR_OP_2C42_L", "door_operator"), line("AMD_HANGER_CLUTCH - 2C_42-LH", "clutch", needs_engineering_review=True, note="AMD hanger clutch: price from an issued quote, confirm",
                                                           rule_ids=["CLUTCH-AMD-001"]), RESTRICTOR | {"qty": 1}, BASE[4]]
    out = valid_output()
    _replace_lines(lines, freight=0, car_door_decision="retain_existing")(out)
    out["quotes"][0]["remarks"] = REMARKS.replace("replace", "retain")
    assert await V.errors(out) == []  # no adaptor and no panel: accepted
    out["quotes"][0]["lines"][1]["rule_ids"] = []
    assert "Q6-ADAPTOR-PER-OPERATOR" in await V.errors(out)  # the same quote without the AMD rule still needs its adaptor
    assert "CLUTCH-AMD-001" in _text("skill:flag-dont-hold") and "AMD" in _text("skill:flag-dont-hold")


async def test_remarks_header_and_freight_remark_instead_of_a_hold():
    """Rule 5: standard remarks block, header master data, freight not priced for a customer that ships separately = remark, not a hold."""
    out = valid_output()
    _replace_lines(BASE, freight=0, ship_to_place="")(out)
    out["quotes"][0]["remarks"] = REMARKS
    out["hold_items"] = [h for h in out["hold_items"] if h["rule_ids"] != ["DOOR-006"]][:1] + [out["hold_items"][1]]
    assert "Q4-FREIGHT-UNKNOWN-PLACE" in await V.errors(out)  # no hold, no freight remark: refused (RT-015)
    out["quotes"][0]["remarks"] = REMARKS + "\nFreight to Example Town - not included"
    assert await V.errors(out) == []
    assert not [i for i in await V.v.validate(out, V.ctx) if i.severity == "warn" and i.id == "Q4-REMARKS-STANDARD"]
    out["quotes"][0]["remarks"] = "Confirm door hand before release"
    assert "Q4-REMARKS-STANDARD" in {i.id for i in await V.v.validate(out, V.ctx) if i.severity == "warn"}
    out["header"].update(billing_address="1 Billing Road, Exampleville", shipping_address="2 Customer Yard, Sampletown", payment_terms="Net 30", contact="Pat Example", phone="416-555-0100")
    jsonschema.validate(out, definition().output.json_schema)  # billing and shipping are separate fields of the header
    rows = {r["rule_id"]: r for r in _asset_rows("ftl-overrides/Decision Rules.csv")}
    assert "Freight to <ship-to place> - not included" in rows["FRT-002"]["agent_action"] and "NOT the job site" in rows["HDR-001"]["agent_action"].replace("not the job site", "NOT the job site") or "not the job site" in rows["HDR-001"]["agent_action"]
    block = _text("skill:output-fields")
    for item in ("HYDRO or Traction", "SPEC says replace car door", "SPEC says retain car door", "FTL/Wittur Survey to be completed once order is confirmed",
                 "Door handing confirmation per car is required", "Freight to <ship-to> - not included", "DOOR INFO"):
        assert item in block, item
    assert "customer master" in _text("skill:customer-information").lower() and "never the job site" in _text("skill:customer-information")
    assert "FRT-002" in _text("skill:freight") and "no freight hold" in _text("skill:freight").lower()
    assert "REM-001" in {r["rule_id"] for r in rows.values()} and "FRT-002" in rows


def test_owner_overrides_are_recorded_with_their_honest_source():
    rows = {r["rule_id"]: r for r in _asset_rows("ftl-overrides/Decision Rules.csv")}
    for rid in ("SUBST-001", "I-004", "FRT-002", "REM-001", "HDR-001"):
        assert "EZOFIS owner decision 2026-11-20 (Seth); FTL confirmation pending" in rows[rid]["authority"], rid
    assert "human FTL quote 2026-11-18, FTL confirmation pending" in rows["CLUTCH-AMD-001"]["authority"]
    ids = {r["source_id"] for r in _asset_rows("ftl-overrides/Source Register.csv")}
    assert {"S-OWNER-2026-11-20", "S-HUMAN-QUOTE-2026-11-18"} <= ids
