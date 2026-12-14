"""Parity target of the hard-coded Quote agent for a one-operator survey RFQ (numbers from the FTL parity note; no customer data here).

Prices come from the REAL bundled price-book asset, so the test proves the book reproduces the legacy figures to the cent; the quote is then
run through the REAL validators and computed fields, and scored with the evaluation scorer (offline, no model)."""
import copy
import csv
from decimal import Decimal

import pytest

pytest.importorskip("cel_expr_python")

from app.agent_builder.builtin import BUILTIN_DIR  # noqa: E402
from app.agent_builder.contracts import ValidationContext  # noqa: E402
from app.agent_builder.evaluation.scoring import evaluate_quote  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from tests.agent_builder.test_ftl_quote_definition import NO_COMPARE, TABLES, definition, quote, valid_output, with_q2  # noqa: E402

ROWS = {r["code"]: r for r in csv.DictReader(open(BUILTIN_DIR / "ftl_quote_assets" / "ftl-quote-price-book.csv", encoding="utf-8"))}
FREIGHT = {r["place"]: r for r in csv.DictReader(open(BUILTIN_DIR / "ftl_quote_assets" / "ftl-freight.csv", encoding="utf-8"))}

OP, AD, CL = "SGV2_DOOR_OP_1S42_L", "SGV2(1S)_PANEL_ADAPTOR_GAL42_LH", "SGV2_CLUTCH_G.M.D._L"
TOOL, RES, DET = "SGV2_DOOR_TOOLS", "SGV2_CAR_DOOR_RESTRICTOR", "FS_VISIONPLUS_3D_CAR_DOOR_DET"
PANEL = "1S_T1_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84"


def cents(code):
    return int((Decimal(ROWS[code]["price_cad"]) * 100).to_integral_value())


def test_the_price_book_reproduces_the_legacy_prices_exactly():
    got = {c: ROWS[c]["price_cad"] for c in (OP, AD, CL, TOOL, RES, DET, PANEL)}
    assert got == {OP: "4955.28", AD: "264.32", CL: "1161.94", TOOL: "698.50", RES: "0.00", DET: "1295.00", PANEL: "1797.60"}
    assert sum(cents(c) for c in (OP, AD, CL, TOOL, RES, DET)) == 837504  # gross 8,375.04
    assert ROWS["WRG_MOTION_GEAR150HD"]["price_cad"] == "" and ROWS["WRG_MOTION_GEAR150HD"]["automation_status"] == "HOLD"
    assert "SGV2_CAR_DOOR_RESTRICTOR" in ROWS and ROWS[RES]["category"] == "other"


def _line(code, cat, qty=1, **over):
    price = cents(code) / 100
    out = {"line_no": 1, "code": code, "description": ROWS[code]["description"], "qty": qty, "unit_price": price, "discount": 0, "line_total": qty * price,
           "category": cat, "needs_engineering_review": True, "note": "confirm", "rule_ids": [],
           "trace": {"source_quote": "survey Config #1", "doc_id": "survey", "page": 1, "why": "RFQ scope calls for it", "quantity_source": "1 from the survey"}}
    out.update(over)
    return out


def output():
    lines = [_line(OP, "door_operator"), _line(AD, "panel_adaptor"), _line(CL, "clutch"), _line(TOOL, "door_tools"),
             _line(RES, "restriction_function", needs_engineering_review=False, note="", rule_ids=["BUNDLE-001"]), _line(DET, "door_protective_device")]
    for i, l in enumerate(lines, 1):
        l["line_no"] = i
    o = valid_output()
    o["quotes"] = [quote(1, lines), quote(2), quote(3)]
    o["ship_to_place"] = ""  # shipping and project addresses disagree: freight not priced
    o["hold_items"] = [
        {"item": "Car doors - default adaptor priced", "reason": "Existing OEM not stated", "rule_ids": ["DOOR-006", "DOOR-008"], "level": "REVIEW", "needed": "Confirm the OEM"},
        {"item": "Operator mounting survey config #1", "reason": "Mounting 'Custom'; no mounting hardware priced", "rule_ids": ["RT-001"], "level": "REVIEW", "needed": "Mounting details"},
        {"item": "Custom clutch survey vs standard interface", "reason": "Both filled in", "rule_ids": ["OTIS-001", "RT-004"], "level": "REVIEW", "needed": "OEM family"},
        {"item": "Contact differs from survey", "reason": "Survey contact is not the sender", "rule_ids": [], "level": "REVIEW", "needed": "Who to quote"},
        {"item": "Freight addresses disagree", "reason": "Shipping and project address differ", "rule_ids": ["RT-015"], "level": "REVIEW", "needed": "Estimator approval"},
    ]
    o["estimator_alignment"] = {"aligned": True, "items": []}
    o["car_door_decision"] = "default_adaptor"
    o["compare"] = NO_COMPARE()
    return o


