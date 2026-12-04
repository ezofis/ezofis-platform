"""Agents module A1a: the Evaluation API offline (in-memory repository, scripted model, no database, no network)."""
import copy
import itertools
import json
import pathlib
import time

import pytest

pytest.importorskip("cel_expr_python")

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import eval_api, readiness
from app.agent_builder.runner import AgentRunner, ModelConfig, ResolvedModel, StaticModelResolver
from app.agent_builder.store.repo import NotFoundError
from app.agent_builder.validators.adapter import cel_validator_factory
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.eval_support import TOY_QUALIFIER, CaseClient, EvalMemoryRepo, decide

TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}"
AGENT = f"{BASE}/agents/toy-qualifier"
H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}
VIEWER = {**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view"}
EDITOR = {**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view,edit"}
FIXTURES = pathlib.Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "evaluation"
NAMES = ["alpha", "bravo", "charlie", "delta", "echo"]


class ApiRepo(EvalMemoryRepo):
    """The in-memory repository plus the queries EvalStore adds in production (eval_api.store_for uses a repository that has them as it is)."""

    def __init__(self):
        super().__init__(TENANT)
        self._ts = itertools.count(1)

    async def list_versions(self, agent_id):
        return sorted([copy.deepcopy(v) for v in self.versions.values() if v["agent_id"] == agent_id], key=lambda v: -v["number"])

    async def list_test_sets(self, agent_id):
        return [{**copy.deepcopy(s), "case_count": len([c for c in self.test_cases.values() if c["test_set_id"] == s["id"]]), "created_at": None}
                for s in sorted(self.test_sets.values(), key=lambda s: s["name"]) if s["agent_id"] == agent_id]

    async def update_test_set(self, test_set_id, *, name=None, description=None):
        s = self.test_sets[test_set_id]
        s.update({k: v for k, v in (("name", name), ("description", description)) if v is not None})
        return copy.deepcopy(s)

    async def test_set_used(self, test_set_id):
        return any(e["test_set_id"] == test_set_id for e in self.eval_runs.values())

    async def delete_test_set(self, test_set_id):
        gone = [k for k, c in self.test_cases.items() if c["test_set_id"] == test_set_id]
        for k in gone:
            del self.test_cases[k]
        del self.test_sets[test_set_id]
        return len(gone)

    async def get_test_case(self, case_id):
        if case_id not in self.test_cases:
            raise NotFoundError(case_id)
        c = copy.deepcopy(self.test_cases[case_id])
        c["agent_id"] = self.test_sets[c["test_set_id"]]["agent_id"]
        return c

    async def update_test_case(self, case_id, **fields):
        self.test_cases[case_id].update(fields)
        return await self.get_test_case(case_id)

    async def used_case(self, case_id):
        return any(r["case_id"] == case_id for r in self.eval_results)

    async def delete_test_case(self, case_id):
        del self.test_cases[case_id]

    async def list_eval_runs_for_version(self, version_id, *, limit=20):
        return [copy.deepcopy(e) for e in sorted(self.eval_runs.values(), key=lambda e: -e["seq"]) if e["agent_version_id"] == version_id]

    async def list_eval_runs_for_agent(self, agent_id, *, limit=20):
        vids = {v["id"] for v in self.versions.values() if v["agent_id"] == agent_id}
        return [copy.deepcopy(e) for e in sorted(self.eval_runs.values(), key=lambda e: -e["seq"]) if e["agent_version_id"] in vids][:limit]

    async def finish_eval_run(self, eval_run_id, *, status="completed", summary=None):
        return await super().finish_eval_run(eval_run_id, status=status, summary=summary)


def make_world(plans, *, first_version=False):
    repo = ApiRepo()
    vid = repo.add_agent_version(TOY_QUALIFIER)  # version 1, published
    aid = repo.versions[vid]["agent_id"]
    repo.versions[vid]["content_hash"] = "hash-1"
    draft = repo._id()
    repo.versions[draft] = {**copy.deepcopy(repo.versions[vid]), "id": draft, "number": 2, "state": "draft", "content_hash": "hash-2"}
    if first_version:
        del repo.versions[vid]
        repo.versions[draft]["number"] = 1
        repo.agents[aid]["current_version_id"] = None
    repo.agents[aid].update(status="active", publish_policy=None)
    client = CaseClient(plans)
    resolved = ResolvedModel(label="tenant_default:fake", primary=ModelConfig(model="fake-model", api_key="not-a-key"))
    runner = AgentRunner(repo, StaticModelResolver(resolved), client_factory=lambda _r: client, validator_factory=cel_validator_factory())
    return repo, draft, runner


@pytest.fixture
def world(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    readiness.set_rules_provider(None)
    holder = {}

    def build(plans=None, **kw):
        plans = plans if plans is not None else {n: [decide("qualify")] for n in NAMES}
        repo, draft, runner = make_world(plans, **kw)
        app = FastAPI()
        app.include_router(eval_api.router)
        app.state.agent_builder_runner_factory = lambda request, r: runner

        async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
            return repo

        app.dependency_overrides[run_api.get_repo] = get_repo
        client = TestClient(app)
        client.__enter__()
        holder["client"] = client
        client.repo, client.draft = repo, draft
        return client

    yield build
    if "client" in holder:
        holder["client"].__exit__(None, None, None)
    readiness.set_rules_provider(None)


def add_cases(c, names=NAMES, decision="qualify", important=("alpha",), set_name="Everyday"):
    s = c.post(AGENT + "/test-sets", json={"name": set_name}, headers=H)
    assert s.status_code == 201, s.text
    sid = s.json()["test_set"]["id"]
    for n in names:
        r = c.post(f"{BASE}/test-sets/{sid}/cases", json={"name": n, "inputs": {"message": f"{n} request"}, "expected": {"decision": decision},
                                                            "important": n in important}, headers=H)
        assert r.status_code == 201, r.text
    return sid


def wait_done(c, eval_id, headers=H):
    for _ in range(100):
        e = c.get(f"{AGENT}/evaluations/{eval_id}", headers=headers).json()["evaluation"]
        if e["state"] != "running":
            return e
        time.sleep(0.05)
    raise AssertionError("the evaluation did not finish")


def run_eval(c):
    r = c.post(AGENT + "/evaluations", json={}, headers=H)
    assert r.status_code == 202, r.text
    return wait_done(c, r.json()["evaluation"]["id"])


def assert_shape(fixture, actual, path="$"):
    """Every key the contract fixture shows is in the real answer, at the same place (values are not compared)."""
    if isinstance(fixture, dict):
        assert isinstance(actual, dict), f"{path}: expected an object"
        for k, v in fixture.items():
            assert k in actual, f"{path}.{k} is in the fixture but not in the answer"
            if v is not None and actual[k] is not None:
                assert_shape(v, actual[k], f"{path}.{k}")
    elif isinstance(fixture, list) and fixture and isinstance(actual, list) and actual:
        assert_shape(fixture[0], actual[0], path + "[0]")


def fx(name):
    return json.loads((FIXTURES / name).read_text())


# ------------------------------------------------------------------ sets and cases
def test_set_and_case_crud_with_important_tag(world):
    c = world()
    sid = add_cases(c, names=["alpha"], important=())
    assert c.post(AGENT + "/test-sets", json={"name": "Everyday"}, headers=H).status_code == 409
    cid = c.get(f"{BASE}/test-sets/{sid}/cases", headers=H).json()["cases"][0]["id"]
    assert c.post(f"{BASE}/test-sets/{sid}/cases", json={"name": "alpha", "inputs": {"message": "x"}}, headers=H).json()["detail"]["error"] == "case_exists"
    got = c.patch(f"{BASE}/test-cases/{cid}", json={"important": True, "notes": "  keep  "}, headers=H).json()["case"]
    assert got["important"] is True and "important" in got["tags"] and got["notes"] == "keep"
    assert c.patch(f"{BASE}/test-cases/{cid}", json={"important": False, "expected": {"decision": "reject"}}, headers=H).json()["case"]["expected"] == {"decision": "reject"}
    assert c.patch(f"{BASE}/test-cases/{cid}", json={"nope": 1}, headers=H).status_code == 422
    assert c.patch(f"{BASE}/test-cases/{cid}", json={"inputs": {"documents": {}}}, headers=H).status_code == 422
    assert c.get(f"{BASE}/test-cases/{cid}", headers=H).json()["case"]["important"] is False
    assert c.delete(f"{BASE}/test-cases/{cid}", headers=H).json() == {"deleted": True}
    assert c.get(f"{BASE}/test-cases/{cid}", headers=H).status_code == 404
    assert c.patch(f"{BASE}/test-sets/{sid}", json={"name": "Renamed"}, headers=H).json()["test_set"]["name"] == "Renamed"
    assert c.delete(f"{BASE}/test-sets/{sid}", headers=H).json() == {"deleted": True, "cases_deleted": 0}


def test_case_and_set_shapes_match_the_fixtures(world):
    c = world()
    s = c.post(AGENT + "/test-sets", json=fx("test-set.create.request.json"), headers=H)
    assert_shape(fx("test-set.create.response.json"), s.json())
    sid = s.json()["test_set"]["id"]
    r = c.post(f"{BASE}/test-sets/{sid}/cases", json=fx("case.create.request.json"), headers=H)
    assert r.status_code == 201
    assert_shape(fx("case.get.json"), r.json())


def test_import_csv_check_then_create_and_json(world, caplog):
    caplog.set_level("INFO")  # the "imported" log line is only built at INFO; a reserved key there failed the request
    c = world()
    sid = c.post(AGENT + "/test-sets", json={"name": "Imported"}, headers=H).json()["test_set"]["id"]
    checked = c.post(f"{BASE}/test-sets/{sid}/import", json=fx("import.request.csv.json"), headers=H).json()
    assert checked["would_create"] == 2 and checked["created"] == 0 and checked["problems"] == []
    assert_shape(fx("import.response.json"), checked)
    assert c.get(f"{BASE}/test-sets/{sid}/cases", headers=H).json()["cases"] == []
    assert [(r["row"], r["name"], r["important"], r["tags"]) for r in checked["preview"]] == [(1, "Small order", True, ["smoke"]), (2, "Big order", False, [])]
    assert checked["preview"][0]["inputs"] == {"message": "Order 3 chairs", "fields": {"amount": 450}} and checked["preview"][1]["expected"] == {"decision": "reject"}
    bad = c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "csv", "check": True, "content": "name,message,expected\nA,hi,approve\n,x,y\nA,dup,y\n"}, headers=H).json()
    assert_shape(fx("import.response.problems.json"), bad)
    assert bad["would_create"] == 1 and [p["row"] for p in bad["problems"]] == [2, 3] and [r["row"] for r in bad["preview"]] == [1]
    csv_text = "name,message,expected,tags,important,amount\nSmall,Order 3 chairs,approve,smoke;x,yes,450\nBig,Order 40 desks,reject,,no,52000.5\n,no name,approve,,,\nSmall,dup,approve,,,\n"
    made = c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "csv", "content": csv_text}, headers=H).json()
    assert made["created"] == 2 and made["skipped"] == 2 and {p["row"] for p in made["problems"]} == {3, 4}
    small = next(x for x in made["cases"] if x["name"] == "Small")
    assert "preview" not in made
    assert small["expected"] == {"decision": "approve"} and small["important"] and small["inputs"]["fields"] == {"amount": 450} and small["tags"][:2] == ["smoke", "x"]
    js = c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "json", "content": json.dumps([{"name": "J1", "message": "hi", "expected": "approve"}, {"message": "x"}])}, headers=H).json()
    assert js["created"] == 1 and js["problems"][0]["row"] == 2
    assert c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "xml", "content": "x"}, headers=H).status_code == 422
    assert c.post(f"{BASE}/test-sets/{sid}/import", json={"format": "csv", "content": "a,b\n1,2\n"}, headers=H).status_code == 422


