"""Offline tests for scripts/agent-builder-rfq-quote.py and contracts/agent-builder/quote/mapping.rfq-787372d8.json (no network, no login)."""
import importlib.util
import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("rfqq", ROOT / "scripts" / "agent-builder-rfq-quote.py")
q = importlib.util.module_from_spec(spec)
spec.loader.exec_module(q)
CONTROLS = q.controls_from_snapshot()
NAMES = {cid: c["label"] for cid, c in CONTROLS.items()}


def test_mapping_matches_real_form_fixture():
    problems, _ = q.check_mapping(CONTROLS)
    assert problems == []


def test_names_kept_and_no_calculated_mapped():
    node = q.quote_node()["form"]
    mapped = {m["controlJsonId"] for m in node["mapping"]} | {c["columnJsonId"] for m in node["mapping"] for c in m.get("columns", [])}
    assert not [cid for cid in mapped if CONTROLS[cid]["type"] == "CALCULATED"]
    # every Total and line Subtotal control is left to the form
    calc = {cid for cid, c in CONTROLS.items() if c["type"] == "CALCULATED"}
    assert len(calc) == 6 and not (calc & mapped)


def test_every_quote_control_is_mapped_except_qualify_ones():
    node = q.quote_node()["form"]
    mapped = {m["controlJsonId"] for m in node["mapping"]} | {node["numberSeries"]["controlJsonId"]} | {d["controlJsonId"] for d in node["numberSeries"]["derived"]}
    left = {NAMES[c] for c, v in CONTROLS.items() if v["parent"] is None and v["type"] not in ("CALCULATED", "TABLE", "DYNAMIC_TABLE") and c not in mapped}
    left |= {NAMES[c] for c, v in CONTROLS.items() if v["parent"] is None and v["type"] == "TABLE" and c not in mapped}
    assert left == {"Project type", "Project", "Flags", "Reasoning", "Matched Items", "Excluded Items"}


def test_number_series_not_also_mapped_and_variants_follow_s2():
    node = q.quote_node()
    ns = node["form"]["numberSeries"]
    fixture = json.loads((ROOT / "contracts/agent-builder/fixtures/node-settings/quote.agent-node.json").read_text())
    assert ns == fixture["form"]["numberSeries"]          # same series + derived block as the frozen engine fixture
    assert ns["derived"] == [
        {"controlJsonId": "887ec319-7230-45b8-9ff7-3c1bcfdc185d", "suffix": "Q2", "whenPath": "quotes[1].status", "whenEquals": "generated"},
        {"controlJsonId": "ca0b3eb4-4168-4bfd-bd82-ad2add9f73fd", "suffix": "Q3", "whenPath": "quotes[2].status", "whenEquals": "generated"}]
    direct = {m["controlJsonId"] for m in node["form"]["mapping"]}
    assert not direct & {"f92907e6-bc36-4036-841e-eb380b09b647", "887ec319-7230-45b8-9ff7-3c1bcfdc185d", "ca0b3eb4-4168-4bfd-bd82-ad2add9f73fd"}
    assert not [m for m in node["form"]["mapping"] if m["path"].endswith("order_number")]
    by_path = {m["path"]: m for m in node["form"]["mapping"]}
    assert by_path["quotes[0].lines"]["controlJsonId"].startswith("6ad71f44")
    assert by_path["quotes[1].lines"]["controlJsonId"].startswith("b606abb6")
    assert by_path["quotes[2].lines"]["controlJsonId"].startswith("c471da41")
    for i, subs in enumerate([("4b1191f7", "df488a83", "95d9df8e", "c5867d57", "f4eeaba6"), ("9f443c6a", "bb24b4a6", "5d173b26", "ba538612", "f1563df1"), ("0b9d0d8f", "4a97aa88", "aa9f2aff", "a71501c3", "bdbe0ca1")]):
        got = [by_path[f"quotes[{i}].{n}"]["controlJsonId"][:8] for n in ("subtotal", "freight", "hst", "discount", "remarks")]
        assert got == list(subs)
    assert q.quote_node()["form"]["protectedFields"] == [by_path[f"header.{k}"]["controlJsonId"] for k in ("company_name", "contact", "email")]