class Env:
    def __init__(self):
        self.d = definition()
        self.v = CelValidator(self.d)

        async def lookup(table, key):
            if table == "ftl-freight":
                r = FREIGHT.get(key)
                return {"revision": 1, "row": {"place": key, "rate_cad_cents": int(Decimal(r["rate_cad"]) * 100)}} if r else None
            r = ROWS.get(key)
            if not r:
                return None
            row = {"code": key, "category": r["category"], "automation_status": r["automation_status"]}
            if r["price_cad"] != "":
                row["price_cad_cents"] = cents(key)
            return {"revision": 1, "row": row}

        self.ctx = ValidationContext(agent="ftl-quote", lookup=lookup, rule_ids=None, tables=frozenset(TABLES))

    async def final(self, o):
        return (await self.v.finalize(copy.deepcopy(o), self.ctx)).output

    async def errors(self, o):
        return sorted({i.id for i in await self.v.validate(copy.deepcopy(o), self.ctx) if i.severity == "error"})


E = Env()


async def test_quote_1_priced_with_review_flags_reproduces_the_legacy_totals():
    o = await E.final(with_universal_door(output()))
    q1 = o["quotes"][0]
    assert (q1["subtotal"], q1["freight"], q1["hst"], q1["total"]) == (8375.04, 0, 1088.76, 9463.80)
    assert o["quote_1_total"] == 9463.80 and o["release_status"] == "REVIEW"
    assert [l["line_no"] for l in q1["lines"]] == [1, 2, 3, 4, 5, 6]
    assert sum(1 for l in q1["lines"] if l["needs_engineering_review"]) == 5 and len(o["hold_items"]) == 5
    assert len(o["release_reasons"]) == 10 and o["release_reasons"][-1].endswith("cannot auto-release.")  # 5 hold items + 5 flagged lines
    assert await E.errors(o) == []  # the whole package is priced and passes every validator (freight 0 with the freight hold)


def with_universal_door(o):
    q1 = o["quotes"][0]
    adaptor = q1["lines"][1]
    lines = [dict(l) for l in q1["lines"]]
    lines[1] = _line(PANEL, "car_door_panel", note="Height 84 in and finish #4 brushed assumed; confirm", rule_ids=["DOOR-005"])
    lines[1]["line_no"] = 2
    o["quotes"][1] = quote(2, lines, rule_ids=["QUOTE-002", "DOOR-005"], reason="Quote 1 plus universal car doors")
    o["compare"][0] = {"variant": 2, "total_delta": 0, "added": [{"code": PANEL, "description": "d", "qty": 1, "unit_price": 1797.60}],
                       "removed": [{"code": adaptor["code"], "description": "d", "qty": 1, "unit_price": adaptor["unit_price"]}],
                       "changed": [{"what": "Car door", "from": "panel adaptor", "to": "universal car door"}], "summary": "Universal door instead of the adaptor"}
    return o