# ------------------------------------------------------------------ estimate
def test_estimate_has_plain_time_and_an_admin_block_only_for_the_controller_to_strip(world):
    c = world()
    r0 = c.post(AGENT + "/evaluations/estimate", json={}, headers=H).json()
    assert r0["ready"] is False and r0["cases"] == 0 and "admin" not in r0
    add_cases(c)
    r = c.post(AGENT + "/evaluations/estimate", json={"repeats": 2}, headers=EDITOR).json()
    assert r["cases"] == 5 and r["runs"] == 10 and r["ready"] and r["time_text"].startswith("about")
    assert r["version"] == {"id": c.draft, "number": 2, "state": "draft"}
    assert r["admin"]["tokens_total"]["high"] >= r["admin"]["tokens_total"]["low"] > 0
    assert_shape(fx("estimate.response.admin.json"), r)
    assert c.post(AGENT + "/evaluations/estimate", json={"repeats": 9}, headers=H).status_code == 422


# ------------------------------------------------------------------ start, results, why, readiness
def test_full_flow_blocked_then_passing(world):
    plans = {n: [decide("qualify")] for n in NAMES}
    plans["delta"] = [decide("disqualify")]  # one wrong run of five: 80% < 90%
    c = world(plans)
    add_cases(c, important=("alpha", "bravo"))
    ready0 = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert ready0["state"] == "blocked" and [r["code"] for r in ready0["reasons"]] == ["no_evaluation"] and ready0["reasons"][0]["action"] == "run_evaluation"

    started = c.post(AGENT + "/evaluations", json=fx("evaluation.start.request.json"), headers=EDITOR)
    assert started.status_code == 202
    assert_shape(fx("evaluation.start.response.json"), started.json())
    assert started.json()["evaluation"]["progress"] == {"done": 0, "total": 5}
    ev = wait_done(c, started.json()["evaluation"]["id"])
    assert ev["state"] == "completed" and ev["progress"] == {"done": 5, "total": 5}
    assert_shape(fx("evaluation.get.completed.json"), {"evaluation": ev})
    assert ev["meters"]["correct_decisions"]["value"] == 0.8 and ev["meters"]["important_cases"] == {"value": 1.0, "threshold": 1.0, "ok": True, "count": 2}
    assert [x["name"] for x in ev["cases"]][0] == "delta" and ev["cases"][0]["result"] == "different"
    assert ev["cases"][0]["why_short"] == "Decided disqualify; expected qualify."

    why = c.get(f"{AGENT}/evaluations/{ev['id']}/cases/{ev['cases'][0]['case_id']}", headers=EDITOR).json()
    assert_shape(fx("case.why.json"), why)
    assert why["result"] == "different" and why["got"]["decision"] == "disqualify" and why["suggestion"]["tab"] == "instructions"
    assert why["expected"] == {"decision": "qualify"} and why["summary"] == "Decided disqualify; expected qualify."

    blocked = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert blocked["state"] == "blocked" and not blocked["can_publish"]
    assert [r["code"] for r in blocked["reasons"]] == ["correct_decisions_low"] and "80%" in blocked["reasons"][0]["text"] and "90%" in blocked["reasons"][0]["text"]
    assert_shape(fx("readiness.blocked.json"), blocked)
    assert "admin" not in blocked and "run_id" not in json.dumps(blocked)

    # fix the wrong case's input so the agent decides right (scripted answer), run again: now ready
    c.app.state.agent_builder_runner_factory = lambda request, r: AgentRunner(
        c.repo, StaticModelResolver(ResolvedModel(label="x", primary=ModelConfig(model="fake-model", api_key="not-a-key"))),
        client_factory=lambda _r: CaseClient({n: [decide("qualify")] for n in NAMES}), validator_factory=cel_validator_factory())
    again = run_eval(c)
    assert again["meters"]["correct_decisions"]["value"] == 1.0
    ok = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert ok["state"] == "passing" and ok["can_publish"] and ok["reasons"] == []
    assert_shape(fx("readiness.passing.json"), ok)


