"""FTL Quote (Phase 3, P3-DEF): the directory-form definition, the output contract and the first validator set (V1).

Runs the shipped validators through the REAL CEL engine with a synthetic price book (no FTL data). The price-book validators use the CEL
function ``has_row`` of the eng PR: until it merges, the test swaps ``has_row(t, k)`` for the equivalent ``lookup`` form (see ``_shim``)."""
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
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from app.agent_builder.validators.functions import FUNCTION_NAMES  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402

REPO = Path(__file__).resolve().parents[4]
HAS_ROW = "has_row" in FUNCTION_NAMES  # False until the eng PR is merged
TABLES = {"ftl-price-book", "ftl-freight", "ftl-recommendations"}
RULE_IDS = {"QUAL-001", "RT-014", "DOOR-004", "DOOR-005", "DOOR-006", "DET-001", "QUOTE-002", "QUOTE-003"}
BOOK = {  # synthetic; price_cad_cents is what the table import adds next to price_cad
    "SGV2_DOOR_OP_1S42_L": 150000, "SGV2_CLUTCH_OTIS_L": 40000, "SGV2(1S)_PANEL_ADAPTOR_GAL42_LH": 26432, "SGV2_DOOR_TOOLS": 69850,
    "WG_OL35_GOVERNOR_RC": 210000, "WG_OL35_TENSION_SHEAVE_SWINGARM": 30000, "WS_CSGB_CAR_SAFETIES": 400000,
    "2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)": 318000, "SGV2_DOOR_OP_2C42_L": 160000,
}


def definition():
    return builtin_definition("ftl-quote")


def _shim(d):
    """Until `has_row` exists: has_row(T, K) -> (lookup(T, K) != null). An absent row then ERRORS instead of giving false, which still
    fails the validator, so the negative cases below hold with either form."""
    if HAS_ROW:
        return d
    raw = copy.deepcopy(d.to_dict())
    for v in raw["validators"]:
        v["expect"] = re.sub(r"has_row\(([^()]*?)\)", r"(lookup(\1) != null)", v["expect"])
    return definition_from_dict(raw)


class Harness:
    def __init__(self):
        self.d = _shim(definition())
        self.v = CelValidator(self.d)

        async def lookup(table, key):
            return {"revision": 1, "row": {"code": key, "price_cad_cents": BOOK[key]}} if key in BOOK else None

        self.ctx = ValidationContext(agent=self.d.agent, lookup=lookup, rule_ids=frozenset(RULE_IDS), tables=frozenset(TABLES))

    async def finalized(self, out):
        return (await self.v.finalize(copy.deepcopy(out), self.ctx)).output

    async def errors(self, out):
        return sorted({i.id for i in await self.v.validate(copy.deepcopy(out), self.ctx) if i.severity == "error"})


# ------------------------------------------------------------------ fixtures
def cents(x: float) -> int:
    return int(Decimal(str(x)) * 100)


def line(code: str, category: str, qty: int = 1, price: Optional[float] = None, desc: str = "", **over: Any) -> dict[str, Any]:
    price = BOOK[code] / 100 if price is None else price
    out = {"code": code, "description": desc or code, "qty": qty, "unit_price": price, "discount": 0, "line_total": qty * price, "category": category,
           "rule_ids": [], "trace": {"source_quote": "New door operator, car 1", "doc_id": "email-att1", "page": 2}}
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
    q = {"variant": variant, "status": "generated", "reason": "Customer specification", "rule_ids": [], "lines": lines, "remarks": "Confirm door hand before release",
         "order_number": "", **totals(lines, freight)}
    q.update(over)
    return q