async def test_quote_2_swaps_the_adaptor_for_the_universal_door():
    o = with_universal_door(output())
    done = await E.final(o)
    q2 = done["quotes"][1]
    assert q2["subtotal"] == 9908.32 and q2["hst"] == 1288.08  # +1,533.28 before HST, the legacy +1,732.61 with HST
    # exact half-up arithmetic gives 11,196.40; the legacy display says 11,196.41 (one cent of rounding)
    assert q2["total"] == 11196.40 and done["compare"][0]["total_delta"] == 1732.60
    assert await E.errors(done) == []
    # scored offline against the parity target (lines, quantities, prices, arithmetic; the total within the one-cent tolerance)
    expected = {"lines": [{"product_code": c, "qty": 1, "unit_price": float(ROWS[c]["price_cad"])} for c in (OP, PANEL, CL, TOOL, RES, DET)], "freight": 0, "total": 11196.41}
    ev = evaluate_quote(expected, {"line_items": [{"product_code": l["code"], "qty": l["qty"], "unit_price": l["unit_price"]} for l in q2["lines"]],
                                   "freight": q2["freight"], "subtotal": q2["subtotal"], "hst": q2["hst"], "total": q2["total"]}, require_totals=True)
    assert ev.failures == [] and ev.metrics["exact_line_set"] and ev.metrics["arith_consistent"]
    q1 = done["quotes"][0]
    ev1 = evaluate_quote({"lines": [{"product_code": c, "qty": 1, "unit_price": float(ROWS[c]["price_cad"])} for c in (OP, AD, CL, TOOL, RES, DET)], "freight": 0, "total": 9463.80},
                         {"lines": [{"code": l["code"], "qty": l["qty"], "unit_price": l["unit_price"]} for l in q1["lines"]], "freight": 0, "subtotal": q1["subtotal"], "hst": q1["hst"], "total": q1["total"]},
                         require_totals=True)
    assert ev1.failures == [] and ev1.metrics["total_match_exact"] is True


async def test_holding_the_whole_package_for_an_open_detail_is_still_valid_only_with_a_cause():
    """The failed run: no lines, outcome NO_QUOTE because the clutch 'looked custom'. The schema allows it, but the validator warns (no price-book or rule-book cause)."""
    o = output()
    o["outcome"] = "NO_QUOTE"
    o["quotes"] = [quote(1), quote(2), quote(3)]
    o["hold_items"] = [{"item": "SGV2 package", "reason": "custom clutch interface unresolved", "rule_ids": [], "level": "HOLD", "needed": "engineering"}]
    o["compare"] = NO_COMPARE()
    warn = {i.id for i in await E.v.validate(o, E.ctx) if i.severity == "warn"}
    assert "Q5-WHOLE-HOLD-NEEDS-CAUSE" in warn


async def test_default_adaptor_decision_needs_an_adaptor_line_per_operator():
    """The REQ-18 shape: operator, clutch, restriction line, detector, tool, no adaptor, decision default_adaptor -> refused with a repair message that says what to add."""
    o = output()
    o["quotes"][0] = quote(1, [l for l in o["quotes"][0]["lines"] if l["category"] != "panel_adaptor"])
    for i, l in enumerate(o["quotes"][0]["lines"], 1):
        l["line_no"] = i
    issues = [i for i in await E.v.validate(copy.deepcopy(o), E.ctx) if i.severity == "error"]
    bad = {i.id: i.message for i in issues}
    assert "Q6-ADAPTOR-PER-OPERATOR" in bad
    msg = bad["Q6-ADAPTOR-PER-OPERATOR"]
    assert "Add the missing adaptor line" in msg and "SGV2(<type>)_PANEL_ADAPTOR_GAL<width>" in msg and "DOOR-006" in msg
    # an explicit hold item that says why not is accepted
    o["hold_items"].append({"item": "Panel adaptor not priced", "reason": "no price-book code for this OEM, type and width", "rule_ids": [], "level": "REVIEW", "needed": "FTL to confirm"})
    assert "Q6-ADAPTOR-PER-OPERATOR" not in await E.errors(o)
    # putting the adaptor back passes without that hold item
    assert "Q6-ADAPTOR-PER-OPERATOR" not in await E.errors(output())
    # the decision must agree with the lines
    p = output()
    p["car_door_decision"] = "universal_doors"
    assert "Q6-DECISION-MATCHES-LINES" in await E.errors(p)