def test_important_case_wrong_blocks_even_when_overall_is_high(world):
    plans = {n: [decide("qualify")] for n in NAMES}
    plans["alpha"] = [decide("disqualify")]
    c = world(plans)
    add_cases(c, names=NAMES + ["f1", "f2", "f3", "f4", "f5"], important=("alpha",))
    c.app.state.agent_builder_runner_factory = lambda request, r: AgentRunner(
        c.repo, StaticModelResolver(ResolvedModel(label="x", primary=ModelConfig(model="fake-model", api_key="not-a-key"))),
        client_factory=lambda _r: CaseClient({**{n: [decide("qualify")] for n in NAMES[1:]}, "alpha": [decide("disqualify")], **{f"f{i}": [decide("qualify")] for i in range(1, 6)}}),
        validator_factory=cel_validator_factory())
    run_eval(c)
    ready = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert [r["code"] for r in ready["reasons"]] == ["important_cases_wrong"] and ready["meters"]["correct_decisions"]["ok"] is True
    assert "all of them must be right" in ready["reasons"][0]["text"]


def test_nine_of_ten_correct_is_not_ready_when_the_publish_gate_refuses(world):
    """Readiness and the publish gate must agree: 90% right meets the 90% overall meter but not the gate's 100% pass rate for a kind of case."""
    names = [f"c{i}" for i in range(10)]
    plans = {n: [decide("qualify")] for n in names}
    plans["c9"] = [decide("disqualify")]  # one wrong run of ten
    c = world(plans)
    add_cases(c, names=names, important=())
    c.app.state.agent_builder_runner_factory = lambda request, r: AgentRunner(
        c.repo, StaticModelResolver(ResolvedModel(label="x", primary=ModelConfig(model="fake-model", api_key="not-a-key"))),
        client_factory=lambda _r: CaseClient(plans), validator_factory=cel_validator_factory())
    ev = run_eval(c)
    assert ev["meters"]["correct_decisions"]["value"] == 0.9

    ready = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert ready["can_publish"] is False and ready["state"] == "blocked" and ready["headline"].startswith("Not ready to publish")
    assert ready["meters"]["correct_decisions"]["ok"] is True  # the share of all runs alone would have said "ready"
    assert [r["code"] for r in ready["reasons"]] == ["pass_rate_low"]
    assert "90%" in ready["reasons"][0]["text"] and "100%" in ready["reasons"][0]["text"] and "critical" not in ready["reasons"][0]["text"]

    import asyncio
    from app.agent_builder.api import server_thresholds
    from app.agent_builder.publish import PublishGateError, check_gate

    with pytest.raises(PublishGateError):  # and the gate really refuses it
        asyncio.run(check_gate(c.repo, c.repo.versions[c.draft], evaluation_id=None, server=server_thresholds()))