def simulate_mapper(node_form, output):
    """Minimal port of the mapper's field/table rules (array-index paths, skip calculated, empty rows dropped, protected fields)."""
    def get(obj, path):
        for part in re.findall(r"[^.\[\]]+|\[\d+\]", path):
            if part.startswith("["):
                obj = obj[int(part[1:-1])]
            else:
                obj = obj[part]
        return obj
    data = {}
    for m in node_form["mapping"]:
        try:
            v = get(output, m["path"])
        except (KeyError, IndexError):
            continue
        if CONTROLS[m["controlJsonId"]]["type"] == "CALCULATED":
            continue
        if m["kind"] == "table":
            rows = []
            for row in v:
                cells = {c["columnJsonId"]: ("" if row.get(c["path"]) is None else str(row.get(c["path"]))) for c in m["columns"]}
                if any(x.strip() for x in cells.values()):
                    rows.append(cells)
            if rows:
                data[m["controlJsonId"]] = rows
        elif v is not None:
            data[m["controlJsonId"]] = str(v)
    return data


def sample_output():
    line = {"line_no": 1, "code": "DOOR-001", "description": "Door", "qty": 2, "unit_price": 10.5, "discount": 0, "line_total": 21}
    variants = [{"variant": 1, "lines": [line], "subtotal": 21, "freight": 5, "hst": 3.38, "discount": 0, "total": 29.38, "remarks": "r1", "order_number": ""},
                {"variant": 2, "lines": [], "status": "no_valid_option", "subtotal": 0, "freight": 0, "hst": 0, "discount": 0, "remarks": "", "order_number": "X-Q2"},
                {"variant": 3, "lines": [], "subtotal": 0, "freight": 0, "hst": 0, "discount": 0, "remarks": "", "order_number": "X-Q3"}]
    return {"quotes": variants, "header": {"company_name": "Acme", "contact": "A B", "email": "a@example.com", "phone": "1", "date": "2026-01-01", "billing_address": "b", "shipping_address": "s", "invoice_type": "T", "payment_terms": "N30"}}


def test_simulated_mapping_lands_on_the_right_controls():
    data = simulate_mapper(q.quote_node()["form"], sample_output())
    assert data["49401369-700d-487a-b3ae-ea217f239817"] == "Acme"
    rows = data["6ad71f44-8302-46fe-a491-62966a4af4ee"]
    assert rows == [{"047d1a34-a33c-4ded-afe0-52f9fa163ed9": "1", "b34b2c37-10ed-462c-98f9-13cef3f8cf47": "DOOR-001", "9a3b03e2-8caa-4042-8de2-4fb4da9dc308": "Door",
                     "850cb9bd-1f7f-49ef-856d-0b7cbf52c2eb": "2", "7c2ca373-e5c0-465b-a4cf-eb33d277a9ca": "10.5", "e8a82390-3876-427b-ae19-675954b7b196": "0"}]
    assert "b606abb6-7d81-4047-ab78-efe0b26b550b" not in data       # an empty variant writes no rows (the real mapper empties the table on a rerun)
    assert data["4b1191f7-077f-4f96-b179-74bb36db4827"] == "21" and data["df488a83-0efb-4f8a-883d-0b2dc20c92eb"] == "5"
    assert not any(CONTROLS.get(k, {}).get("type") == "CALCULATED" for k in data)


def test_node_follows_s2_settings():
    n = q.quote_node()
    assert (n["agentSlug"], n["versionPolicy"], n["timeoutSec"], n["runMode"]) == ("ftl-quote", "latest", 900, "auto")
    assert n["inputs"]["steps"] == {"qualify": q.QUALIFY_ID} and n["inputs"]["attachments"] == "all"
    assert n["scoring"] == {"confidencePath": "confidence", "reviewBelow": 0.6}
    d = n["display"]
    assert (d["headlineAmountPath"], d["referencePath"], d["tabTitle"]) == ("quote_1_total", "estimate_number", "Quote Estimator")
    assert (d["insightPath"], d["projectPath"]) == ("ai_insight", "project_name")
    assert n["onFailed"]["ruleId"] == q.R["noquote"] and n["outcomes"]["NO_QUOTE"] == q.R["noquote"]


