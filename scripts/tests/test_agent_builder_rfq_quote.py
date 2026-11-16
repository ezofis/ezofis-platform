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


# ---------------------------------------------------------------- apply / rollback against a fake nonprod (no network, no login)
WID = q.DEFAULT_WORKFLOW_ID
LEGACY_WID = "11111111-0000-4000-8000-000000000001"


class FakeSession:
    """Stands in for part2.Session: an in-memory API. Records every call so tests can assert what was (not) written."""

    def __init__(self, *, status=0, published_agents=("document-preparation", "ftl-qualify", "ftl-quote"), instances=(), put_code=200, mangle=None, visible=(WID, LEGACY_WID), clone=None):
        self.calls = []
        self.visible = set(visible)          # ids this login may see: the API hides the rest from the list and answers 404 by id
        self.wf = {"id": WID, "name": q.GENERIC_NAME, "formId": q.FORM_ID, "status": status, "workflowJson": json.dumps(clone if clone is not None else q.synthetic_clone())}
        self.legacy = {"id": LEGACY_WID, "name": q.LEGACY_NAME, "formId": q.FORM_ID, "status": 1, "workflowJson": json.dumps(q.synthetic_legacy())}
        self.agents = [{"slug": s, "status": "active", "current_version": 1} for s in published_agents]
        self.instances, self.put_code, self.mangle = list(instances), put_code, mangle

    def call(self, method, path, body=None, **kw):
        self.calls.append((method, path))
        if method == "GET" and path == "/Workflows":
            # real shape: ListWorkflowsQueryResult(Items) -> {"items": [{id, name, description, status, triggerType, version, createdAtUtc, ...}]}
            rows = [{"id": i, "name": n, "description": None, "status": st, "triggerType": 0, "version": 1, "createdAtUtc": "2026-11-14T00:00:00Z"}
                    for i, n, st in ((WID, q.GENERIC_NAME, self.wf["status"]), (LEGACY_WID, q.LEGACY_NAME, 1)) if i in self.visible]
            return 200, {"items": rows}
        if method == "GET" and path == f"/Workflows/{WID}":
            return (200, self.wf) if WID in self.visible else (404, None)
        if method == "GET" and path == f"/Workflows/{LEGACY_WID}":
            return (200, self.legacy) if LEGACY_WID in self.visible else (404, None)
        if method == "GET" and path.startswith("/Workflows/") and not path.endswith("/instances"):
            return 404, None
        if method == "GET" and path.startswith("/form/"):
            return 404, None                                    # live form not readable: the snapshot is used
        if method == "GET" and path.startswith("/agent-builder/agents"):
            return 200, {"agents": self.agents}
        if method == "GET" and path.endswith("/instances"):
            return 200, self.instances
        if method == "PUT" and path == f"/Workflows/{WID}":
            if self.put_code in (200, 204):
                saved = json.loads(json.dumps(body))
                if self.mangle:
                    self.mangle(saved)
                self.wf["workflowJson"] = json.dumps(saved)
            return self.put_code, None
        raise AssertionError(f"unexpected call {method} {path}")

    def writes(self):
        return [c for c in self.calls if c[0] not in ("GET",)]


@pytest.fixture()
def part2(monkeypatch, tmp_path):
    p2 = q.load_part2()
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path / "bk"))
    monkeypatch.delenv("FORCE", raising=False)
    monkeypatch.delenv("BACKUP_FILE", raising=False)
    monkeypatch.setattr(p2, "APPLY", False)
    return p2


def run_with(fake, monkeypatch, part2, fn):
    monkeypatch.setattr(part2, "Session", lambda: fake)
    return fn()


def test_plan_is_read_only_and_reports_the_preflight(part2, monkeypatch, capsys):
    fake = FakeSession()
    assert run_with(fake, monkeypatch, part2, lambda: q.plan(None)) == 0
    assert fake.writes() == []
    out = capsys.readouterr().out
    assert "ftl-quote: active v1" in out and "apply would be allowed" in out and "nothing was written to nonprod" in out


