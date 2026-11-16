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
    mapped = {m["controlJsonId"] for m in node["mapping"]} | {node["numberSeries"]["controlJsonId"]}
    left = {NAMES[c] for c, v in CONTROLS.items() if v["parent"] is None and v["type"] not in ("CALCULATED", "TABLE", "DYNAMIC_TABLE") and c not in mapped}
    left |= {NAMES[c] for c, v in CONTROLS.items() if v["parent"] is None and v["type"] == "TABLE" and c not in mapped}
    assert left == {"Project type", "Project", "Flags", "Reasoning", "Matched Items", "Excluded Items"}


def test_number_series_not_also_mapped_and_variants_follow_s2():
    node = q.quote_node()
    assert node["form"]["numberSeries"] == {"name": "EST", "controlJsonId": "f92907e6-bc36-4036-841e-eb380b09b647"}
    assert "f92907e6-bc36-4036-841e-eb380b09b647" not in {m["controlJsonId"] for m in node["form"]["mapping"]}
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