def valid_output() -> dict[str, Any]:
    lines = [line("SGV2_DOOR_OP_1S42_L", "door_operator"), line("SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "panel_adaptor"), line("SGV2_CLUTCH_OTIS_L", "clutch"),
             {**line("SGV2_DOOR_OP_1S42_L", "restriction_function", price=0, desc="SGV2 Car Door Restriction Function - Included"), "code": "SGV2_CAR_DOOR_RESTRICTOR"},
             line("SGV2_DOOR_TOOLS", "programming_tool")]
    q1 = quote(1, lines, freight=375)
    return {
        "outcome": "QUOTED", "quotes": [q1, quote(2), quote(3)], "quote_1_total": q1["total"], "estimate_number": "",
        "header": {"company_name": "Example Elevator Co", "contact": "Pat Example", "email": "pat@example.com", "phone": "416-555-0100", "date": "2026-11-01",
                   "billing_address": "", "shipping_address": "10 Example Street, Toronto", "invoice_type": "", "payment_terms": ""},
        "hold_items": [{"item": "Car safeties", "reason": "Never auto-quoted", "rule_ids": ["RT-014"], "level": "HOLD", "needed": "Speed, load, rail type, Fmax, linkage"}],
        "estimator_alignment": {"aligned": True, "items": [
            {"item": "New door operator", "category": "door_operator", "result": "quoted", "reason": "", "rule_ids": []},
            {"item": "Car safeties", "category": "car_safety", "result": "held", "reason": "Technical review required", "rule_ids": ["RT-014"]}]},
        "release_status": "HOLD", "rulebook_version": "v1.1", "price_basis": "price book 2026-09", "car_door_decision": "default_adaptor",
        "internal_notes": "Hand not stated: LH used for all.", "warnings": [], "confidence": 0.8, "ai_insight": "Quote 1 total ready; safeties held for review.",
        "project_name": "10 Example Street",
    }


# ------------------------------------------------------------------ definition and contract
def test_definition_loads_as_a_directory_and_matches_the_contract():
    d = definition()
    assert builtin_path("ftl-quote").is_dir() and d.agent == "ftl-quote" and d.kind == "generate" and d.model.source == "tenant_default"
    assert [r.name for r in d.rulebooks] == ["ftl-overrides", "ftl-rulebook"]  # ORDER = precedence, as in Qualify
    assert {r.name for r in d.resources} == TABLES
    assert d.inputs.fields == ["email", "steps.qualify"]
    from app.agent_builder.tools import IMPLEMENTED

    assert set(d.tools) <= IMPLEMENTED and "submit_output" in d.tools
    contract = json.loads((REPO / "contracts/agent-builder/quote/output.schema.json").read_text())
    assert contract == d.output.json_schema  # the contract file and the shipped schema are one document
    assert d.display.headline_amount_field == "quote_1_total" and d.display.reference_field == "estimate_number"
    assert d.output.routing.map == {"QUOTED": "QUOTED", "NEEDS_REVIEW": "NEEDS_REVIEW", "NO_QUOTE": "NO_QUOTE"}


def test_output_schema_is_the_frozen_contract():
    s = definition().output.json_schema
    jsonschema.Draft202012Validator.check_schema(s)
    top = set(s["properties"])
    assert {"outcome", "quotes", "quote_1_total", "estimate_number", "header", "hold_items", "estimator_alignment", "release_status", "rulebook_version",
            "price_basis", "car_door_decision", "internal_notes", "warnings", "confidence"} <= top
    q = s["properties"]["quotes"]
    assert q["minItems"] == q["maxItems"] == 3
    assert set(q["items"]["properties"]) == {"variant", "status", "reason", "rule_ids", "lines", "freight", "subtotal", "discount", "hst", "total", "remarks", "order_number"}
    assert q["items"]["properties"]["status"]["enum"] == ["generated", "no_valid_option", "alternate_manual"]
    assert set(q["items"]["properties"]["lines"]["items"]["properties"]) == {"code", "description", "qty", "unit_price", "discount", "line_total", "category", "rule_ids", "trace"}
    assert s["properties"]["outcome"]["enum"] == ["QUOTED", "NEEDS_REVIEW", "NO_QUOTE"]
    assert s["properties"]["release_status"]["enum"] == ["CLEAR", "REVIEW", "HOLD"]
    assert set(s["properties"]["header"]["properties"]) == {"company_name", "contact", "email", "phone", "date", "billing_address", "shipping_address", "invoice_type", "payment_terms"}
    assert "car_safety" not in q["items"]["properties"]["lines"]["items"]["properties"]["category"]["enum"]  # safeties are never lines
    # computed fields (derived by the platform): the top-level ones work today; the per-variant ones need the eng PR's nested computed
    assert s["properties"]["quote_1_total"]["computed"] and s["properties"]["release_status"]["computed"]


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
    assert len(prompt) < 30_000  # about 7k tokens; the output schema is about half of it
    assert sum(len(s.body) for s in d.skills if s.mode == "always") < 3_500
    text = " ".join([d.instructions, *[s.body for s in d.skills], *[r.body for r in d.rules]])
    for needle in ("Telegram", "Hurontario", "Bloor", "Lorne", "EST-26", "SO-26", "search_pricelist", "submit_quote", "_enforce"):
        assert needle not in text, needle
    assert {r.mode for r in d.rules} == {"example"} and len(d.rules) == 6
    assert {"price-book-and-codes", "output-fields"} == {s.name for s in d.skills if s.mode == "always"}
    assert "load_skill" in d.tools and "embedding" not in text.lower()


def test_directory_loader_is_stable_and_rejects_duplicates(tmp_path):
    a = builtin_definition_dict("ftl-quote")
    b = load_directory_dict(BUILTIN_DIR / "ftl-quote")
    assert a == b
    assert load_definition(builtin_definition_text("ftl-quote")).to_dict() == definition().to_dict()  # the text the import recipe will store
    ids = [v["id"] for v in a["validators"]]
    assert len(ids) == len(set(ids)) and all(re.match(r"^Q1-[A-Z-]+$", i) for i in ids)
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
    issues = [str(i) for i in check_definition_validators(definition(), known_rule_ids=RULE_IDS, known_tables=TABLES)]
    if not HAS_ROW:  # only the eng-PR function may be unknown
        issues = [i for i in issues if "has_row" not in i]
    assert issues == []


# ------------------------------------------------------------------ validators
V = Harness()


async def test_valid_output_passes_every_validator_and_computed_fields_agree():
    out = valid_output()
    assert await V.errors(out) == []
    done = await V.finalized(out)
    assert done["quote_1_total"] == out["quotes"][0]["total"] and done["release_status"] == "HOLD"
    done["hold_items"] = []
    assert (await V.finalized(done))["release_status"] == "CLEAR"
    done["hold_items"] = [{**out["hold_items"][0], "level": "REVIEW"}]
    assert (await V.finalized(done))["release_status"] == "REVIEW"


def _set(path, value):
    def mut(o):
        cur = o
        for p in path[:-1]:
            cur = cur[p]
        cur[path[-1]] = value
    return mut


def _replace_lines(lines, freight=375):
    def mut(o):
        o["quotes"][0] = quote(1, lines, freight=freight)
        o["quote_1_total"] = o["quotes"][0]["total"]
    return mut


def _line(code="SGV2_DOOR_OP_1S42_L", cat="door_operator", **kw):
    return line(code, cat, **kw)


BASE = valid_output()["quotes"][0]["lines"]
RESTRICTOR = BASE[3]
CASES = {  # validator id -> (mutation of the valid output, [ids that must fail])
    "Q1-VARIANTS": (lambda o: o["quotes"].reverse(), ["Q1-VARIANTS"]),
    "Q1-UNUSED-EMPTY": (_set(["quotes", 1, "freight"], 375), ["Q1-UNUSED-EMPTY"]),
    "Q1-GENERATED-HAS-LINES": (lambda o: o["quotes"][1].update(status="generated"), ["Q1-GENERATED-HAS-LINES", "Q1-VARIANT-RULES"]),
    "Q1-OUTCOME": (_set(["outcome"], "NO_QUOTE"), ["Q1-OUTCOME"]),
    "Q1-VARIANT-RULES": (lambda o: o["quotes"][1].update(quote(2, [_line()], rule_ids=[])), ["Q1-VARIANT-RULES"]),
    "Q1-HEADER-AMOUNT": (_set(["quote_1_total"], 1.0), ["Q1-HEADER-AMOUNT"]),
    "Q1-CODE-KNOWN": (_replace_lines(BASE + [{**line("SGV2_DOOR_TOOLS", "other", price=12.0), "code": "NOT_IN_THE_BOOK"}]), ["Q1-CODE-KNOWN"]),
    "Q1-PRICE": (_replace_lines([line("SGV2_DOOR_OP_1S42_L", "door_operator", price=1400.0), *BASE[1:]]), ["Q1-PRICE"]),
    "Q1-NO-DISCOUNT": (lambda o: o["quotes"][0]["lines"][0].update(discount=50), ["Q1-NO-DISCOUNT"]),
    "Q1-NO-FREE-LINES": (_replace_lines(BASE + [line("SGV2_DOOR_TOOLS", "programming_tool", price=0)]), ["Q1-NO-FREE-LINES", "Q1-PRICE"]),
    "Q1-NO-DISCOUNT-WORDS": (lambda o: o["quotes"][0]["lines"][1].update(description="Panel adaptor, no charge"), ["Q1-NO-DISCOUNT-WORDS"]),
    "Q1-FREIGHT-SET": (_replace_lines(BASE, freight=300), ["Q1-FREIGHT-SET"]),
    "Q1-FREIGHT-CONTROLLED": (_replace_lines(BASE + [line("WG_OL35_GOVERNOR_RC", "governor")]), ["Q1-FREIGHT-CONTROLLED"]),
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
}


def test_every_shipped_validator_has_a_negative_case():
    assert set(CASES) == {v.id for v in definition().validators}


@pytest.mark.parametrize("vid", sorted(CASES))
async def test_validator_fails_its_negative_case(vid):
    mutate, must_fail = CASES[vid]
    out = valid_output()
    mutate(out)
    errs = await V.errors(out)
    assert vid in errs, (vid, errs)
    assert set(must_fail) <= set(errs), (must_fail, errs)


async def test_the_one_legal_zero_line_and_the_per_panel_price_pass():
    out = valid_output()
    assert any(l["unit_price"] == 0 for l in out["quotes"][0]["lines"])  # the restriction line
    panel = line("2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)", "car_door_panel", qty=12, price=1590.0)
    ok = _replace_lines([*BASE[:4], panel, BASE[4]], freight=0)
    out2 = valid_output()
    ok(out2)
    out2["quotes"][0]["lines"][0]["qty"] = 1
    assert "Q1-PRICE" not in await V.errors(out2)  # half of the 2-door set price
    bad = _replace_lines([*BASE[:4], line("2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84 (2-DOOR/SET)", "car_door_panel", qty=12, price=1700.0), BASE[4]], freight=0)
    out3 = valid_output()
    bad(out3)
    assert "Q1-PRICE" in await V.errors(out3)