def test_readiness_first_version_needs_the_minimum_cases_and_rules_can_be_replaced(world):
    c = world(first_version=True)
    assert c.get(AGENT + "/publish-readiness", headers=H).json()["reasons"][0]["code"] == "no_cases"
    add_cases(c, names=["alpha", "bravo"])
    r = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert [x["code"] for x in r["reasons"]] == ["too_few_cases", "no_evaluation"]
    assert r["reasons"][0]["text"] == "A first version needs at least 5 test cases. Add 3 more." and r["reasons"][0]["action"] == "add_cases"
    assert r["meters"]["cases"] == {"count": 2, "minimum": 5, "ok": False}

    async def mine(repo, tenant_id):
        return readiness.GateRules(correct_decisions=0.5, important_cases=0.5, minimum_cases=2)

    readiness.set_rules_provider(mine)
    r2 = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert [x["code"] for x in r2["reasons"]] == ["no_evaluation"] and r2["meters"]["cases"]["minimum"] == 2


def test_agent_policy_can_only_tighten(world):
    c = world()
    add_cases(c)
    run_eval(c)
    assert c.get(AGENT + "/publish-readiness", headers=H).json()["state"] == "passing"
    aid = next(iter(c.repo.agents))
    c.repo.agents[aid]["publish_policy"] = {"min_overall_match": 0.5, "min_critical_pass_rate": 0.2}  # looser than the tenant rules: ignored
    r = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert r["state"] == "passing" and r["meters"]["correct_decisions"]["threshold"] == 0.9 and r["meters"]["important_cases"]["threshold"] == 1.0