def test_plan_flags_an_agent_that_is_not_installed(part2, monkeypatch, capsys):
    fake = FakeSession(published_agents=("document-preparation", "ftl-qualify"))
    assert run_with(fake, monkeypatch, part2, lambda: q.plan(None)) == 1
    assert "ftl-quote is not installed" in capsys.readouterr().out and fake.writes() == []


def test_apply_without_APPLY_writes_nothing(part2, monkeypatch, tmp_path):
    fake = FakeSession()
    assert run_with(fake, monkeypatch, part2, q.apply) == 0
    assert fake.writes() == [] and not (tmp_path / "bk").exists()


def test_apply_writes_backup_then_puts_then_verifies(part2, monkeypatch, tmp_path):
    monkeypatch.setattr(part2, "APPLY", True)
    fake = FakeSession()
    before = json.loads(fake.wf["workflowJson"])
    assert run_with(fake, monkeypatch, part2, q.apply) == 0
    assert fake.writes() == [("PUT", f"/Workflows/{WID}")]
    backups = list((tmp_path / "bk").glob("*.json"))
    assert len(backups) == 1 and json.loads(backups[0].read_text()) == before        # the backup is the workflow as it was
    saved = json.loads(fake.wf["workflowJson"])
    assert any(q.btype(b) == "AGENT" and q.bname(b) == "FTL Quote" for b in q.blocks_of(saved))
    for bid in ("agb-document-preparation", q.QUALIFY_ID):                           # the other agent nodes are unchanged
        assert q.agent_nodes(saved)[bid] == q.agent_nodes(before)[bid]
    assert q.pick(saved["settings"]["publish"], "publishOption") == "DRAFT"


def test_rollback_restores_the_backup(part2, monkeypatch, tmp_path):
    monkeypatch.setattr(part2, "APPLY", True)
    fake = FakeSession()
    before = json.loads(fake.wf["workflowJson"])
    run_with(fake, monkeypatch, part2, q.apply)
    assert run_with(fake, monkeypatch, part2, q.rollback) == 0
    assert json.loads(fake.wf["workflowJson"]) == before


def test_rollback_dry_run_writes_nothing(part2, monkeypatch):
    monkeypatch.setattr(part2, "APPLY", True)
    fake = FakeSession()
    run_with(fake, monkeypatch, part2, q.apply)
    monkeypatch.setattr(part2, "APPLY", False)
    n = len(fake.writes())
    run_with(fake, monkeypatch, part2, q.rollback)
    assert len(fake.writes()) == n


@pytest.mark.parametrize("kwargs, why", [
    ({"status": 1}, "not a draft"),
    ({"published_agents": ("document-preparation", "ftl-qualify")}, "not installed"),
    ({"instances": [{"id": "t1", "status": 1}]}, "Pending/Running"),
])
def test_apply_refuses_and_writes_nothing(part2, monkeypatch, tmp_path, kwargs, why, capsys):
    monkeypatch.setattr(part2, "APPLY", True)
    fake = FakeSession(**kwargs)
    assert run_with(fake, monkeypatch, part2, q.apply) == 1
    assert fake.writes() == [] and not (tmp_path / "bk").exists()
    assert why in capsys.readouterr().out


def test_force_overrides_only_the_in_flight_check(part2, monkeypatch):
    monkeypatch.setattr(part2, "APPLY", True)
    monkeypatch.setenv("FORCE", "1")
    assert run_with(FakeSession(instances=[{"id": "t1", "status": 1}]), monkeypatch, part2, q.apply) == 0
    assert run_with(FakeSession(status=1), monkeypatch, part2, q.apply) == 1


def test_wrong_workflow_id_is_refused(part2, monkeypatch):
    monkeypatch.setenv("WORKFLOW_ID", "00000000-0000-4000-8000-000000000000")
    fake = FakeSession()
    with pytest.raises(SystemExit):
        run_with(fake, monkeypatch, part2, q.apply)
    assert fake.writes() == []


def test_a_failed_put_keeps_the_backup_and_reports(part2, monkeypatch, tmp_path):
    monkeypatch.setattr(part2, "APPLY", True)
    fake = FakeSession(put_code=400)
    assert run_with(fake, monkeypatch, part2, q.apply) == 1
    assert len(list((tmp_path / "bk").glob("*.json"))) == 1


