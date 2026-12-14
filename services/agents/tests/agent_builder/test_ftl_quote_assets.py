"""P3-DATA parity tests: the generated ``ftl-quote`` assets against the legacy ``rules_engine`` and the legacy JSON.

No database. The generator re-derives the prices from the raw JSON on its own, so these tests compare two independent implementations:
the price of every code (and every alias) must equal what ``rules_engine`` returns, every rule id must be citable, open conflicts must be
imported as open, and the committed assets must be exactly what the generator produces.
"""
import csv
import json
import re
from decimal import Decimal
from pathlib import Path

import pytest

pytest.importorskip("openpyxl")

from app.agent_builder.builtin import ftl_quote_assets_build as G  # noqa: E402
from app.agent_builder.builtin import ftl_quote_import as I  # noqa: E402
from app.agent_builder.resources import build_embedder, build_lookup, extract_rules, parse_file  # noqa: E402
from app.ftl.quote_estimator import rules_engine as R  # noqa: E402

LEGACY = Path(R.__file__).resolve().parent
RULEBOOK_JSON = LEGACY / "data" / "rulebook"


def _json(name):
    return json.loads((RULEBOOK_JSON / name).read_text(encoding="utf-8"))


def _csv(name):
    with (G.ASSETS / name).open(newline="", encoding="utf-8") as fh:
        return list(csv.DictReader(fh))


@pytest.fixture(scope="module")
def specs():
    return {s.name: s for s in I.resource_specs()}


@pytest.fixture(scope="module")
def tables(specs):
    out = {}
    for name in (I.PRICE_BOOK_TABLE, I.FREIGHT_TABLE, I.RECOMMENDATIONS_TABLE, I.INFLOW_TABLE):
        s = specs[name]
        out[name] = build_lookup(parse_file(s.data, s.filename), s.options().table)
    return out


@pytest.fixture(scope="module")
def rulebooks(specs):
    out = {}
    for name in ("ftl-rulebook", "ftl-overrides"):
        s = specs[name]
        out[name] = extract_rules(parse_file(s.data, s.filename), s.options().rules)
    return out


def _cents(v):
    return int((Decimal(str(v)) * 100).to_integral_value())


# ------------------------------------------------------------------ the assets themselves
def test_committed_assets_are_what_the_generator_produces():
    assert G.stale() == [], "run: python -m app.agent_builder.builtin.ftl_quote_assets_build"


def test_generator_is_independent_of_the_legacy_engine():
    src = Path(G.__file__).read_text(encoding="utf-8")
    assert "from app.ftl" not in src and "import app.ftl" not in src


def test_manifest_counts():
    man = json.loads((G.ASSETS / "manifest.json").read_text(encoding="utf-8"))
    rows = {p: e["rows"] for p, e in man["files"].items()}
    assert rows["ftl-quote-price-book.csv"] == 104 + len(G.EXTRA_PRICE_ROWS) and rows["ftl-inflow.csv"] == 146
    assert man["rulebook"].endswith("v1.1 (2026-10-16)") and "REV. 09.2026" in man["price_book"]


# ------------------------------------------------------------------ row counts
def test_row_counts_match_sources(tables, rulebooks):
    # 102 product-master rows + 2 rows that only the September price book has = the 104 rows the legacy engine prices
    assert len(_json("product_master.json")) == 102 and len(R.PRODUCT_MASTER) == 104
    extra = len(G.EXTRA_PRICE_ROWS)  # agent-builder-only rows (AMD hanger clutches, human FTL quote), not in the legacy engine
    assert extra == 2 and tables[I.PRICE_BOOK_TABLE].report()["rows_kept"] == len(R.PRODUCT_MASTER) + extra == 104 + extra
    assert len(R.PRICE_BOOK["rows"]) == 74
    book_codes = {r["key"][0] for r in tables[I.PRICE_BOOK_TABLE].rows if "_alias_of" not in r["data"]}
    assert {r["code"] for r in R.PRICE_BOOK["rows"]} <= book_codes  # every one of the 74 overlay codes is a price-book code
    assert tables[I.INFLOW_TABLE].report()["rows_kept"] == len(R.INFLOW_SNAPSHOT["items"]) == 146
    z = json.loads((LEGACY / "data" / "freight_zones.json").read_text(encoding="utf-8"))
    assert tables[I.FREIGHT_TABLE].report()["rows_kept"] == len(z["gta"]) + len(z["within_150km"]) + 1 + len(z["rates_cad"])
    book = rulebooks["ftl-rulebook"]
    assert book.per_table == {"Decision Rules": len(_json("decision_rules.json")), "Review Triggers": len(_json("review_triggers.json")),
                              "Conflicts": len(_json("conflicts.json")), "Source Register": len(_json("source_register.json")),
                              "Training Examples": len(_json("training_examples.json")), "Required Inputs": len(_json("required_inputs.json")),
                              "Technical Limits": len(_json("technical_limits.json")), "Quote Logic": len(_json("quote_logic.json")),
                              "Pricing Control": len(_json("pricing_control.json"))}
    assert len(book.rows) == book.rows_read == 238 and book.warnings == []
    ov = _json("ftl_overrides.json")
    assert len(rulebooks["ftl-overrides"].rows) == len(ov["overrides"]) + len(ov["decision_rules"]) + len(ov["review_triggers"]) + len(ov["source_register"]) + 3 + 9 + 3 == 20  # +3: HIST-001, +9: the owner overrides of 2026-11-20, +3: DOOR-OPT-001 (EXTRA_OVERRIDES)


