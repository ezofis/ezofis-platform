"""Phase 2 contracts (contracts/agent-builder): every fixture validates against its JSON Schema, the sample output schemas match the
built-in definitions, the sample node settings are consistent, and the fake agents server serves the fixtures. No database, no model."""
import copy
import importlib.util
import json
from pathlib import Path

import pytest
import yaml
from jsonschema import Draft202012Validator
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder"
FIX = ROOT / "fixtures"
BUILTIN = Path(__file__).resolve().parents[2] / "app" / "agent_builder" / "builtin"


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def registry() -> Registry:
    reg = Registry()
    for p in ROOT.glob("*.schema.json"):
        doc = load(p)
        reg = reg.with_resource(doc["$id"], Resource.from_contents(doc))
    return reg


REG = registry()


def validator(schema_file: str, fragment: str = "") -> Draft202012Validator:
    doc = load(ROOT / schema_file)
    schema = {"$ref": f"{doc['$id']}{fragment}"}
    return Draft202012Validator(schema, registry=REG)


def check(v: Draft202012Validator, instance, what: str):
    errors = sorted(v.iter_errors(instance), key=lambda e: list(e.path))
    assert not errors, f"{what}: " + "; ".join(f"{'/'.join(map(str, e.path))}: {e.message[:160]}" for e in errors[:5])


ENVELOPES = sorted((FIX / "envelopes").glob("*.json"))


def test_the_expected_envelope_fixtures_exist():
    names = {p.stem for p in ENVELOPES}
    assert {f"document-preparation.{s}" for s in ("prepared", "partial", "needs_ocr", "failed")} <= names
    assert {f"ftl-qualify.{s}" for s in ("qualify", "needs_review", "disqualify", "review-after-repairs", "failed")} <= names


@pytest.mark.parametrize("path", ENVELOPES, ids=lambda p: p.stem)
def test_envelope_fixtures_validate(path):
    env = load(path)
    check(validator("run-envelope.schema.json"), env, path.name)
    schema_name = env["agent"] + ".output.schema.json"
    if env["output"] is not None:  # accepted outputs validate against the BUILT-IN definition's schema
        built = yaml.safe_load((BUILTIN / f"{env['agent']}.yaml").read_text(encoding="utf-8"))["output"]["json_schema"]
        check(Draft202012Validator(_strip_computed(built)), env["output"], f"{path.name} output vs built-in schema")
    if env["review"] and env["review"]["rejected_output"]:
        assert env["output"] is None  # a rejected output is never an accepted result


def _strip_computed(schema):
    """The built-in schemas use the platform keyword `computed`; JSON Schema ignores unknown keywords, but keep the check explicit."""
    return schema


def test_status_rules_of_the_envelope():
    for path in ENVELOPES:
        e = load(path)
        if e["status"] == "succeeded":
            assert e["output"] is not None and e["error"] is None
        else:
            assert e["output"] is None
        if e["status"] == "failed":
            assert e["error"] and e["outcome"] is None


def test_document_preparation_needs_ocr_routes_to_review_in_the_sample_node():
    node = load(FIX / "node-settings" / "prep.agent-node.json")
    env = load(FIX / "envelopes" / "document-preparation.needs_ocr.json")
    assert env["status"] == "succeeded" and env["outcome"] == "NEEDS_OCR" and env["output"]["status"] == "needs_ocr"
    rule = node["outcomes"][env["outcome"]]
    assert rule == node["onFailed"]["ruleId"] == "r_prep_review"
    # a run that failed outright also goes to the review route
    assert load(FIX / "envelopes" / "document-preparation.failed.json")["status"] == "failed" and node["onFailed"]["policy"] == "route_to_review"


@pytest.mark.parametrize("name", ["prep.agent-node.json", "qualify.agent-node.json", "quote.agent-node.json"])
def test_node_settings_validate(name):
    check(validator("node-settings.schema.json"), load(FIX / "node-settings" / name), name)


