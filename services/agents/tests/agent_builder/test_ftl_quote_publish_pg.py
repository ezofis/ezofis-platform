"""FTL Quote end to end on PostgreSQL (skipped without AGENT_BUILDER_TEST_DATABASE_URL): the REAL directory definition is imported with the data
module's recipe (rule books, price book, freight, recommendations), publishes through the static publish check, and the validators and computed
fields then run against the REAL imported rows (no model call)."""
import copy

import pytest

pytest.importorskip("cel_expr_python")
pytest.importorskip("openpyxl")

from app.agent_builder.builtin import ftl_quote_import as I  # noqa: E402
from app.agent_builder.contracts import ValidationContext  # noqa: E402
from app.agent_builder.store import AgentBuilderRepository  # noqa: E402
from app.agent_builder.validators.adapter import CelValidator  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.test_ftl_quote_definition import quote, valid_output, with_q2  # noqa: E402

pytestmark = needs_db

TENANT = "ftl-quote-def-test"


def _line(code, category, price, qty=1, desc=""):
    return {"line_no": 1, "code": code, "description": desc or code, "qty": qty, "unit_price": price, "discount": 0, "line_total": qty * price, "category": category,
            "needs_engineering_review": False, "note": "", "rule_ids": [],
            "trace": {"source_quote": "New operator", "doc_id": "email", "page": None, "why": "RFQ scope", "quantity_source": "survey"}}


async def test_definition_publishes_with_the_data_recipe_and_validates_real_rows(pool):
    out = await I.import_ftl_quote(pool, TENANT)  # the shipped directory definition (default)
    assert out["issues"] == [] and out["published"] is True, out["issues"]
    assert all(r["ok"] for r in out["resources"].values())

    repo = AgentBuilderRepository(pool, TENANT)
    aid = out["agent_id"]
    book = await repo.get_active_rulebook(aid, "ftl-rulebook")
    for rid in ("I-004", "I-006", "RT-014", "DOOR-006", "DET-001", "QUOTE-003", "COMM-004"):
        assert await repo.get_rule(book["id"], rid) is not None, rid
    assert await repo.get_rule(book["id"], "SRC-001") is None  # the legacy id that is in no rule book: never cited

    async def row(table, key):
        got = await repo.lookup(aid, table, key)
        return got["row"] if got else None

    # the unpriced guide has no price (a hold); the safety and OL100 tension rows are HOLD; an old code resolves to the current row
    assert "price_cad_cents" not in (await row("ftl-price-book", "WRG_MOTION_GEAR150HD"))
    assert (await row("ftl-price-book", "WS_CSGB_CAR_SAFETIES"))["automation_status"] == "HOLD"
    assert (await row("ftl-price-book", "SGV2_DOOR_OP_2T42_LH"))["price_cad_cents"] == (await row("ftl-price-book", "SGV2_DOOR_OP_2T42_L"))["price_cad_cents"]

    from app.agent_builder.builtin import builtin_definition

    v = CelValidator(builtin_definition("ftl-quote"))

    async def lookup(table, key):
        r = await repo.lookup(aid, table, key)
        return {"revision": r.get("revision", 1), "row": r["row"]} if r else None

    ctx = ValidationContext(agent="ftl-quote", lookup=lookup, tenant_id=TENANT, rule_ids=None, tables=frozenset({"ftl-price-book", "ftl-freight", "ftl-recommendations"}))
    op = await row("ftl-price-book", "SGV2_DOOR_OP_1S42_L")
    cl = await row("ftl-price-book", "SGV2_CLUTCH_OTIS_L")
    lines = [_line("SGV2_DOOR_OP_1S42_L", "door_operator", op["price_cad_cents"] / 100),
             _line("SGV2_CLUTCH_OTIS_L", "clutch", cl["price_cad_cents"] / 100),
             _line("SGV2_CAR_DOOR_RESTRICTOR", "restriction_function", 0, desc="SGV2 Car Door Restriction Function - Included")]
    o = valid_output()
    o["quotes"] = [quote(1, lines, freight=375), quote(2), quote(3)]
    with_q2(o)  # DOOR-OPT-001: a door operator quote always offers new car doors
    o["car_door_decision"] = "unresolved"
    o["hold_items"] = [{"item": "Car safeties", "reason": "never auto-quoted", "rule_ids": ["RT-014"], "level": "HOLD", "needed": "speed, load, rail, Fmax, linkage"}]
    fin = (await v.finalize(copy.deepcopy(o), ctx)).output
    assert fin["quotes"][0]["freight"] == 375 and fin["quote_1_total"] == fin["quotes"][0]["total"] and fin["release_status"] == "HOLD"
    errs = [i for i in await v.validate(fin, ctx) if i.severity == "error"]
    assert errs == [], [(i.id, i.message) for i in errs]
    # a made-up price and an unpriced row are refused against the real rows
    bad = copy.deepcopy(fin)
    bad["quotes"][0]["lines"][0]["unit_price"] = 1.0
    bad["quotes"][0]["lines"].append(_line("WRG_MOTION_GEAR150HD", "roller_guide", 900.0, qty=4))
    ids = {i.id for i in await v.validate(bad, ctx) if i.severity == "error"}
    assert {"Q1-PRICE", "Q1-PRICED", "Q1-CODE-NOT-HELD"} <= ids