def test_changing_the_agent_makes_the_evaluation_out_of_date_and_published_state(world):
    c = world()
    add_cases(c)
    ev = run_eval(c)
    c.repo.versions[c.draft]["content_hash"] = "hash-3"  # edited in place after the run
    r = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert [x["code"] for x in r["reasons"]] == ["evaluation_out_of_date"] and r["evaluation"]["out_of_date"] is True
    assert c.get(f"{AGENT}/evaluations/{ev['id']}", headers=H).json()["evaluation"]["out_of_date"] is True
    assert c.get(AGENT + "/evaluations", headers=VIEWER).json()["evaluations"][0]["out_of_date"] is True
    # no open draft: the live version is the head
    aid = next(iter(c.repo.agents))
    live = next(k for k, v in c.repo.versions.items() if v["number"] == 1)
    c.repo.agents[aid]["current_version_id"] = live
    del c.repo.versions[c.draft]
    pub = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert pub["state"] == "published" and pub["headline"] == "Published as version 1." and not pub["can_publish"]
    assert_shape(fx("readiness.published.json"), pub)


def test_gate_switched_off_server_side_reads_as_passing(world, monkeypatch):
    c = world()
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_gate", False, raising=False)
    r = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert r["state"] == "passing" and r["gate_enabled"] is False and r["can_publish"]