def test_node_settings_schema_rejects_mistakes():
    v = validator("node-settings.schema.json")
    good = load(FIX / "node-settings" / "qualify.agent-node.json")
    bad = {
        "unknown key": {**good, "typo": 1},
        "pinned without a version": {k: v_ for k, v_ in good.items() if k != "pinnedVersion"},
        "no outcomes": {**good, "outcomes": {}},
        "lower-case outcome": {**good, "outcomes": {"qualify": "r"}},
        "route_to_review without a rule": {**good, "onFailed": {"policy": "route_to_review"}},
        "bad severity": {**good, "validatorOverrides": {"X": "fatal"}},
        "threshold out of range": {**good, "scoring": {"autoProceedAt": 1.5}},
        "table mapping without columns": {**good, "form": {**good["form"], "mapping": [{"path": "a", "kind": "table", "controlJsonId": "c"}]}},
        "field mapping with columns": {**good, "form": {**good["form"], "mapping": [{"path": "a", "kind": "field", "controlJsonId": "c", "columns": [{"path": "x", "columnJsonId": "y"}]}]}},
        "bad field source": {**good, "inputs": {"fields": {"subject": "somewhere.else"}}},
        "bad slug": {**good, "agentSlug": "Bad Slug"},
        "derived number without a condition": {**good, "form": {**good["form"], "numberSeries": {"name": "EST", "controlJsonId": "c", "derived": [{"controlJsonId": "d", "suffix": "Q2"}]}}},
    }
    for what, doc in bad.items():
        assert list(v.iter_errors(doc)), f"should be rejected: {what}"
    assert not list(v.iter_errors(good))


def test_workflow_excerpt_is_consistent_with_the_node_settings():
    wf = load(FIX / "node-settings" / "rfq-generic.workflow-excerpt.json")
    blocks = {b["Id"]: b for b in wf["Blocks"]}
    rules = {r["Id"]: r for r in wf["Rules"]}
    assert len({r["Id"] for r in wf["Rules"]}) == len(wf["Rules"])
    for bid, b in blocks.items():
        if b["Type"] != "AGENT":
            continue
        node = b["Settings"]["agentNode"]
        check(validator("node-settings.schema.json"), node, bid)
        for outcome, rule_id in node["outcomes"].items():
            assert rule_id in rules and rules[rule_id]["FromBlockId"] == bid, f"{bid}: outcome {outcome} -> {rule_id} is not an outgoing rule of the node"
        assert node["onFailed"]["ruleId"] in rules and rules[node["onFailed"]["ruleId"]]["FromBlockId"] == bid
    q = blocks["act_qualify"]["Settings"]["agentNode"]
    assert q["inputs"]["steps"]["prep"] == "act_prep"  # upstream Document Preparation feeds Qualify
    labels = [r["ProceedAction"] for r in rules.values() if r["FromBlockId"] == "act_qualify"]
    assert len(labels) == len(set(labels))  # the sample has distinct labels; routing is by rule id anyway


def test_node_outcomes_cover_every_routing_outcome_of_the_built_in_agents():
    for slug, file in (("ftl-qualify", "qualify"), ("document-preparation", "prep")):
        built = yaml.safe_load((BUILTIN / f"{slug}.yaml").read_text(encoding="utf-8"))
        outcomes = set(built["output"]["routing"]["map"].values())
        node = load(FIX / "node-settings" / f"{file}.agent-node.json")
        assert outcomes <= set(node["outcomes"]), f"{slug}: unrouted outcome(s) {outcomes - set(node['outcomes'])}"


def _strip_hints(node):
    if isinstance(node, dict):
        return {k: _strip_hints(v) for k, v in node.items() if k != "x-display"}
    if isinstance(node, list):
        return [_strip_hints(v) for v in node]
    return node


@pytest.mark.parametrize("slug", ["ftl-qualify", "document-preparation"])
def test_sample_output_schemas_equal_the_built_in_schema_plus_hints(slug):
    fixture = load(FIX / "schemas" / f"{slug}.output.schema.json")
    built = yaml.safe_load((BUILTIN / f"{slug}.yaml").read_text(encoding="utf-8"))["output"]["json_schema"]
    # P2-A moved the hints INTO the built-in YAML: the fixture equals the built-in schema exactly, hints included
    assert fixture == built, "the fixture drifted from the built-in definition: update the fixture (and the contract) with it"
    assert _strip_hints(fixture) == _strip_hints(built)
    # every hint validates against the x-display schema, and names a property that exists
    xv = validator("display.schema.json", "#/$defs/xDisplay")
    for prop, spec in fixture["properties"].items():
        if "x-display" in spec:
            check(xv, spec["x-display"], f"{slug}.{prop}")
    assert any("x-display" in s for s in fixture["properties"].values())


