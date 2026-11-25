"""Agents module W4: the Purchase request triage template, the second, unrelated use case of the Agent Builder.

It is built only from configuration (instructions, skills, rules, the ``purchase-limits`` table, the ``budget_check`` formula tool, checks and
routing). These tests prove that without any code of its own: the gallery lists it, its definition and checks compile, the formula tool gives the
right route on the sample table, its own 12 test cases import through the evaluation API and pass with a scripted model, and the checks stop a
wrong automatic approval. The install through the templates API (with the sample table and cases) runs on a real PostgreSQL (skips without one).
No real model, no network.
"""
import copy
import csv
import json
import time

import pytest

pytest.importorskip("cel_expr_python")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import eval_api, readiness, templates_api  # noqa: E402
from app.agent_builder.definition import load_definition  # noqa: E402
from app.agent_builder.definition.formula import CustomTool  # noqa: E402
from app.agent_builder.evaluation.fakes import ScriptByCaseClient  # noqa: E402
from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver, tool_turn  # noqa: E402
from app.agent_builder.tools.custom import check_formula_tools, run_formula  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from app.agent_builder.validators.integration import check_definition_validators  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.test_eval_api import ApiRepo  # noqa: E402

TEMPLATE = "purchase-triage"
SAMPLES = templates_api.TEMPLATES_DIR / TEMPLATE
TABLE = "purchase-limits"
TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}"
AGENT = f"{BASE}/agents/{TEMPLATE}"
H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}
DECISIONS = {"approve", "route_manager", "route_finance", "reject", "ask_for_info"}

# What a correct agent answers for each sample case (the scripted model plays it), and the route budget_check gives on the sample table.
# Items are (description, quantity, unit price).
ANSWERS = {
    "PR-1001": ("office_supplies", 75.00, [("Copy paper", 6, 8.50), ("Pens", 2, 12.00)], "approve", "approve"),
    "PR-1002": ("hardware", 420.00, [("27-inch monitor", 1, 420.00)], "approve", "approve"),
    "PR-1003": ("hardware", 2900.00, [("Laptop", 2, 1450.00)], "route_manager", "manager"),
    "PR-1004": ("hardware", 7250.00, [("Laptop", 5, 1450.00)], "route_finance", "finance"),
    "PR-1005": ("software", 180.00, [("Design licence", 12, 15.00)], "route_finance", "finance"),
    "PR-1006": ("gift_cards", 500.00, [("Gift card", 10, 50.00)], "reject", "not_allowed"),
    "PR-1007": ("furniture", 280.00, [("Standing desk", 2, 140.00)], "ask_for_info", "approve"),
    "PR-1008": ("office_supplies", 400.00, [("Desk lamp", 4, 60.00)], "ask_for_info", "manager"),
    "PR-1009": ("office_supplies", 250.00, [("Toner cartridge", 10, 25.00)], "approve", "approve"),
    "PR-1010": ("office_supplies", 250.01, [("Label printer", 1, 250.01)], "route_manager", "manager"),
    "PR-1011": ("furniture", 540.00, [("Office chair", 3, 180.00)], "route_finance", "manager"),
    "PR-1012": ("hardware", 1260.00, [("Monitor", 1, 420.00)], "route_manager", "manager"),
}


def template_raw():
    return copy.deepcopy(templates_api.load_template(TEMPLATE))


def sample_rows():
    with (SAMPLES / f"{TABLE}.csv").open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))  # strings, as a pasted table arrives


def stored_rows():
    """The sample table as the install stores it (pasted, typed by the table editor: yes/no columns become booleans)."""
    from app.agent_builder import data_edit as de

    model = templates_api.sample_tables(TEMPLATE, {TABLE})[TABLE]
    lookup, _keys = de.to_lookup(TABLE, model)
    return [r["data"] for r in lookup if "_alias_of" not in r["data"]]


def sample_cases():
    return json.loads((SAMPLES / "test-cases.json").read_text(encoding="utf-8"))["cases"]


def ref_of(case):
    return case["message"].split("\n", 1)[0].rsplit(" ", 1)[-1]