def test_verification_catches_a_server_that_saves_something_else(part2, monkeypatch, capsys):
    monkeypatch.setattr(part2, "APPLY", True)

    def drop_quote_node(saved):
        saved["blocks"] = [b for b in saved["blocks"] if q.bname(b) != "FTL Quote"]
    assert run_with(FakeSession(mangle=drop_quote_node), monkeypatch, part2, q.apply) == 1
    assert "VERIFY FAILED" in capsys.readouterr().out

    def change_qualify(saved):
        next(b for b in saved["blocks"] if b["id"] == q.QUALIFY_ID)["settings"]["agentNode"]["outcomes"]["QUALIFY"] = "other"
    assert run_with(FakeSession(mangle=change_qualify), monkeypatch, part2, q.apply) == 1


def test_non_nonprod_host_is_refused(monkeypatch):
    p2 = q.load_part2()
    monkeypatch.setenv("API_BASE", "https://cloud.ezofis.com/api")
    with pytest.raises(SystemExit):
        p2.api_base()
    monkeypatch.setenv("API_BASE", "https://dev.ezofis.com/api")
    assert p2.api_base() == "https://dev.ezofis.com/api"


def test_agents_report_and_in_flight_helpers():
    assert q.agents_report({"agents": [{"slug": "ftl-quote", "status": "active", "current_version": 3}]})["ftl-quote"] == {"status": "active", "version": 3}
    assert q.agents_report({"agents": []})["ftl-quote"] is None
    assert q.instances_in_flight([{"status": 3}, {"status": 1}, {"status": 0}]) == 2


# ---------------------------------------------------------------- workflow lookup (id first, name only a fallback, informative failure)
def test_lookup_by_id_does_not_need_the_list(part2, monkeypatch):
    fake = FakeSession()
    wf, wid = q.resolve_workflow(fake, part2, q.GENERIC_NAME, WID)
    assert wid == WID and wf["name"] == q.GENERIC_NAME
    assert ("GET", "/Workflows") not in fake.calls


def test_lookup_checks_the_name_of_the_workflow_it_found_by_id():
    fake = FakeSession()
    fake.wf["name"] = "Something else"
    with pytest.raises(SystemExit, match=r"expected 'RFQ Process \(generic\)'"):
        q.resolve_workflow(fake, q.load_part2(), q.GENERIC_NAME, WID)


def test_lookup_falls_back_to_the_list_by_name_when_the_id_is_unknown(part2):
    wf, wid = q.resolve_workflow(FakeSession(), part2, q.GENERIC_NAME, "99999999-0000-4000-8000-000000000009")
    assert wid == WID


def test_invisible_workflow_fails_with_counts_names_and_the_access_reason_but_no_ids(part2, capsys):
    fake = FakeSession(visible=(LEGACY_WID,))                 # a login that cannot see the clone: not in the list, 404 by id
    with pytest.raises(SystemExit) as e:
        q.resolve_workflow(fake, part2, q.GENERIC_NAME, WID)
    msg = str(e.value)
    assert "found 0" in msg and "1 workflow(s)" in msg and "RFQ Process" in msg and "may access" in msg and "TENANT_ID" in msg
    assert LEGACY_WID not in msg and WID not in msg
    assert "HTTP 404" in capsys.readouterr().err


def test_empty_list_message():
    class Empty(FakeSession):
        def call(self, method, path, body=None, **kw):
            return (200, {"items": []}) if (method, path) == ("GET", "/Workflows") else (404, None)
    with pytest.raises(SystemExit, match=r"0 workflow\(s\)"):
        q.resolve_workflow(Empty(), q.load_part2(), q.GENERIC_NAME, None)


def test_list_items_accepts_the_real_and_older_shapes():
    assert q.list_items({"items": [{"name": "a"}]}) == [{"name": "a"}]
    assert q.list_items([{"name": "a"}]) == [{"name": "a"}]
    assert q.list_items({"Items": 1}) == [] and q.list_items(None) == []