def test_start_refusals_and_single_evaluation_at_a_time(world):
    c = world()
    assert c.post(AGENT + "/evaluations", json={}, headers=H).json()["detail"]["error"] == "no_cases"
    sid = add_cases(c, names=["alpha"])
    files = c.post(f"{BASE}/test-sets/{sid}/cases", json={"name": "Scanned", "inputs": {"files": [{"name": "a.pdf", "blob_path": "agent-test/x/a.pdf"}], "message": "m"},
                                                          "expected": {"decision": "qualify"}}, headers=H)
    assert files.status_code == 201
    bad = c.post(AGENT + "/evaluations", json={}, headers=H)
    assert bad.status_code == 422 and bad.json()["detail"]["error"] == "cases_need_files" and bad.json()["detail"]["cases"] == ["Scanned"]
    assert_shape(fx("error.cases_need_files.json"), bad.json()["detail"])
    c.repo.test_cases[files.json()["case"]["id"]]["inputs"] = {"message": "ok"}
    # an evaluation that is still running blocks a second start
    vid = c.draft
    ts = next(iter(c.repo.test_sets))
    e = c.repo.eval_runs
    row = {"id": c.repo._id(), "tenant_id": TENANT, "agent_version_id": vid, "test_set_id": ts, "repeat_n": 1, "status": "running", "summary": {}, "seq": 99,
           "started_at": __import__("datetime").datetime.now(__import__("datetime").timezone.utc)}
    e[row["id"]] = row
    busy = c.post(AGENT + "/evaluations", json={}, headers=H)
    assert busy.status_code == 409 and busy.json()["detail"]["error"] == "evaluation_running"
    ready = c.get(AGENT + "/publish-readiness", headers=H).json()
    assert "evaluation_running" in [r["code"] for r in ready["reasons"]]
    # cancel records it so it can never count for publishing
    cancelled = c.post(f"{AGENT}/evaluations/{row['id']}/cancel", headers=H).json()["evaluation"]
    assert cancelled["state"] == "cancelled"
    assert c.post(AGENT + "/evaluations", json={}, headers=H).status_code == 202