def output(ref, decision=None, total=None):
    category, amount, items, expected, _route = ANSWERS[ref]
    decision = decision or expected
    out = {"decision": decision, "category": category, "total": amount if total is None else total, "currency": "USD",
           "items": [{"description": d, "quantity": q, "unit_price": p} for d, q, p in items],
           "reasons": [f"Sample reason for {ref}."] if ref != "PR-1012" else ["Split order: the combined total of the three requests is 1260.00."],
           "summary": f"{ref}: {decision}."}
    if decision == "ask_for_info":
        out["missing"] = ["A detail the request needs"]
    return out


def script(ref, *decisions):
    """A correct run: budget_check first (it is a required tool), then the answer. Extra ``decisions`` are later attempts (repairs)."""
    category, amount, _items, _expected, _route = ANSWERS[ref]
    turns = [tool_turn(("budget_check", {"category": category, "total": amount}))]
    for d in decisions or (None,):
        turns.append(tool_turn(("submit_output", {"output": output(ref, d)})))
    return turns


# ------------------------------------------------------------------------------------------------------------- the template itself
def test_gallery_lists_the_template_with_plain_words():
    row = templates_api.gallery_row(TEMPLATE)
    assert row["title"] == "Purchase request triage" and row["accepts"] == ["text"] and row["category"] == "Purchasing"
    assert TEMPLATE in templates_api.TEMPLATES and len(templates_api.TEMPLATES[TEMPLATE]["what_it_does"]) < 400


def test_definition_formula_tool_and_checks_compile_with_no_code_of_its_own():
    d = load_definition(template_raw())
    assert d.agent == TEMPLATE and d.kind == "decide"
    assert [r.name for r in d.resources] == [TABLE] and [t.name for t in d.custom_tools] == ["budget_check"]
    assert d.required_tools == ["budget_check"] and d.tools == ["submit_output"]  # only platform tools; the formula is data
    assert set(d.output.json_schema["properties"]["decision"]["enum"]) == DECISIONS
    assert set(d.output.routing.map) == DECISIONS and d.on_failure.outcome == "needs_review"
    assert check_formula_tools(d) == []
    assert check_definition_validators(d, known_rule_ids=set(), known_tables={TABLE}) == []
    assert {v.id for v in d.validators} == {"PT-WITHIN-LIMIT", "PT-ITEMS-ADD-UP", "PT-MISMATCH-ASKS", "PT-REASONS", "PT-SAYS-WHAT-IS-MISSING"}


def test_sample_table_and_cases_are_generic_and_well_formed():
    rows = sample_rows()
    assert {r["category"] for r in rows} >= {c for c, *_ in ANSWERS.values()}
    for r in rows:
        assert float(r["auto_approve_limit"]) <= float(r["manager_limit"]) or r["procurement_review"] == "yes" or r["allowed"] == "no"
    cases = sample_cases()
    assert len(cases) == 12 and len({c["name"] for c in cases}) == 12
    assert {c["expected"] for c in cases} == DECISIONS  # every decision is covered
    assert sum(1 for c in cases if c.get("important")) >= 4
    assert {ref_of(c) for c in cases} == set(ANSWERS) and all(ANSWERS[ref_of(c)][3] == c["expected"] for c in cases)
    text = (SAMPLES / "test-cases.json").read_text(encoding="utf-8") + (SAMPLES / f"{TABLE}.csv").read_text(encoding="utf-8")
    assert "@" not in text and "FTL" not in text  # no addresses, no customer names


@pytest.mark.parametrize("rows", ["csv text", "stored"])
async def test_budget_check_routes_every_sample_case_from_the_table(rows):
    d = load_definition(template_raw())
    tool = CustomTool.model_validate(d.custom_tools[0].model_dump())
    by_key = {str(r["category"]).lower(): r for r in (sample_rows() if rows == "csv text" else stored_rows())}

    async def lookup(table, key):
        assert table == TABLE
        row = by_key.get(str(key).strip().lower())
        return {"row": row} if row else None

    for ref, (category, amount, _items, _decision, route) in ANSWERS.items():
        run = await run_formula(tool, {"category": category, "total": amount}, lookup=lookup, tables={TABLE})
        assert run.ok, (ref, run.error)
        assert run.result["route"] == route, ref
    unknown = await run_formula(tool, {"category": "boats", "total": 1.0}, lookup=lookup, tables={TABLE})
    assert unknown.ok and unknown.result["route"] == "unknown_category" and unknown.result["auto_approve_limit"] == 0