def test_tables_import_without_warnings(tables):
    for name, t in tables.items():
        assert t.warnings == [], (name, [w.message for w in t.warnings])


# ------------------------------------------------------------------ price parity with rules_engine
def test_price_of_every_code_and_alias_equals_the_legacy_engine(tables):
    rows = tables[I.PRICE_BOOK_TABLE].rows
    inflow_by_name = {i["product_name"]: i for i in R.INFLOW_SNAPSHOT["items"]}
    inflow_link = {p["inflow_product_name"]: p["ftl_product_code"] for p in R.PRODUCT_MASTER if p.get("inflow_product_name")}
    checked = extra = 0
    own = {e["code"] for e in G.EXTRA_PRICE_ROWS}
    for r in rows:
        key, data = r["key"][0], r["data"]
        if key in own:  # agent-builder-only: the price is the quote's own, there is no legacy row to compare with
            assert data["price_cad_cents"] == 397600 and data["automation_status"] == "REVIEW", key
            checked += 1
            continue
        legacy = R.resolve_master_row(key)
        if legacy is None:
            # the one addition over the legacy engine: an inFlow product name that differs from the code is an alias too (same price)
            item = inflow_by_name[key]
            assert data["_alias_of"] == inflow_link[key] and data["price_cad_cents"] == _cents(item["price_cad"]), key
            extra += 1
            continue
        if legacy.get("price_cad") is None:
            assert "price_cad_cents" not in data, key
        else:
            assert data["price_cad_cents"] == _cents(legacy["price_cad"]), key
        canonical = data.get("_alias_of") or key
        assert legacy["ftl_product_code"] == canonical, (key, legacy["ftl_product_code"], canonical)
        checked += 1
    assert checked + extra == 104 + len(own) + tables[I.PRICE_BOOK_TABLE].alias_rows
    assert extra <= 12  # a short list of inFlow-only spellings; printed by the generator report


def test_every_price_book_overlay_row_and_its_aliases_resolve_to_the_same_price(tables):
    by_key = {r["key"][0]: r["data"] for r in tables[I.PRICE_BOOK_TABLE].rows}
    for row in R.PRICE_BOOK["rows"]:
        for key in [row["code"], *row["aliases"]]:
            assert key in by_key, key
            assert by_key[key]["price_cad_cents"] == _cents(R.product_master_row(row["code"])["price_cad"]), key
    for old, new in R._ALIAS_TO_CANONICAL.items():  # includes the two v1.1 renames
        if old in by_key and "UNIVERSAL" not in old:
            assert by_key[old]["_alias_of"] == new or by_key[old]["code"] == new