@pytest.mark.parametrize("slug", ["ftl-qualify", "document-preparation"])
def test_display_blocks_validate_and_point_at_real_output_paths(slug):
    disp = load(FIX / "display" / f"{slug}.display.json")
    check(validator("display.schema.json", "#/$defs/agentDisplay"), disp, slug)
    schema = load(FIX / "schemas" / f"{slug}.output.schema.json")
    for key in ("insight_field", "summary_field", "score_field", "project_field", "party_field"):
        path = disp.get(key)
        if path:
            node = schema
            for part in path.split("."):
                node = node["properties"][part]  # raises KeyError when the path does not exist in the schema
    built = yaml.safe_load((BUILTIN / f"{slug}.yaml").read_text(encoding="utf-8"))
    assert set(disp["status_map"]) == set(built["output"]["routing"]["map"].values())


def test_envelope_display_matches_the_display_block():
    for slug in ("ftl-qualify", "document-preparation"):
        disp = load(FIX / "display" / f"{slug}.display.json")
        for p in ENVELOPES:
            e = load(p)
            if e["agent"] != slug:
                continue
            assert e["display"]["tab_title"] == disp["tab_title"]
            if e["outcome"]:
                assert e["display"]["chip"] == disp["status_map"].get(e["outcome"])
            if e["output"]:
                top = disp["insight_field"].split(".")[0]
                assert e["display"]["insight"] == str(e["output"][top])[:120]


def test_review_envelope_carries_errors_but_no_accepted_output():
    e = load(FIX / "envelopes" / "ftl-qualify.review-after-repairs.json")
    assert e["status"] == "review" and e["outcome"] == "NEEDS_REVIEW" and e["output"] is None
    assert e["review"]["errors"][0]["id"] == "FTL-RULE-EXISTS" and e["review"]["rejected_output"]["decision"] == "qualify"
    assert any(w["level"] == "block" for w in e["warnings"])


RESPONSES = {
    "agents.list.json": "agentsList", "agent.ftl-qualify.json": "agentDetail", "agent.document-preparation.json": "agentDetail",
    "versions.ftl-qualify.json": "versionList", "versions.document-preparation.json": "versionList",
    "version-summary.ftl-qualify.json": "versionSummary", "version-summary.document-preparation.json": "versionSummary",
    "run-accepted.async.json": "runAccepted", "run-record.ftl-qualify.qualify.json": "runRecord", "status.json": "status",
    "test-run.response.json": "testRun", "rerun.response.json": "rerun", "instance-agent-runs.response.json": "instanceAgentRuns",
    "role-agent-actions.response.json": "roleAgentActions", "publish.response.json": "publish", "starter-agents.install.response.json": "starterInstall",
    "error.403.json": "error", "error.404.json": "error", "error.409.publish-gate.json": "error",
    "run-record.restricted.json": "runRecordRestricted", "instance-agent-runs.restricted.json": "instanceAgentRunsRestricted",
}


def test_every_response_fixture_is_covered():
    assert {p.name for p in (FIX / "responses").glob("*.json")} == set(RESPONSES)


@pytest.mark.parametrize("name,defn", sorted(RESPONSES.items()))
def test_response_fixtures_validate(name, defn):
    check(validator("responses.schema.json", f"#/$defs/{defn}"), load(FIX / "responses" / name), name)


def test_version_summary_contains_no_prompts():
    for name in ("version-summary.ftl-qualify.json", "version-summary.document-preparation.json"):
        text = (FIX / "responses" / name).read_text(encoding="utf-8")
        assert "instructions" not in load(FIX / "responses" / name) and "You are FTL" not in text and "You prepare incoming documents" not in text


def test_version_summary_routing_matches_the_built_in_definition():
    for slug in ("ftl-qualify", "document-preparation"):
        s = load(FIX / "responses" / f"version-summary.{slug}.json")
        built = yaml.safe_load((BUILTIN / f"{slug}.yaml").read_text(encoding="utf-8"))
        assert s["routing"]["field"] == built["output"]["routing"]["field"]
        assert {o["outcome"] for o in s["routing"]["outcomes"]} == set(built["output"]["routing"]["map"].values())
        assert [v["id"] for v in s["validators"]] == [v["id"] for v in built["validators"]]