def test_cases_filter_runs_only_named_cases_and_never_decides_publishing(world):
    import asyncio

    from app.agent_builder.api import server_thresholds
    from app.agent_builder.publish import PublishGateError, check_gate

    plans = {n: [decide("qualify")] for n in NAMES}
    plans["delta"] = [decide("disqualify")]
    plans["alpha"] = [decide("qualify")] * 3  # two partial runs and one full run
    plans["zulu"] = [decide("qualify")]
    c = world(plans)
    sid = add_cases(c)
    ids = {x["name"]: x["id"] for x in c.get(f"{BASE}/test-sets/{sid}/cases", headers=H).json()["cases"]}

    est = c.post(AGENT + "/evaluations/estimate", json=fx("estimate.request.cases.json") | {"cases": [ids["alpha"]]}, headers=EDITOR).json()
    assert est["cases"] == 1 and est["runs"] == 1 and est["ready"] and est["partial"] is True
    assert c.post(AGENT + "/evaluations/estimate", json={}, headers=H).json()["partial"] is False
    # unknown id, an id of another set when a set is named, an empty list, a malformed id
    assert c.post(AGENT + "/evaluations/estimate", json={"cases": [c.repo._id()]}, headers=H).status_code == 404
    other = add_cases(c, names=["zulu"], set_name="Other")
    assert c.post(AGENT + "/evaluations", json={"sets": [other], "cases": [ids["alpha"]]}, headers=H).status_code == 404
    assert c.post(AGENT + "/evaluations", json={"cases": []}, headers=H).json()["detail"]["error"] == "invalid"
    assert c.post(AGENT + "/evaluations", json={"cases": ["nope"]}, headers=H).status_code == 422

    # a partial run alone: the gate still asks for an evaluation
    started = c.post(AGENT + "/evaluations", json=fx("evaluation.start.request.cases.json") | {"cases": [ids["alpha"]]}, headers=EDITOR)
    assert started.status_code == 202 and started.json()["evaluation"]["progress"]["total"] == 1 and started.json()["evaluation"]["partial"] is True
    assert_shape(fx("evaluation.start.response.json"), started.json())
    part = wait_done(c, started.json()["evaluation"]["id"])
    assert part["state"] == "completed" and part["partial"] is True and [x["name"] for x in part["cases"]] == ["alpha"]
    assert part["cases"][0]["result"] == "right"
    assert c.get(AGENT + "/evaluations", headers=VIEWER).json()["evaluations"][0]["partial"] is True
    assert [r["code"] for r in c.get(AGENT + "/publish-readiness", headers=VIEWER).json()["reasons"]] == ["no_evaluation"]

    # the full run (80%) decides; a later passing partial run does not make it passing
    full = run_eval(c)
    assert full["partial"] is False
    part2 = c.post(AGENT + "/evaluations", json={"cases": [ids["alpha"]]}, headers=EDITOR).json()["evaluation"]
    wait_done(c, part2["id"])
    ready = c.get(AGENT + "/publish-readiness", headers=VIEWER).json()
    assert ready["state"] == "blocked" and ready["evaluation"]["id"] == full["id"] and [r["code"] for r in ready["reasons"]] == ["correct_decisions_low"]

    # the publish gate refuses a partial run named explicitly
    version = c.repo.versions[c.draft]
    with pytest.raises(PublishGateError) as err:
        asyncio.run(check_gate(c.repo, version, evaluation_id=part2["id"], server=server_thresholds()))
    assert any("only some named test cases" in r for r in err.value.reasons)


def test_used_cases_and_sets_are_kept_as_evidence(world):
    c = world()
    sid = add_cases(c)
    ev = run_eval(c)
    cid = ev["cases"][0]["case_id"]
    assert c.delete(f"{BASE}/test-cases/{cid}", headers=H).json()["detail"]["error"] == "case_in_use"
    assert c.delete(f"{BASE}/test-sets/{sid}", headers=H).json()["detail"]["error"] == "set_in_use"


def test_holdout_cases_are_hidden_and_never_run(world):
    c = world()
    sid = add_cases(c)
    hidden = c.repo.test_cases[next(iter(c.repo.test_cases))]
    secret = asyncio_add(c.repo, sid)
    assert len(c.get(f"{BASE}/test-sets/{sid}/cases", headers=EDITOR).json()["cases"]) == 5
    assert len(c.get(f"{BASE}/test-sets/{sid}/cases?include_holdout=true", headers=H).json()["cases"]) == 6
    assert c.post(AGENT + "/evaluations/estimate", json={}, headers=H).json()["cases"] == 5
    assert hidden is not None and secret


def asyncio_add(repo, sid):
    import asyncio

    return asyncio.run(repo.add_test_case(sid, name="sealed", inputs={"message": "sealed request"}, expected_accepted={"decision": "qualify"}, split="holdout"))