def test_node_validates_against_the_frozen_schema():
    jsonschema = pytest.importorskip("jsonschema")
    from referencing import Registry, Resource
    d = ROOT / "contracts" / "agent-builder"
    reg = Registry().with_resource("display.schema.json", Resource.from_contents(json.loads((d / "display.schema.json").read_text())))
    schema = json.loads((d / "node-settings.schema.json").read_text())
    jsonschema.Draft202012Validator(schema, registry=reg).validate(q.quote_node())


def test_clone_transform_routes_and_is_pure():
    clone, legacy = q.synthetic_clone(), q.synthetic_legacy()
    out, _ = q.build_quote(clone, legacy)
    assert clone == q.synthetic_clone()
    rules = {q.pick(r, "id"): r for r in q.rules_of(out)}
    assert all(q.pick(rules[i], "toBlockId") == q.QUOTE_ID for i in ("h1", "h3", "h5"))
    assert [q.pick(rules[i], "proceedAction") for i in ("h1", "h3", "h5")] == ["Send to Quote", "QUALIFY", "Send to Quote"]
    qv = q.pick(legacy["blocks"][0], "id")
    assert q.pick(rules[q.R["quoted"]], "toBlockId") == qv and q.pick(rules[q.R["review"]], "toBlockId") == qv
    assert q.pick(rules[q.R["noquote"]], "toBlockId") == "hr"
    assert q.validate(out) == []


def test_refuses_unexpected_inputs():
    out, _ = q.build_quote(q.synthetic_clone(), q.synthetic_legacy())
    with pytest.raises(q.QuoteError):
        q.build_quote(out, q.synthetic_legacy())
    with pytest.raises(q.QuoteError):
        q.build_quote(q.synthetic_clone(), {"blocks": [], "rules": []})


# ---------------------------------------------------------------- v2: against the real output schema (contracts/agent-builder/quote/output.schema.json)
SCHEMA = json.loads(q.SCHEMA_FILE.read_text())


def test_every_mapped_and_display_path_exists_in_the_output_schema():
    assert q.schema_path_problems(q.node_paths(q.quote_node())) == []
    assert q.schema_path_problems(["quotes[0].lines[0].line_no", "ship_to_place.x"]) == ["ship_to_place.x"]  # line_no exists (the # column), a scalar has no child
    lines = {m["path"]: m for m in q.quote_node()["form"]["mapping"]}
    assert [lines[f"quotes[{i}].lines"]["columns"][0]["path"] for i in range(3)] == ["line_no"] * 3
    assert [lines[f"quotes[{i}].lines"]["columns"][0]["columnJsonId"][:8] for i in range(3)] == ["047d1a34", "9473b965", "e71cafd1"]


def test_agent_copy_of_the_schema_equals_the_contract_copy():
    agent = ROOT / "services/agents/app/agent_builder/builtin/ftl-quote/output.schema.json"
    assert json.loads(agent.read_text()) == SCHEMA


def test_computed_fields_are_the_ones_the_mapper_writes():
    item = SCHEMA["properties"]["quotes"]["items"]["properties"]
    for k in ("freight", "subtotal", "hst", "total"):
        assert "computed" in item[k], k       # the platform computes them: the mapper writes the stored number, never recomputes
    assert "computed" in item["lines"]["items"]["properties"]["line_total"]
    assert "computed" in SCHEMA["properties"]["quote_1_total"] and "computed" in SCHEMA["properties"]["release_status"]
    assert "computed" not in item["discount"] and "computed" not in item["remarks"]
    # the Freight controls take the computed number: plain NUMBER controls, not CALCULATED
    by_path = {m["path"]: m for m in q.quote_node()["form"]["mapping"]}
    for i, cid in enumerate(("df488a83", "bb24b4a6", "4a97aa88")):
        c = by_path[f"quotes[{i}].freight"]["controlJsonId"]
        assert c.startswith(cid) and CONTROLS[c]["type"] == "NUMBER"