def test_plan_runs_when_only_the_clone_is_visible_by_id(part2, monkeypatch):
    monkeypatch.setenv("LEGACY_WORKFLOW_ID", LEGACY_WID)
    fake = FakeSession()
    assert run_with(fake, monkeypatch, part2, lambda: q.plan(None)) == 0
    assert ("GET", "/Workflows") not in fake.calls and fake.writes() == []


# ---------------------------------------------------------------- Product / Invoice Type options: the shapes the form builder writes
def col(cid, typ="SINGLE_SELECT", specific=None, lookup=None, name=None):
    return {"id": cid, "name": name or cid, "type": typ, "settings": {"specific": specific or {}, "lookupSettings": lookup or {}}}


def form_with(products, *, invoice=None):
    """A form JSON shaped like the builder's: panels[].fields[], table columns in settings.specific.tableColumns (ids are the real control ids)."""
    cols = {"6ad71f44-8302-46fe-a491-62966a4af4ee": "b34b2c37-10ed-462c-98f9-13cef3f8cf47", "b606abb6-7d81-4047-ab78-efe0b26b550b": "078daba5-6940-4f53-a76b-135328a0bab5",
            "c471da41-8ee6-40ce-b3c5-75163847f071": "9399c3f5-af62-4e38-8674-e7feff48ef22"}
    fields = [{"id": t, "label": "Line Item", "type": "TABLE", "settings": {"specific": {"tableColumns": [products(c)]}}} for t, c in cols.items()]
    fields.append({"id": "70e078f3-77b3-450a-8618-11187b7a5162", "label": "Invoice Type", "type": "SINGLE_SELECT", "settings": {"specific": {"customOptions": "Quote,Estimate"}}} if invoice is None else invoice)
    return {"formJson": json.dumps({"panels": [{"fields": fields}]})}


def test_read_options_static_comma_newline_array_and_default_source():
    assert q.read_options(col("c", specific={"customOptions": "A, B ,, C"}))["options"] == ["A", "B", "C"]
    r = q.read_options(col("c", specific={"customOptions": "Acme, Inc.\r\nBeta", "separateOptionsUsing": "NEWLINE"}))
    assert r["options"] == ["Acme, Inc.", "Beta"] and "new lines" in r["note"]
    assert q.read_options(col("c", specific={"options": ["X", {"label": "Y"}, {"value": "Z"}]}))["options"] == ["X", "Y", "Z"]
    assert q.read_options(col("c", specific={"customOptions": "A,B", "optionsType": "CUSTOM"}))["source"] == "CUSTOM"
    assert q.read_options(col("c", lookup={"optionsSource": "LOOKUP"}, specific={"customOptions": "A"}))["options"] == ["A"]


@pytest.mark.parametrize("specific, lookup, source", [
    ({"optionsType": "MASTER", "masterFormId": "42", "masterFormColumn": "Product"}, {}, "MASTER"),
    ({"optionsSource": "REPOSITORY"}, {}, "REPOSITORY"),
    ({"optionsType": "PREDEFINED"}, {}, "PREDEFINED"),
    ({}, {"optionsSource": "MASTER", "x": 1}, "MASTER"),
    ({"optionsType": "USER_LIST"}, {}, "USER_LIST"),
])
def test_dynamic_sources_are_reported_not_guessed(specific, lookup, source):
    r = q.read_options(col("c", specific=specific, lookup=lookup))
    assert r["options"] is None and r["source"] == source and "dynamic source" in r["note"]


def test_options_are_read_from_table_columns_of_a_live_shaped_form():
    ctl = q.controls_from_form_json(form_with(lambda cid: col(cid, specific={"customOptions": "SGV2_DOOR_OP_2T42_L,SGV2_DOOR_OP_2T42_R"})))
    for cid in ("b34b2c37-10ed-462c-98f9-13cef3f8cf47", "078daba5-6940-4f53-a76b-135328a0bab5", "9399c3f5-af62-4e38-8674-e7feff48ef22"):
        assert ctl[cid]["options"] == ["SGV2_DOOR_OP_2T42_L", "SGV2_DOOR_OP_2T42_R"] and ctl[cid]["parent"]
    assert ctl["70e078f3-77b3-450a-8618-11187b7a5162"]["options"] == ["Quote", "Estimate"]
    assert not [x for x in q.options_report(ctl) if "NO inline" in x]