def test_install_brings_the_sample_table_and_cases_and_only_declared_tables():
    model = templates_api.sample_tables(TEMPLATE, {TABLE})[TABLE]
    assert model["key_columns"] == ["category"] and len(model["rows"]) == 9
    with pytest.raises(ValueError, match="not a table the definition declares"):
        templates_api.sample_tables(TEMPLATE, set())
    cases = templates_api.sample_cases(TEMPLATE)
    assert len(cases) == 12 and sum("important" in c["tags"] for c in cases) == 5
    assert all(c["inputs"]["message"] and c["expected_accepted"]["decision"] in DECISIONS for c in cases)
    for other in templates_api.TEMPLATES:  # every template's samples are well formed (none for the older two)
        declared = {r.name for r in load_definition(templates_api.load_template(other)).resources if r.kind == "table"}
        templates_api.sample_tables(other, declared)
        templates_api.sample_cases(other)


# ------------------------------------------------------------------------------------------------------------- its own evaluation
@pytest.fixture
def world(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    readiness.set_rules_provider(None)
    clients = []

    def build(plans, *, with_table=True):
        repo = ApiRepo()
        vid = repo.add_agent_version(load_definition(template_raw()).to_dict())
        aid = repo.versions[vid]["agent_id"]
        # As installed from the template: a first DRAFT, never published.
        repo.versions[vid].update(state="draft", content_hash="hash-1")
        repo.agents[aid].update(current_version_id=None, status="draft", publish_policy=None)
        if with_table:
            repo.add_table(aid, TABLE, ["category"], stored_rows())
        resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="not-a-key"))
        model = ScriptByCaseClient(plans)
        runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: model, validator_factory=cel_validator_factory())
        app = FastAPI()
        app.include_router(eval_api.router)
        app.state.agent_builder_runner_factory = lambda request, r: runner

        async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
            return repo

        app.dependency_overrides[run_api.get_repo] = get_repo
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield build
    for c in clients:
        c.__exit__(None, None, None)
    readiness.set_rules_provider(None)


def import_cases(c):
    sid = c.post(AGENT + "/test-sets", json={"name": "Template samples"}, headers=H).json()["test_set"]["id"]
    content = (SAMPLES / "test-cases.json").read_text(encoding="utf-8")
    r = c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "json", "content": content}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["created"] == 12 and r.json()["problems"] == []
    return sid


def evaluate(c):
    r = c.post(AGENT + "/evaluations", json={}, headers=H)
    assert r.status_code == 202, r.text
    eval_id = r.json()["evaluation"]["id"]
    for _ in range(200):
        e = c.get(f"{AGENT}/evaluations/{eval_id}", headers=H).json()["evaluation"]
        if e["state"] != "running":
            return e
        time.sleep(0.05)
    raise AssertionError("the evaluation did not finish")


def failed_checks(c, ev, name):
    """The check ids named in the plain steps of the case's "Why?"."""
    case = next(x for x in ev["cases"] if x["name"] == name)
    steps = c.get(f"{AGENT}/evaluations/{ev['id']}/cases/{case['case_id']}", headers=H).json()["steps"]
    return {s.rsplit("(rule ", 1)[1].rstrip(")") for s in steps if s.startswith("Check failed") and "(rule " in s}


def test_the_templates_own_cases_pass_and_the_draft_may_be_published(world):
    c = world({ref: script(ref) for ref in ANSWERS})
    import_cases(c)
    assert c.get(AGENT + "/publish-readiness", headers=H).json()["state"] == "blocked"  # nothing evaluated yet
    ev = evaluate(c)
    assert ev["state"] == "completed" and ev["progress"] == {"done": 12, "total": 12}
    assert [x["name"] for x in ev["cases"] if x["result"] != "right"] == []
    assert ev["meters"]["correct_decisions"]["value"] == 1.0
    assert ev["meters"]["important_cases"]["value"] == 1.0 and ev["meters"]["important_cases"]["count"] == 5
    ready = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert ready["state"] == "passing", ready["reasons"]


def test_the_checks_stop_an_automatic_approval_one_cent_over_the_limit(world):
    plans = {ref: script(ref) for ref in ANSWERS}
    plans["PR-1010"] = script("PR-1010", "approve", "approve")  # a wrong model insists on approving; the repair round does not help
    c = world(plans)
    import_cases(c)
    ev = evaluate(c)
    wrong = [x for x in ev["cases"] if x["result"] != "right"]
    assert [x["name"] for x in wrong] == ["One cent over the automatic limit"]
    assert ev["meters"]["important_cases"]["ok"] is False
    assert failed_checks(c, ev, "One cent over the automatic limit") == {"PT-WITHIN-LIMIT"}
    ready = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert ready["state"] == "blocked"