# ------------------------------------------------------------------ permissions
def test_permissions_by_action(world):
    c = world()
    sid = add_cases(c, names=["alpha"])
    nokey = {k: v for k, v in H.items() if k != "X-Gateway-Key"}
    assert c.get(AGENT + "/publish-readiness", headers=nokey).status_code == 401
    assert c.get(AGENT + "/publish-readiness", headers={**H, "X-Actor-Role": "nobody"}).status_code == 403
    # view: readiness and the list, nothing that carries case text or writes
    assert c.get(AGENT + "/publish-readiness", headers=VIEWER).status_code == 200
    assert c.get(AGENT + "/evaluations", headers=VIEWER).status_code == 200
    assert c.get(f"{BASE}/test-sets/{sid}/cases", headers=VIEWER).status_code == 403
    assert c.post(AGENT + "/test-sets", json={"name": "z"}, headers=VIEWER).status_code == 403
    assert c.post(AGENT + "/evaluations", json={}, headers=VIEWER).status_code == 403
    assert c.post(AGENT + "/evaluations/estimate", json={}, headers=VIEWER).status_code == 403
    # edit: everything
    assert c.get(f"{BASE}/test-sets/{sid}/cases", headers=EDITOR).status_code == 200
    assert c.post(AGENT + "/test-sets", json={"name": "z"}, headers=EDITOR).status_code == 201
    assert c.post(f"{BASE}/agents/nope/test-sets", json={"name": "z"}, headers=EDITOR).status_code == 404
    # another tenant's id is never found
    other = {**EDITOR, "X-Tenant-Id": "22222222-2222-2222-2222-222222222222"}
    assert c.get(AGENT + "/publish-readiness", headers=other).status_code == 403


def test_reasons_are_plain_words():
    technical = ["the version changed after the evaluation ran; run the evaluation again", "case kind 'qualifier': critical pass rate 50% is below the required 90% (agent)",
                 "resource 'limits' was revision 1 in the evaluation but is revision 2 now; run the evaluation again", "3 evaluation run(s) were skipped", "something odd"]
    out = readiness.plain_judge_reasons(technical)
    assert [r["code"] for r in out] == ["evaluation_out_of_date", "pass_rate_low", "data_changed", "evaluation_incomplete", "cannot_verify"]
    assert all("critical" not in r["text"] and "hash" not in r["text"] for r in out)


def test_every_route_has_a_permission_key():
    from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES

    for route in eval_api.router.routes:
        assert ENDPOINT_ROUTES.get(route.name) in DEFAULT_ROUTE_ACTIONS, f"{route.name} would answer 403 for everyone"


def test_a_case_with_saved_sample_files_is_evaluated():
    from app.agent_builder import eval_jobs

    saved = {"name": "a.pdf", "blob_path": "agent-test/2026/12/03/" + "0" * 32 + "_a.pdf"}
    assert not eval_jobs.needs_files({"inputs": {"files": [saved], "message": "m"}})
    for bad in ({"files": [{"name": "a.pdf"}]}, {"files": [saved, {"name": "b", "blob_path": "documents/secret.pdf"}]}, {"ticket": {"id": "1"}}):
        assert eval_jobs.needs_files({"inputs": bad})
    assert eval_jobs.prepare_case_inputs({"files": [saved], "ticket": 1}) == {"files": [saved]}


def test_the_runner_prepares_files_before_running(monkeypatch):
    import asyncio
    import copy

    from app.agent_builder import eval_jobs, files as files_mod

    seen = {}

    class Inner:
        class repo:
            @staticmethod
            async def get_version(_v):
                return {"definition": {}}

        async def run_version(self, version_id, inputs, **kw):
            seen.update(inputs=inputs, kw=kw, run_files=files_mod.current_run_files.get())
            return {"status": "succeeded"}

    async def prepare(definition, inputs, run_files):
        return {**inputs, "documents": ["prepared"]}

    monkeypatch.setattr(files_mod, "prepare_inputs", prepare)
    monkeypatch.setattr("app.agent_builder.definition.definition_from_dict", lambda d: d)
    monkeypatch.setattr(files_mod, "blob_reader_for", lambda _s: lambda *a: b"%PDF")
    path = "agent-test/2026/12/03/" + "0" * 32 + "_a.pdf"
    runner = copy.copy(eval_jobs.FileCaseRunner(Inner(), "11111111-1111-1111-1111-111111111111", None))
    asyncio.run(runner.run_version("v", {"files": [{"name": "a.pdf", "blob_path": path}]}, correlation_id="c"))
    assert seen["inputs"]["documents"] == ["prepared"] and seen["kw"]["extra_refs"] == {"blob_files": [path]} and seen["run_files"] is not None
    assert files_mod.current_run_files.get() is None