def test_diagnostics_print_keys_and_truncated_json_when_options_are_not_inline():
    ctl = q.controls_from_form_json(form_with(lambda cid: col(cid, specific={"optionsType": "MASTER", "masterFormId": "42", "masterFormColumn": "Product", "pad": "x" * 5000})))
    rep = q.options_report(ctl)
    assert any("NO inline options" in x and "MASTER" in x for x in rep)
    diag = q.options_diagnostics(ctl, limit=400)
    assert any("settings.specific keys" in d and "masterFormId" in d for d in diag)
    assert any("[truncated]" in d for d in diag) and all(len(d) < 1200 for d in diag)


def test_diagnostics_on_the_offline_snapshot_point_to_the_live_form():
    assert any("no raw control" in d for d in q.options_diagnostics(CONTROLS))


def book(rows):
    return [{"code": c, "description": d, "sku": k, "aliases": "", "price_cad": "1.00"} for c, d, k in rows]


ROWS = book([("OP_1", "Door operator 42 LH", "1039A01"), ("OP_2", "Door operator 42 RH", "1039A02"), ("GOV", "Governor", "G1")])


def test_report_options_are_codes():
    r = q.product_option_report(["op_1", " OP_2 ", "GOV"], ROWS)
    assert r["best_key"] == "code" and r["missing_codes"] == [] and "price-book `code`" in r["emit"] and r["by_key"]["code"] == 3


def test_report_options_are_descriptions_and_what_the_agent_must_emit():
    r = q.product_option_report(["Door operator 42 LH", "Door operator 42 RH", "Governor"], ROWS)
    assert r["best_key"] == "description" and r["missing_codes"] == [] and r["by_key"]["code"] == 0
    assert "DESCRIPTIONS" in r["emit"] and "from `code` to `description`" in r["emit"]


def test_report_options_are_skus_and_partial_matches_list_the_missing_rows():
    r = q.product_option_report(["1039A01", "G1"], ROWS)
    assert r["best_key"] == "sku" and r["missing_codes"] == ["OP_2"] and "no `sku` field" in r["emit"]
    assert q.product_option_report(["nothing"], ROWS)["best_key"] is None


def test_report_lists_options_that_match_no_row_and_caps_nothing_itself():
    r = q.product_option_report(["OP_1", "OLD_CODE"], ROWS)
    assert r["options_not_in_book"] == ["OLD_CODE"] and r["missing_codes"] == ["GOV", "OP_2"]


def test_real_price_book_against_its_own_codes_matches_by_code_and_descriptions_are_ambiguous():
    rows = q.price_book_rows()
    quotable = [r for r in rows if r["price_cad"]]
    assert q.product_option_report([r["code"] for r in quotable], rows)["best_key"] == "code"
    r = q.product_option_report([r["description"] for r in quotable], rows)
    assert r["best_key"] == "description" and len({r_["description"] for r_ in quotable}) < len(quotable) + 1


class FormFake(FakeSession):
    def __init__(self, form, **kw):
        super().__init__(**kw)
        self.form = form

    def call(self, method, path, body=None, **kw):
        if method == "GET" and path.startswith("/form/"):
            return 200, self.form
        return super().call(method, path, body, **kw)


def test_plan_prints_the_comparison_and_the_emit_advice(part2, monkeypatch, capsys):
    descriptions = [r["description"] for r in q.price_book_rows() if r["price_cad"]][:5]
    fake = FormFake(form_with(lambda cid: col(cid, specific={"customOptions": ",".join(descriptions), "separateOptionsUsing": "COMMA"})))
    run_with(fake, monkeypatch, part2, lambda: q.plan(None))
    out = capsys.readouterr().out
    assert "best key: description" in out and "what the agent must emit" in out and "DESCRIPTIONS" in out and fake.writes() == []


def test_plan_prints_diagnostics_when_the_options_are_dynamic(part2, monkeypatch, capsys):
    fake = FormFake(form_with(lambda cid: col(cid, specific={"optionsType": "MASTER", "masterFormId": "42", "masterFormColumn": "Product"})))
    run_with(fake, monkeypatch, part2, lambda: q.plan(None))
    out = capsys.readouterr().out
    assert "DIAG" in out and "masterFormId" in out and "NOT COMPARED" in out