def test_fixtures_contain_no_real_looking_data():
    text = "".join(p.read_text(encoding="utf-8") for p in FIX.rglob("*.json"))
    import re

    emails = set(re.findall(r"[\w.+-]+@[\w.-]+\.\w+", text))
    assert all(e.endswith("@example.com") for e in emails), emails
    assert "postgresql://" not in text and "sk-" not in text and "api_key" not in text.lower()


# ------------------------------------------------------------------ fake agents server
@pytest.fixture
def fake():
    from fastapi.testclient import TestClient

    spec = importlib.util.spec_from_file_location("fake_agents_app", ROOT / "fake-agents" / "app.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return TestClient(mod.app), mod


T = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{T}"


def H(role="staff", **kw):
    h = {"X-Gateway-Key": "any", "X-Actor-Role": role, "X-Actor": "tester", "X-Tenant-Id": T}
    h.update(kw)
    return h


def test_fake_server_serves_the_catalog_fixtures(fake):
    c, _ = fake
    assert c.get(f"{BASE}/agents", headers=H()).json() == load(FIX / "responses" / "agents.list.json")
    assert c.get(f"{BASE}/agents/ftl-qualify", headers=H()).json() == load(FIX / "responses" / "agent.ftl-qualify.json")
    assert c.get(f"{BASE}/agents/ftl-qualify/versions", headers=H()).json() == load(FIX / "responses" / "versions.ftl-qualify.json")
    s = load(FIX / "responses" / "version-summary.ftl-qualify.json")
    assert c.get(f"{BASE}/agent-versions/{s['version_id']}/summary", headers=H()).json() == s
    assert c.get(f"{BASE}/agents/nope", headers=H()).status_code == 404
    assert c.get(f"{BASE}/agent-versions/00000000-0000-4000-8000-00000000ffff/summary", headers=H()).status_code == 404
    assert c.post(f"{BASE}/starter-agents/install", headers=H()).json() == load(FIX / "responses" / "starter-agents.install.response.json")


def test_fake_server_sync_runs_return_the_envelope_fixtures_with_a_fresh_id(fake):
    c, _ = fake
    for agent, scenario in (("ftl-qualify", "needs_review"), ("ftl-qualify", "review-after-repairs"), ("ftl-qualify", "failed"), ("document-preparation", "needs_ocr")):
        r = c.post(f"{BASE}/agent-runs", json={"agent": agent, "inputs": {}}, headers=H(**{"X-Fake-Scenario": scenario}))
        assert r.status_code == 200, r.text
        got, want = r.json(), load(FIX / "envelopes" / f"{agent}.{scenario}.json")
        check(validator("run-envelope.schema.json"), got, f"{agent}.{scenario}")
        assert {k: v for k, v in got.items() if k != "run_id"} == {k: v for k, v in want.items() if k != "run_id"} and got["run_id"] != want["run_id"]
    assert c.post(f"{BASE}/agent-runs", json={"agent": "ftl-qualify", "inputs": {}}, headers=H(**{"X-Fake-Scenario": "nonsense"})).status_code == 422


def test_fake_server_infers_the_scenario_from_file_names(fake):
    c, _ = fake
    run = lambda agent, names: c.post(f"{BASE}/agent-runs", json={"agent": agent, "inputs": {"files": [{"name": n} for n in names]}}, headers=H()).json()["outcome"]
    assert run("document-preparation", ["spec.pdf"]) == "READY"
    assert run("document-preparation", ["spec.pdf", "scan.pdf"]) == "PARTIAL"
    assert run("document-preparation", ["scan.pdf"]) == "NEEDS_OCR"
    assert run("document-preparation", ["broken.pdf"]) == "FAILED"
    assert run("ftl-qualify", ["spec.pdf"]) == "QUALIFY"
    assert run("ftl-qualify", ["scan.pdf"]) == "NEEDS_REVIEW"


def test_fake_server_async_polling_and_idempotency(fake):
    c, _ = fake
    body = {"agent": "ftl-qualify", "inputs": {}, "mode": "async", "idempotency_key": "wf:act:1"}
    a = c.post(f"{BASE}/agent-runs", json=body, headers=H(**{"X-Fake-Polls": "2"}))
    assert a.status_code == 202
    check(validator("responses.schema.json", "#/$defs/runAccepted"), a.json(), "accepted")
    b = c.post(f"{BASE}/agent-runs", json=body, headers=H())
    assert b.status_code == 200 and b.json()["created"] is False and b.json()["run_id"] == a.json()["run_id"]
    rid = a.json()["run_id"]
    statuses = [c.get(f"{BASE}/agent-runs/{rid}", headers=H()).json()["run"]["status"] for _ in range(3)]
    assert statuses == ["running", "running", "succeeded"]
    check(validator("responses.schema.json", "#/$defs/runRecord"), c.get(f"{BASE}/agent-runs/{rid}", headers=H()).json(), "record")
    listed = c.get(f"{BASE}/agent-runs", headers=H()).json()["runs"]
    assert [r["id"] for r in listed] == [rid]


def test_fake_server_checks_roles_loosely_but_checks_them(fake):
    c, _ = fake
    run = lambda **h: c.post(f"{BASE}/agent-runs", json={"agent": "ftl-qualify", "inputs": {}}, headers=h)
    assert run(**{k: v for k, v in H().items() if k != "X-Gateway-Key"}).status_code == 401
    assert run(**H(role="viewer")).status_code == 403
    assert run(**H(role="tenant_admin", **{"X-Tenant-Id": "22222222-2222-2222-2222-222222222222"})).status_code == 403
    assert run(**H(role="tenant_user")).status_code == 403                                        # perms header missing
    assert run(**H(role="tenant_user", **{"X-Actor-Perms": "view"})).status_code == 403           # needs create
    assert run(**H(role="tenant_user", **{"X-Actor-Perms": "view,create"})).status_code == 200
    assert run(**H(role="workflow_engine")).status_code == 200
    assert c.get(f"{BASE}/agents", headers=H(role="workflow_engine")).status_code == 403            # engine: runs only
    assert c.post(f"{BASE}/starter-agents/install", headers=H(role="tenant_admin")).status_code == 403
    assert c.get(f"{BASE}/agents", headers=H(role="tenant_user", **{"X-Actor-Perms": "view"})).status_code == 200
    assert c.get(f"{BASE}/agent-runs/00000000-0000-4000-8000-000000000999", headers=H()).status_code == 404


# ------------------------------------------------------------------ P2-I: fixtures obey the shipped validators too
async def test_qualify_fixture_outputs_pass_the_shipped_validators():
    """The fixtures are what the web and the engine are tested with; they must be outputs the real FTL Qualify would accept. Checks
    that need customer data (price-book lookups, rule-book ids) cannot run here and are left out."""
    from tests.agent_builder import ftl_support as F

    v = F.Validate()
    needs_customer_data = {"FTL-CATALOG", "FTL-RULE-IDS"}
    for name in ("qualify", "needs_review", "disqualify"):
        out = json.loads((FIX / "envelopes" / f"ftl-qualify.{name}.json").read_text())["output"]
        assert set(await v.errors(out)) - needs_customer_data == set(), name


def test_the_restricted_fixtures_hold_no_model_tokens_cost_or_run_id():
    """P4-7 (e): what a normal user gets (fixtures the .NET side is held to) carries none of the technical side."""
    for name in ("run-record.restricted.json", "instance-agent-runs.restricted.json"):
        text = (FIX / "responses" / name).read_text(encoding="utf-8")
        for needle in ("run_id", "model_ref", "model_params", "tokens_in", "tokens_out", "usage", "correlation_id", "gpt-", "cost", "arguments"):
            assert needle not in text, f"{name} contains {needle}"


def test_the_admin_record_gained_sentences_and_nothing_was_removed():
    rec = load(FIX / "responses" / "run-record.ftl-qualify.qualify.json")
    assert all(isinstance(s["sentence"], str) for s in rec["trace"]["steps"]) and rec["trace"]["narrative"]
    assert rec["run"]["run_id"] and rec["run"]["usage"]["tokens_in"] and rec["record"]["model_ref"] and rec["trace"]["model_calls"]