def test_every_inflow_item_is_priced_as_the_legacy_engine_does(tables):
    book = {r["key"][0]: r["data"] for r in tables[I.PRICE_BOOK_TABLE].rows if "_alias_of" not in r["data"]}
    inflow = {r["key"][0]: r["data"] for r in tables[I.INFLOW_TABLE].rows if "_alias_of" not in r["data"]}
    matched = {}
    for p in R.PRODUCT_MASTER:
        name = p.get("inflow_product_name")
        if name:
            matched.setdefault(name, []).append(p["ftl_product_code"])
    assert len(matched) == 98
    for item in R.INFLOW_SNAPSHOT["items"]:
        name, cents = item["product_name"], _cents(item["price_cad"])
        assert inflow[name]["price_cad_cents"] == cents, name  # the reference table keeps inFlow's own price
        for code in matched.get(name, []):
            assert book[code]["price_cad_cents"] == cents, (code, name)  # inFlow wins in the price book
            assert inflow[name]["price_book_code"] in matched[name]
        if name not in matched:
            assert name not in book and not inflow[name]["price_book_code"]  # inFlow-only: not quotable, held by the legacy engine too
            assert R.resolve_master_row(name) is None or name.startswith(("2T_UNIVERSAL_CAR_DOOR", "2C_UNIVERSAL_CAR_DOOR"))


def test_price_source_and_category_are_filled():
    rows = _csv("ftl-quote-price-book.csv")
    assert all(r["source"] and r["category"] and r["uom"] for r in rows)
    assert {r["category"] for r in rows} <= {"door_operator", "clutch", "panel_adaptor", "car_door_panel", "roller_guide", "governor",
                                              "car_safety", "door_protective_device", "door_tools", "other"}
    assert [r["code"] for r in rows if not r["price_cad"]] == ["WRG_MOTION_GEAR150HD"]  # no approved price: a hold, never a guess
    assert {r["price_basis"] for r in rows} == {"inflow", "price_book", "master", "human_quote"}
    by = {r["code"]: r for r in rows}
    assert by["SGV2_DOOR_TOOLS"]["price_cad"] == "698.50" and by["SGV2_CAR_DOOR_RESTRICTOR"]["price_cad"] in ("0.00", "0")


def test_legacy_price_rewrites_are_aliases(tables):
    by_key = {r["key"][0]: r["data"] for r in tables[I.PRICE_BOOK_TABLE].rows}
    # operators / clutches _LH/_RH -> _L/_R, adaptors _DP_ -> _PANEL_ADAPTOR_, the v1.1 renames, the long legacy universal-panel string
    assert by_key["SGV2_DOOR_OP_2T42_LH"]["_alias_of"] == "SGV2_DOOR_OP_2T42_L"
    assert by_key["OL35_TENSION_SHEAVE_SWINGARM"]["_alias_of"] == "WG_OL35_TENSION_SHEAVE_SWINGARM"
    assert by_key["WG_OL100_GOVERNOR_RE_LH/RH"]["_alias_of"] == "WG_OL100_GOVERNOR_RE_LH"
    long_name = next(k for k in by_key if k.startswith("2C_UNIVERSAL_CAR_DOOR_PANEL - 42 X 84") and "CAR_LANDING" in k)
    assert R.canonical_code(long_name) == by_key[long_name]["_alias_of"]
    for old in (r["key"][0] for r in tables[I.PRICE_BOOK_TABLE].rows if "_alias_of" in r["data"] and "CAR_LANDING" not in r["key"][0]):
        new = by_key[old]["_alias_of"]
        assert R.canonical_code(old) in (new, old), (old, new)


# ------------------------------------------------------------------ freight and recommendations
def test_freight_table_matches_the_legacy_classifier(tables):
    from app.ftl.quote_estimator import quote_controls as qc

    t = {r["key"][0]: r["data"] for r in tables[I.FREIGHT_TABLE].rows}
    assert t["gta"]["rate_cad_cents"] == 37500 and t["within_150km"]["rate_cad_cents"] == 45000 and t["M"]["kind"] == "postal_prefix"
    for place, d in t.items():
        if d["kind"] != "place":
            continue
        zone, _ = qc.classify_ship_to(f"Ship to {place.title()}, ON")
        if zone != "unknown":  # a few names appear in both lists / overlap (st. catharines spellings): the classifier's verdict must agree where it decides
            assert zone == d["zone"], place
        assert d["rate_cad_cents"] == t[d["zone"]]["rate_cad_cents"]
    assert "calgary" not in t  # an unlisted place has no row: manual freight review, never guessed


def test_recommendations_match_the_legacy_rules(tables):
    from app.ftl.quote_estimator import quote_variants as qv

    t = {r["key"][0]: r["data"] for r in tables[I.RECOMMENDATIONS_TABLE].rows}
    for rule in qv.RECOMMENDATION_RULES:
        assert str(t[rule["key"]]["quote"]) == "2" and set(t[rule["key"]]["rule_ids"].split()) == set(rule["rules"]), rule["key"]
    assert set(t["alternate_car_doors"]["rule_ids"].split()) == {"QUOTE-003", "DOOR-004", "DOOR-006"} and str(t["alternate_car_doors"]["quote"]) == "3"