# ---------------------------------------------------------------- Document Generate re-attached after Quote Verifier
def quote_applied_clone():
    """The clone as it is on nonprod after the 2026-11-16 apply: Quote node in, Quote Verifier --Approve (generate PDF later)--> END."""
    return q.build_quote(q.synthetic_clone(), q.synthetic_legacy())[0]


def test_docgen_is_copied_from_the_legacy_with_its_labels_and_routes_to_end():
    clone, legacy = quote_applied_clone(), q.synthetic_legacy()
    out, notes = q.build_docgen(clone, legacy)
    assert clone == quote_applied_clone() and legacy == q.synthetic_legacy()                    # inputs untouched
    names = {q.bname(b): b for b in q.blocks_of(out)}
    assert q.btype(names["Document Generate Agent"]) == q.DOCGEN_TYPE and q.btype(names[q.APPROVER_NAME]) == "INTERNAL_ACTOR"
    assert q.pick(names["Document Generate Agent"]["settings"], "template") == "t1"           # settings kept
    assert names[q.APPROVER_NAME]["settings"]["users"] == ["u2"]                              # assignees kept
    route = {(q.pick(r, "fromBlockId"), q.pick(r, "toBlockId")): str(q.pick(r, "proceedAction")) for r in q.rules_of(out)}
    qv, dg, qa, end = (q.pick(names[n], "id") for n in ("Quote Verifier", "Document Generate Agent", q.APPROVER_NAME, "Quotation Ready"))
    assert route[(qv, dg)] == "Generate PDF" and route[(dg, qa)] == "Generated" and route[(qa, end)] == "Approve"
    assert (qv, end) not in route                                                              # the temporary rule is gone
    assert q.validate(out) == [] and notes


def test_docgen_changes_nothing_else():
    clone = quote_applied_clone()
    out, _ = q.build_docgen(clone, q.synthetic_legacy())
    assert q.block_sig(clone) < q.block_sig(out) and len(q.block_sig(out)) == len(q.block_sig(clone)) + 2
    removed = q.rule_sig(clone) - q.rule_sig(out)
    assert len(removed) == 1 and next(iter(removed))[3] == q.VERIFIER_END_LABEL
    assert q.agent_nodes(clone) == q.agent_nodes(out)                                          # Document Preparation, FTL Qualify, FTL Quote untouched
    keep = {r for r in q.rule_sig(clone) if r[3] != q.VERIFIER_END_LABEL}
    assert keep <= q.rule_sig(out)


def test_docgen_refuses_when_present_or_when_the_clone_or_legacy_is_not_as_expected():
    out, _ = q.build_docgen(quote_applied_clone(), q.synthetic_legacy())
    with pytest.raises(q.QuoteError, match="already has"):
        q.build_docgen(out, q.synthetic_legacy())
    bad = quote_applied_clone()
    for r in bad["rules"]:
        if q.pick(r, "id") == q.R["verifier_end"]:
            r["proceedAction"] = "Something else"
    with pytest.raises(q.QuoteError, match="edit by hand"):
        q.build_docgen(bad, q.synthetic_legacy())
    no_dg = q.synthetic_legacy()
    no_dg["blocks"] = [b for b in no_dg["blocks"] if q.btype(b) != q.DOCGEN_TYPE]
    with pytest.raises(q.QuoteError):
        q.build_docgen(quote_applied_clone(), no_dg)


def test_build_all_adds_only_what_is_missing_and_is_idempotent():
    fresh, _, steps = q.build_all(q.synthetic_clone(), q.synthetic_legacy())
    assert steps == ["quote", "docgen"] and q.has_quote_node(fresh) and q.has_docgen(fresh)
    mid, _, steps = q.build_all(quote_applied_clone(), q.synthetic_legacy())
    assert steps == ["docgen"] and json.dumps(mid, sort_keys=True) == json.dumps(fresh, sort_keys=True)     # same result whichever state it starts from
    done, notes, steps = q.build_all(fresh, q.synthetic_legacy())
    assert done is None and steps == [] and "nothing to add" in notes[0]