def test_without_its_table_the_agent_cannot_run_which_is_why_install_brings_it(world):
    c = world({ref: script(ref) for ref in ANSWERS}, with_table=False)
    import_cases(c)
    ev = evaluate(c)
    assert ev["meters"]["correct_decisions"]["value"] == 0.0 and all(x["result"] != "right" for x in ev["cases"])
    case = ev["cases"][0]
    why = c.get(f"{AGENT}/evaluations/{ev['id']}/cases/{case['case_id']}", headers=H).json()
    assert "resource_missing" in (why["admin"]["error"] or "")


def test_the_items_must_add_up_before_an_approval(world):
    plans = {ref: script(ref) for ref in ANSWERS}
    bad = output("PR-1001", "approve", total=80.00)  # within the limit, but 6 x 8.50 + 2 x 12.00 is 75.00
    plans["PR-1001"] = [tool_turn(("budget_check", {"category": "office_supplies", "total": 80.0})),
                        tool_turn(("submit_output", {"output": bad})), tool_turn(("submit_output", {"output": bad}))]
    c = world(plans)
    import_cases(c)
    ev = evaluate(c)
    assert [x["name"] for x in ev["cases"] if x["result"] != "right"] == ["Office supplies under the limit"]
    fails = failed_checks(c, ev, "Office supplies under the limit")  # with two failures the step reads "PT-ITEMS-ADD-UP) and 1 more"
    assert len(fails) == 1 and next(iter(fails)).startswith("PT-ITEMS-ADD-UP")


# ------------------------------------------------------------------------------------------------------------- install (real database)
@needs_db
async def test_install_through_the_templates_api_with_samples(pool, monkeypatch):
    import httpx

    from app.agent_builder import draft_api, lifecycle_api
    from app.agent_builder.store import AgentBuilderRepository
    from app.agent_builder.store.data_repo import DataRepository
    from app.agent_builder.store.startup import TenantSchemaGate
    from tests.agent_builder.test_a0_lifecycle_pg import _Pools, hdr

    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    for r in (run_api.router, draft_api.router, lifecycle_api.router, templates_api.router):
        app.include_router(r)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    root = "/internal/agent-builder/tenants"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
        listed = (await c.get(f"{root}/{TENANT}/templates", headers=hdr(TENANT, role="tenant_user", perms="view"))).json()["templates"]
        assert TEMPLATE in [t["id"] for t in listed]
        preview = (await c.get(f"{root}/{TENANT}/templates/{TEMPLATE}", headers=hdr(TENANT, role="tenant_user", perms="view"))).json()
        assert preview["sample_content"] is True and preview["suggested_slug"] == TEMPLATE
        i = await c.post(f"{root}/{TENANT}/templates/{TEMPLATE}/install", json={}, headers=hdr(TENANT))
        assert i.status_code == 201, i.text
        body = i.json()
        assert body["agent"]["slug"] == TEMPLATE and body["agent"]["status"] == "draft" and body["agent"]["current_version"] is None
        assert body["template"] == {"id": TEMPLATE, "samples": {"tables": [TABLE], "test_cases": 12}}

    repo = AgentBuilderRepository(pool, TENANT)
    agent = await repo.find_agent_by_slug(TEMPLATE)
    stored = (await repo.get_version(body["version"]["id"]))["definition"]
    assert stored["custom_tools"][0]["name"] == "budget_check" and stored["resources"][0]["name"] == TABLE
    rec = await DataRepository(repo).newest_parsed(str(agent["id"]), TABLE)
    assert rec["status"] == "active" and rec["revision"] == 1  # the agent can run straight away
    rows, _cols = await DataRepository(repo).table_rows_all(str(rec["id"]))
    assert len([r for r in rows if "_alias_of" not in r]) == 9
    sets = await repo.list_test_sets(str(agent["id"]))
    assert [s["name"] for s in sets] == ["Examples"]
    cases = await repo.list_test_cases(str(sets[0]["id"]))
    assert len(cases) == 12 and sum("important" in c["tags"] for c in cases) == 5 and {c["source"] for c in cases} == {"template"}