def test_ship_to_place_is_not_mapped_and_no_form_control_fits():
    assert "ship_to_place" in SCHEMA["required"]
    assert not [m for m in q.quote_node()["form"]["mapping"] if m["path"].startswith("ship_to_place")]
    assert not [c for c in CONTROLS.values() if re.search(r"place|ship.?to|city|zone", c["label"], re.I)]   # only "Shipping Address" exists, which is header.shipping_address


def test_a_sample_built_from_the_schema_maps_cleanly():
    out = sample_output()
    out["ship_to_place"] = "Toronto"
    data = simulate_mapper(q.quote_node()["form"], out)
    assert data["df488a83-0efb-4f8a-883d-0b2dc20c92eb"] == "5"
    assert not any(v == "Toronto" for v in data.values())


# ---------------------------------------------------------------- Product single-select
def test_guard_rejects_unknown_codes_and_accepts_listed_ones_case_insensitively():
    opts = ["SGV2_DOOR_OP_2T42_L", " Governor "]
    assert q.single_select_guard(opts, "sgv2_door_op_2t42_l") == "SGV2_DOOR_OP_2T42_L"
    assert q.single_select_guard(opts, "governor") == "Governor"
    assert q.single_select_guard(opts, "NOT_A_CODE") is None


def test_price_book_vs_options_report_lists_missing_codes():
    rows = q.price_book_rows()
    priced = [r for r in rows if r.get("price_cad")]
    assert priced and all(r["code"] for r in priced)
    opts = [r["code"] for r in priced[:-2]]
    rep = q.product_option_report(opts, rows)
    assert rep["missing_codes"] == sorted(r["code"] for r in priced[-2:]) and rep["by_key"]["code"] == len(priced) - 2
    assert q.product_option_report([r["code"] for r in priced], rows)["missing_codes"] == []


def test_the_form_fixture_has_no_product_options_so_the_real_comparison_needs_the_live_form():
    for cid in ("b34b2c37-10ed-462c-98f9-13cef3f8cf47", "078daba5-6940-4f53-a76b-135328a0bab5", "9399c3f5-af62-4e38-8674-e7feff48ef22"):
        assert CONTROLS[cid]["type"] == "SINGLE_SELECT" and CONTROLS[cid]["options"] is None


def test_engine_guards_table_cell_single_selects():
    """Pointer test: the engine applies GuardCell to table cells (Product). The behaviour itself is tested in the .NET project (AgentOutputMapperTests)."""
    src = (ROOT / "services/api/src/Modules/Workflow/Workflow.Infrastructure/Services/AgentOutputMapper.cs").read_text()
    body = src.split("private static string? FormatTable", 1)[1].split("ReadCellByName", 1)[0]
    assert "GuardCell(" in body


def test_derived_numbers_are_in_the_engine_and_the_schema_contract():
    src = (ROOT / "services/api/src/Modules/Workflow/Workflow.Infrastructure/Services/AgentOutputMapper.cs").read_text()
    assert "series.Derived" in src and "WhenMet" in src


def test_line_number_column_mapped_in_all_three_line_tables():
    tables = [m for m in q.quote_node()["form"]["mapping"] if m["kind"] == "table"]
    assert len(tables) == 3
    hash_cols = {"047d1a34-a33c-4ded-afe0-52f9fa163ed9", "9473b965-4fa3-41ed-a4ad-61c5c831b8a1", "e71cafd1-d0e8-474a-a2a5-d9f444246b9a"}
    got = {c["columnJsonId"] for m in tables for c in m["columns"] if c["path"] == "line_no"}
    assert got == hash_cols and all(CONTROLS[c]["label"] == "#" for c in got)
    assert SCHEMA["properties"]["quotes"]["items"]["properties"]["lines"]["items"]["properties"]["line_no"]["computed"] == "index + 1"