def test_plan_says_what_it_would_add_on_the_already_modified_clone(part2, monkeypatch, capsys):
    fake = FakeSession(clone=quote_applied_clone())
    assert run_with(fake, monkeypatch, part2, lambda: q.plan(None)) == 0
    out = capsys.readouterr().out
    assert "Document Generate + Quotation Approver after Quote Verifier" in out and "the FTL Quote node + its routes" not in out
    assert "Quote Verifier [INTERNAL_ACTOR]  --Generate PDF-->  Document Generate Agent" in out and fake.writes() == []


def test_apply_on_the_modified_clone_adds_docgen_with_backup_and_verification(part2, monkeypatch, tmp_path):
    monkeypatch.setattr(part2, "APPLY", True)
    before = quote_applied_clone()
    fake = FakeSession(clone=before, published_agents=("document-preparation", "ftl-qualify"))     # ftl-quote not needed to add only Document Generate
    assert run_with(fake, monkeypatch, part2, q.apply) == 0
    assert fake.writes() == [("PUT", f"/Workflows/{WID}")]
    backup = next((tmp_path / "bk").glob("*.json"))
    assert json.loads(backup.read_text()) == before
    saved = json.loads(fake.wf["workflowJson"])
    assert q.has_docgen(saved) and q.agent_nodes(saved) == q.agent_nodes(before)
    # a second apply is a no-op: no backup, no write
    n_backups, n_writes = len(list((tmp_path / "bk").glob("*.json"))), len(fake.writes())
    assert run_with(fake, monkeypatch, part2, q.apply) == 0
    assert len(list((tmp_path / "bk").glob("*.json"))) == n_backups and len(fake.writes()) == n_writes


def test_apply_when_everything_is_there_does_nothing_even_if_published(part2, monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(part2, "APPLY", True)
    done = q.build_all(q.synthetic_clone(), q.synthetic_legacy())[0]
    fake = FakeSession(clone=done, status=1, instances=[{"id": "t", "status": 1}])
    assert run_with(fake, monkeypatch, part2, q.apply) == 0
    assert fake.writes() == [] and not (tmp_path / "bk").exists() and "nothing to do" in capsys.readouterr().out


def test_docgen_apply_still_needs_a_draft_and_no_running_tickets(part2, monkeypatch, tmp_path, capsys):
    monkeypatch.setattr(part2, "APPLY", True)
    published = FakeSession(clone=quote_applied_clone(), status=1)
    assert run_with(published, monkeypatch, part2, q.apply) == 1 and published.writes() == [] and "not a draft" in capsys.readouterr().out
    busy = FakeSession(clone=quote_applied_clone(), instances=[{"id": "t", "status": 1}])
    assert run_with(busy, monkeypatch, part2, q.apply) == 1 and busy.writes() == []
    monkeypatch.setenv("FORCE", "1")
    assert run_with(FakeSession(clone=quote_applied_clone(), instances=[{"id": "t", "status": 1}]), monkeypatch, part2, q.apply) == 0


def test_rollback_after_docgen_restores_the_modified_clone(part2, monkeypatch):
    monkeypatch.setattr(part2, "APPLY", True)
    before = quote_applied_clone()
    fake = FakeSession(clone=before)
    run_with(fake, monkeypatch, part2, q.apply)
    assert q.has_docgen(json.loads(fake.wf["workflowJson"]))
    assert run_with(fake, monkeypatch, part2, q.rollback) == 0
    assert json.loads(fake.wf["workflowJson"]) == before


def test_verification_catches_a_server_that_drops_the_docgen_step(part2, monkeypatch, capsys):
    monkeypatch.setattr(part2, "APPLY", True)

    def drop(saved):
        saved["blocks"] = [b for b in saved["blocks"] if q.btype(b) != q.DOCGEN_TYPE]
    assert run_with(FakeSession(clone=quote_applied_clone(), mangle=drop), monkeypatch, part2, q.apply) == 1
    assert "VERIFY FAILED" in capsys.readouterr().out