# ------------------------------------------------------------------ rule books
def test_every_rule_id_is_citable(rulebooks):
    keys = [r["rule_key"] for r in rulebooks["ftl-rulebook"].rows]
    assert len(keys) == len({k.upper() for k in keys})  # unique: nothing silently dropped as a duplicate
    legacy = ({r["rule_id"] for r in _json("decision_rules.json")} | {r["trigger_id"] for r in _json("review_triggers.json")}
              | {r["issue_id"] for r in _json("conflicts.json")} | {r["source_id"] for r in _json("source_register.json")}
              | {r["test_id"] for r in _json("training_examples.json")})
    assert legacy <= set(keys)
    # every id the legacy estimator cites in code exists in the rule books
    have = set(keys) | {r["rule_key"] for r in rulebooks["ftl-overrides"].rows}
    cited = set()
    for f in ("agent.py", "quote_controls.py", "quote_variants.py"):
        text = (LEGACY / f).read_text(encoding="utf-8")
        for m in re.finditer(r"""(?:cite_rule|cite_trigger|cite_conflict)\(\s*["']([A-Z]+-?\d+|I-\d+)["']""", text):
            cited.add(m.group(1))
        for m in re.finditer(r"""rules\s*=\s*\[([^\]]+)\]""", text):
            cited.update(re.findall(r"""["']([A-Z]+-\d{3}|I-\d{3})["']""", m.group(1)))
    assert cited, "the pattern found no cited ids"
    # SRC-001 (survey contact / address mismatch) is cited by the legacy code but is in no rule book: reported to FTL, not invented here
    assert sorted(i for i in cited if i not in have) == ["SRC-001"]


def test_open_conflicts_are_imported_as_open(rulebooks):
    legacy = {c["issue_id"]: c for c in _json("conflicts.json")}
    imported = {r["rule_key"]: r for r in rulebooks["ftl-rulebook"].rows if r["extra"]["_table"] == "Conflicts"}
    assert set(imported) == set(legacy)
    opened = {k for k, c in legacy.items() if (c.get("status") or "").upper() == "OPEN"}
    assert len(opened) == 8
    assert {k for k, r in imported.items() if r["status"] == "open"} == opened
    for k in opened:
        assert imported[k]["extra"]["status_raw"] == "OPEN"
    assert {r["status"] for k, r in imported.items() if k not in opened} <= {"resolved", "controlled", "active"}  # nothing else became open


def test_overrides_take_precedence_in_order(specs, rulebooks):
    order = list(specs)
    assert order.index("ftl-overrides") < order.index("ftl-rulebook")
    over = {r["rule_key"] for r in rulebooks["ftl-overrides"].rows}
    assert {"DOOR-005", "DOOR-006", "RT-004", "HIST-001"} <= over
    hist = next(r for r in rulebooks["ftl-overrides"].rows if r["rule_key"] == "HIST-001")
    assert "owner decision" in str(hist).lower() and "confirmation pending" in str(hist).lower()  # source recorded honestly
    book = {r["rule_key"]: r for r in rulebooks["ftl-rulebook"].rows}
    assert {"DOOR-005", "DOOR-006", "RT-004"} <= set(book)  # the same ids exist in the book; the override wins by resource order


def test_training_examples_are_examples(rulebooks):
    ex = [r for r in rulebooks["ftl-rulebook"].rows if r["extra"]["_table"] == "Training Examples"]
    assert [r["rule_key"] for r in ex] == [f"T-{i:03d}" for i in range(1, 17)] and {r["category"] for r in ex} == {"example"}
    cases = json.loads((G.ASSETS / "ftl-training-cases.json").read_text(encoding="utf-8"))
    assert [c["id"] for c in cases] == [r["rule_key"] for r in ex]


def test_composite_keys_like_the_qualify_recipe(rulebooks):
    keys = {r["rule_key"] for r in rulebooks["ftl-rulebook"].rows}
    assert any(k.startswith("SGV2 / 1S / ") for k in keys)
    assert "Project / Customer legal name" in keys


def test_no_embeddings():
    assert build_embedder("none") is None
