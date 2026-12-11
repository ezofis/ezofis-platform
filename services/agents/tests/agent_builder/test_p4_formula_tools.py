"""P4-6a formula tools, offline: definition shape and caps, sandbox refusal at save, the runtime (lookup, rule tables, caps, clear errors),
the scripted-model acceptance run ("budget check" built from data only), tester == run parity, and the draft routes (in-memory repository)."""
import copy
import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytest.importorskip("cel_expr_python")

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import draft_api, formula_api  # noqa: E402
from app.agent_builder.definition import DefinitionError, definition_from_dict  # noqa: E402
from app.agent_builder.definition.formula import CustomTool, sandbox_problems  # noqa: E402
from app.agent_builder.draft_api import build_candidate, diff_definitions  # noqa: E402
from app.agent_builder.formula_tester import test_formula as run_tester  # noqa: E402
from app.agent_builder.formula_tester import validate_tool  # noqa: E402
from app.agent_builder.runner import tool_turn  # noqa: E402
from app.agent_builder.store import draft_repo  # noqa: E402
from app.agent_builder.store.draft_repo import etag_of  # noqa: E402
from app.agent_builder.tools import ToolContext, registry_for  # noqa: E402
from app.agent_builder.tools.custom import check_formula_tools, run_formula  # noqa: E402
from app.agent_builder.validators.adapter import cel_validator_factory  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.runner_support import GOOD, MemoryRepo, definition, make_runner, submit  # noqa: E402

TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}/agents/toy/draft"

BUDGET = {
    "name": "budget_check",
    "description": "Check a purchase amount against the spending limit of its category. Returns ok or over.",
    "inputs": [{"name": "amount", "type": "number", "description": "Purchase amount"}, {"name": "category", "type": "string"}],
    "steps": [
        {"id": "limit_row", "kind": "lookup", "table": "limits", "key": "category"},
        {"id": "within", "kind": "calc", "expr": "limit_row.found && amount <= double(limit_row.row.limit)"},
    ],
    "result": [
        {"name": "status", "type": "string", "expr": 'within ? "ok" : "over"'},
        {"name": "limit", "type": "number", "expr": "limit_row.found ? double(limit_row.row.limit) : 0.0"},
    ],
}
LIMITS = [{"category": "travel", "limit": 5000}, {"category": "software", "limit": 1200}]
RULES_TOOL = {
    "name": "approval_level",
    "description": "Pick the approval level for an amount.",
    "inputs": [{"name": "amount", "type": "number"}],
    "steps": [{"id": "level", "kind": "rules", "mode": "first", "rules": [
        {"id": "R1", "when": "amount > 10000", "then": {"who": '"director"', "days": "5"}},
        {"id": "R2", "when": "amount > 1000", "then": {"who": '"manager"', "days": "2"}},
        {"id": "R3", "when": "", "then": {"who": '"auto"', "days": "0"}},
    ]}, {"id": "every", "kind": "rules", "mode": "all", "rules": [
        {"id": "A1", "when": "amount > 1000", "then": {"flag": '"large"'}},
        {"id": "A2", "when": "amount > 5000", "then": {"flag": '"very large"'}},
    ]}],
    "result": [{"name": "approver", "type": "string", "expr": "level.values.who"}, {"name": "days", "type": "integer", "expr": "int(level.values.days)"},
               {"name": "flags", "type": "integer", "expr": "every.count"}],
}


def agent_def(*tools, **over):
    return definition(tools=["submit_output"], custom_tools=list(tools) or None, resources=[{"name": "limits", "kind": "table"}], **over)


def repo_with(defn):
    repo = MemoryRepo(TENANT)
    vid = repo.add_agent_version(defn)
    aid = repo.versions[vid]["agent_id"]
    repo.add_table(aid, "limits", ["category"], LIMITS)
    return repo, vid, aid


def tool(**over):
    return {**copy.deepcopy(BUDGET), **over}


# ------------------------------------------------------------------------------------------------------------------------ schema
def test_definition_accepts_formula_tools_and_is_additive():
    d = definition_from_dict(agent_def(BUDGET))
    assert [t.name for t in d.custom_tools] == ["budget_check"] and d.to_dict()["custom_tools"][0]["inputs"][0]["required"] is True
    plain = definition_from_dict(definition())
    assert "custom_tools" not in plain.to_dict()  # existing agents keep their stored form and content hash
    assert definition_from_dict({**definition(), "custom_tools": []}).to_dict() == plain.to_dict()
    assert definition_from_dict(plain.to_dict()).content_hash() == plain.content_hash()


@pytest.mark.parametrize("patch,text", [
    ({"name": "calculate"}, "built-in tool"),
    ({"name": "Budget Check"}, "tool name"),
    ({"inputs": [{"name": "x", "type": "date"}]}, "string"),
    ({"inputs": [{"name": "x", "required": False}]}, "default"),
    ({"inputs": [{"name": "x"}, {"name": "x"}]}, "duplicate input"),
    ({"inputs": [{"name": "amount"}], "steps": [{"id": "amount", "kind": "calc", "expr": "1"}]}, "both input and step"),
    ({"inputs": [{"name": "in"}]}, "reserved"),
    ({"result": []}, "at least 1"),
    ({"result": [{"name": "a", "expr": "1"}, {"name": "a", "expr": "2"}]}, "duplicate result"),
    ({"steps": [{"id": "s", "kind": "lookup", "table": "limits"}]}, "key"),
    ({"steps": [{"id": "s", "kind": "rules", "rules": []}]}, "at least one rule"),
    ({"steps": [{"id": f"s{i}", "kind": "calc", "expr": "1"} for i in range(13)]}, "at most 12"),
])
def test_definition_refuses(patch, text):
    with pytest.raises(DefinitionError) as e:
        definition_from_dict(agent_def(tool(**patch)))
    assert text in str(e.value)


def test_lookup_table_must_be_a_declared_table_and_required_tools_accept_formula_names():
    with pytest.raises(DefinitionError, match="not one of this agent's tables"):
        definition_from_dict(definition(tools=["submit_output"], custom_tools=[BUDGET]))
    d = definition_from_dict(agent_def(BUDGET, required_tools=["budget_check"]))
    assert d.required_tools == ["budget_check"]
    with pytest.raises(DefinitionError, match="not in this agent's tools"):
        definition_from_dict(agent_def(BUDGET, required_tools=["nope"]))
    with pytest.raises(DefinitionError, match="switched off"):
        definition_from_dict(agent_def({**BUDGET, "enabled": False}, required_tools=["budget_check"]))


# ---------------------------------------------------------------------------------------------------------------- sandbox refusal
@pytest.mark.parametrize("expr", ['open("/etc/passwd")', 'http.get("https://example.com")', 'os.system("ls")', "__import__('os')",
                                  'file.read("/x")', 'exec("1")', "eval(amount)", "fetch(category)"])
def test_sandbox_refuses_file_network_and_code_at_save(expr):
    bad = tool(steps=[{"id": "s", "kind": "calc", "expr": expr}], result=[{"name": "r", "type": "string", "expr": "string(s)"}])
    with pytest.raises(DefinitionError) as e:
        definition_from_dict(agent_def(bad))
    assert "sandbox" in str(e.value) and "cannot read files" in str(e.value)
    with pytest.raises(Exception) as e2:  # the draft save refuses it with readable issues and stores nothing
        build_candidate(agent_def(), "formula_tools", [bad])
    assert e2.value.status_code == 422 and "sandbox" in json.dumps(e2.value.detail)


@pytest.mark.parametrize("key", ["script", "code", "python", "url", "http", "file", "command"])
def test_sandbox_refuses_script_like_keys_and_unknown_kinds(key):
    step = {"id": "s", "kind": "calc", "expr": "1", key: "print(1)"}
    with pytest.raises(DefinitionError, match="sandbox"):
        definition_from_dict(agent_def(tool(steps=[step])))
    for kind in ("python", "http", "script", "shell"):
        with pytest.raises(DefinitionError, match="sandbox"):
            definition_from_dict(agent_def(tool(steps=[{"id": "s", "kind": kind, "expr": "1"}])))


def test_sandbox_prescan_ignores_text_and_column_names():
    assert sandbox_problems('category == "open" || label == "http://x"') == []
    assert sandbox_problems("limit_row.row.path == row.file") == []  # a column called path or file is data
    assert len(sandbox_problems("open(x) && os.getenv(y)")) == 2


def test_whole_number_literals_read_as_decimals_when_that_is_what_type_checks():
    from app.agent_builder.tools.custom import double_literals

    assert double_literals('amount > 1000 && name == "a 5" && size(x) > 0') == 'amount > 1000.0 && name == "a 5" && size(x) > 0.0'
    assert double_literals("row.v1 + 2.5 * x2") == "row.v1 + 2.5 * x2"
    d = definition_from_dict(agent_def(tool(steps=[{"id": "s", "kind": "calc", "expr": "size(category) > 0 && amount > 10"}],
                                          result=[{"name": "r", "type": "boolean", "expr": "s"}])))  # mixes both: refused, with a hint
    [issue] = check_formula_tools(d)
    assert "write 1000.0" in issue.message


def test_anything_else_is_refused_by_the_cel_engine_at_save():
    """An expression the pre-scan does not know but CEL does not offer (an invented function, an undeclared name) fails the type check."""
    d = definition_from_dict(agent_def(tool(steps=[{"id": "s", "kind": "calc", "expr": "readlines(category)"}], result=[{"name": "r", "type": "string", "expr": "category"}])))
    issues = check_formula_tools(d)
    assert issues and issues[0].path == "custom_tools[budget_check].steps[0].expr"


# ------------------------------------------------------------------------------------------------------------- save-time type check
def test_save_time_type_errors_have_paths():
    d = definition_from_dict(agent_def(tool(
        steps=[{"id": "limit_row", "kind": "lookup", "table": "limits", "key": "category"}, {"id": "n", "kind": "calc", "expr": "amount + missing_name"}],
        result=[{"name": "status", "type": "number", "expr": '"text"'}, {"name": "ok", "type": "boolean", "expr": "amount"}])))
    paths = {i.path: i.message for i in check_formula_tools(d)}
    assert "custom_tools[budget_check].steps[1].expr" in paths and "missing_name" in paths["custom_tools[budget_check].steps[1].expr"]
    assert "declared as number" in paths["custom_tools[budget_check].result[0].expr"] and "declared as boolean" in paths["custom_tools[budget_check].result[1].expr"]
    d2 = definition_from_dict(agent_def(tool(steps=[{"id": "x", "kind": "calc", "expr": 'lookup("nope", category).v'}], result=[{"name": "r", "type": "string", "expr": "category"}])))
    assert "not one of this agent's tables" in check_formula_tools(d2)[0].message
    assert check_formula_tools(definition_from_dict(agent_def(BUDGET, RULES_TOOL))) == []


# ------------------------------------------------------------------------------------------------------------------------ runtime
async def go(t, args, repo=None, aid=None):
    if repo is None:
        repo, _vid, aid = repo_with(agent_def(t))
    d = definition_from_dict(agent_def(t))
    ctx = ToolContext(repo=repo, agent_id=aid, definition=d, tables={"limits": None})
    return await run_formula(CustomTool.model_validate(t), args, lookup=ctx.validation_context().lookup, tables={"limits"})


async def test_runtime_lookup_and_unknown_key():
    r = await go(BUDGET, {"amount": 4000, "category": "travel"})
    assert r.ok and r.result == {"status": "ok", "limit": 5000.0} and [s["id"] for s in r.steps] == ["limit_row", "within"]
    assert "Looked up travel in limits: found" == r.steps[0]["summary"]
    assert (await go(BUDGET, {"amount": 6000, "category": "travel"})).result["status"] == "over"
    r = await go(BUDGET, {"amount": 1, "category": "yachts"})  # no such row: the formula decides (found is false), no crash
    assert r.ok and r.result == {"status": "over", "limit": 0.0} and r.steps[0]["summary"].endswith("no such row")


async def test_runtime_rule_tables_first_and_all():
    for amount, who, days, flags in ((20000, "director", 5, 2), (3000, "manager", 2, 1), (10, "auto", 0, 0)):
        r = await go(RULES_TOOL, {"amount": amount})
        assert r.ok, r.error
        assert r.result == {"approver": who, "days": days, "flags": flags}
    r = await go(RULES_TOOL, {"amount": 3000})
    assert r.steps[0]["summary"] == "Applied the level rules: rule R2 matched" and "1 matched (A1)" in r.steps[1]["summary"]


async def test_runtime_clear_errors_not_crashes():
    bad_div = tool(inputs=[{"name": "n", "type": "integer"}], steps=[{"id": "q", "kind": "calc", "expr": "100 / (n - n)"}],
                   result=[{"name": "r", "type": "integer", "expr": "q"}])
    r = await go(bad_div, {"n": 3})
    assert not r.ok and r.error.startswith("Step 'q'")
    inf = tool(steps=[{"id": "q", "kind": "calc", "expr": "1 / (amount - amount)"}], result=[{"name": "r", "type": "number", "expr": "q"}])
    r = await go(inf, {"amount": 3, "category": "travel"})
    assert not r.ok and "not a finite number" in r.error
    miss = tool(result=[{"name": "r", "type": "number", "expr": "double(limit_row.row.limit)"}])
    r = await go(miss, {"amount": 1, "category": "yachts"})
    assert not r.ok and "Result 'r'" in r.error and "limit" in r.error
    wrong = tool(result=[{"name": "r", "type": "number", "expr": "limit_row.row.category"}])  # a table value that is text, declared as a number
    r = await go(wrong, {"amount": 3.5, "category": "travel"})
    assert not r.ok and "should be a number" in r.error


async def test_runtime_caps():
    many = tool(inputs=[{"name": "amount", "type": "number"}], steps=[{"id": "s", "kind": "rules", "mode": "all", "rules": [
        {"id": f"R{i}", "when": "amount > 0", "then": {f"v{j}": "amount" for j in range(10)}} for i in range(50)]}],
        result=[{"name": "n", "type": "integer", "expr": "s.count"}])
    r = await go(many, {"amount": 1})
    assert not r.ok and "evaluations" in r.error
    big = tool(inputs=[{"name": "text", "type": "string"}], steps=[], result=[{"name": f"f{i}", "type": "string", "expr": "text"} for i in range(5)])
    r = await go(big, {"text": "x" * 1200})
    assert not r.ok and "longer than 4000" in r.error


async def test_optional_input_default_and_enum_in_the_function_spec():
    t = tool(inputs=[{"name": "amount", "type": "number"}, {"name": "category", "type": "string", "enum": ["travel", "software"], "required": False, "default": "travel"}])
    d = definition_from_dict(agent_def(t))
    [spec] = registry_for(d.tools, d.custom_tools).specs(["budget_check"])
    params = spec["function"]["parameters"]
    assert params["required"] == ["amount"] and params["properties"]["category"]["enum"] == ["travel", "software"] and params["additionalProperties"] is False
    assert (await go(t, {"amount": 10})).result["status"] == "ok"


async def test_a_run_is_tenant_scoped_through_the_run_repository():
    repo, _vid, aid = repo_with(agent_def(BUDGET))
    other = MemoryRepo("tenant-b")
    other.add_table(aid, "limits", ["category"], [{"category": "travel", "limit": 1}])
    d = definition_from_dict(agent_def(BUDGET))
    ctx = ToolContext(repo=other, agent_id=aid, definition=d, tables={"limits": None})
    r = await run_formula(CustomTool.model_validate(BUDGET), {"amount": 4000, "category": "travel"}, lookup=ctx.validation_context().lookup, tables={"limits"})
    assert r.result["limit"] == 1.0  # reads only what ITS repository serves


# -------------------------------------------------------------------------------------------- scripted-model run + tester parity
async def test_acceptance_budget_check_is_called_in_a_run_and_tester_gives_the_same_answer():
    defn = agent_def(BUDGET, required_tools=["budget_check"])
    repo, vid, aid = repo_with(defn)
    call = ("budget_check", {"amount": 6000, "category": "travel"})
    runner, fake = make_runner(repo, [submit(GOOD), tool_turn(call), submit(GOOD)], validator_factory=cel_validator_factory())
    env = await runner.run_version(vid, {"ticket": {"subject": "Laptop", "body": "Please buy."}})
    assert env["status"] == "succeeded"
    steps = repo.steps[env["run_id"]]
    [called] = [s for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name") == "budget_check"]
    assert called["response"]["ok"] is True and called["response"]["result"] == {"status": "over", "limit": 5000.0}
    [event] = [s for s in steps if (s["request"] or {}).get("event") == "formula_tool"]
    assert [x["id"] for x in event["response"]["steps"]] == ["limit_row", "within"] and event["response"]["steps"][0]["summary"].startswith("Looked up travel")
    gated = [s for s in steps if (s["request"] or {}).get("event") == "required_tools"]
    assert len(gated) == 1  # the first submit came before the required tool and was refused
    offered = [t["function"]["name"] for t in fake.requests[0].tools]
    assert "budget_check" in offered and "submit_output" in offered  # offered to the model as a function tool
    # the tester, same tool, same inputs
    d = definition_from_dict(defn)
    t = await run_tester(repo, aid, d, d.custom_tools[0], {"amount": 6000, "category": "travel"})
    assert t["ok"] and t["result"] == called["response"]["result"] and t["steps"] == event["response"]["steps"]


async def test_tester_and_run_agree_on_errors_too():
    d = definition_from_dict(agent_def(BUDGET))
    repo, _vid, aid = repo_with(agent_def(BUDGET))
    wrong = await run_tester(repo, aid, d, d.custom_tools[0], {"amount": "lots", "category": "travel"})  # same argument validation as a run
    assert not wrong["ok"] and "invalid arguments" in wrong["error"]
    ctx = ToolContext(repo=repo, agent_id=aid, definition=d, tables={"limits": None})
    res = await registry_for(d.tools, d.custom_tools).execute("budget_check", json.dumps({"amount": "lots", "category": "travel"}), ctx)
    assert not res.ok and res.error == wrong["error"]


def test_validate_tool_reports_every_kind_of_problem():
    d = definition_from_dict(agent_def())
    assert validate_tool(BUDGET, d)[1] == []
    assert validate_tool({**BUDGET, "name": "x"}, d)[0] is None
    _t, issues = validate_tool(tool(steps=[{"id": "s", "kind": "calc", "expr": "open('f')"}]), d)
    assert issues and "sandbox" in issues[0]["message"]
    _t, issues = validate_tool(tool(result=[{"name": "r", "type": "boolean", "expr": "amount"}]), d)
    assert issues[0]["path"] == "result[0].expr"


# ------------------------------------------------------------------------------------------------------------- diff and the routes
def test_diff_shows_formula_tool_changes():
    a, b = agent_def(), agent_def(BUDGET)
    out = diff_definitions(definition_from_dict(a).to_dict(), definition_from_dict(b).to_dict())
    assert out["formula_tools"]["added"] == ["budget_check"] and out["changed"] is True and "custom_tools" not in out["other_sections_changed"]


class FakeDrafts:
    """The in-memory stand-in for DraftRepository: one head version, bumped by every save."""

    repo = None

    def __init__(self, repo):
        self.repo = repo

    async def head(self, agent_id):
        return self.repo.head

    async def get_setting(self, key):
        return None

    async def save(self, agent_id, new_definition, *, expected_etag, actor, actor_role, section, note, publish, publish_issues=None, may_link=False):
        from app.agent_builder.definition.schema import content_hash

        head = self.repo.head
        if etag_of(head) != expected_etag:
            raise draft_repo.StaleEtagError(etag_of(head))
        if content_hash(new_definition) == head["content_hash"]:
            return {"version": head, "outcome": "unchanged"}
        v = {**head, "number": head["number"] + 1, "definition": new_definition, "content_hash": content_hash(new_definition), "state": "published", "note": note}
        self.repo.head = v
        self.repo.saved.append((section, note))
        return {"version": v, "outcome": "published" if publish and not publish_issues else "draft"}


@pytest.fixture
def api(monkeypatch):
    from app.agent_builder.definition.schema import content_hash

    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(draft_repo, "DraftRepository", FakeDrafts)
    repo, vid, aid = repo_with(agent_def())
    doc = repo.versions[vid]["definition"]
    repo.head = {"id": vid, "agent_id": aid, "number": 1, "state": "published", "definition": doc, "content_hash": content_hash(doc), "meta": {}}
    repo.saved = []
    repo.agents[aid].update(name="Toy", kind="extract")

    async def find_agent_by_slug(slug):
        return repo.agents[aid]

    repo.find_agent_by_slug = find_agent_by_slug
    app = FastAPI()
    for r in (run_api.router, draft_api.router, formula_api.router):
        app.include_router(r)

    async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    with TestClient(app) as c:
        c.repo = repo
        yield c


H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}


def test_routes_create_test_edit_delete(api):
    etag = api.get(BASE + "/tools", headers=H).json()["etag"]
    view = api.get(BASE + "/tools", headers=H).json()
    assert view["formula"] == [] and [o["kind"] for o in view["other_kinds"]] == ["http", "agent", "mcp"] and view["editor"]["tables"][0]["name"] == "limits"
    assert view["builtin"][0]["name"] == "submit_output"
    # test before saving: validation only, then with inputs
    assert api.post(BASE + "/tools/formula/test", json={"tool": BUDGET}, headers=H).json() == {"valid": True, "ran": False, "issues": []}
    t = api.post(BASE + "/tools/formula/test", json={"tool": BUDGET, "inputs": {"amount": 6000, "category": "travel"}}, headers=H).json()
    assert t["ok"] and t["result"] == {"status": "over", "limit": 5000.0} and t["explanation"][0].startswith("Looked up travel")
    bad = api.post(BASE + "/tools/formula/test", json={"tool": tool(steps=[{"id": "s", "kind": "calc", "expr": "open('x')"}])}, headers=H).json()
    assert bad["valid"] is False and "sandbox" in bad["issues"][0]["message"]
    # save: needs the ETag, refuses a stale one, refuses a sandbox violation without storing anything
    assert api.put(BASE + "/tools/formula/budget_check", json={"tool": BUDGET}, headers=H).status_code == 422
    r = api.put(BASE + "/tools/formula/budget_check", json={"tool": BUDGET, "etag": "v9-aaaa"}, headers=H)
    assert r.status_code == 409 and r.json()["detail"]["error"] == "stale_etag"
    r = api.put(BASE + "/tools/formula/evil", json={"tool": tool(name="evil", steps=[{"id": "s", "kind": "calc", "expr": 'http.get("https://example.com")'}]), "etag": etag}, headers=H)
    assert r.status_code == 422 and "sandbox" in json.dumps(r.json()) and api.repo.saved == []
    r = api.put(BASE + "/tools/formula/budget_check", json={"tool": BUDGET, "required": True, "etag": etag}, headers=H)
    assert r.status_code == 200 and r.json()["live"] is True and r.json()["tool"]["name"] == "budget_check"
    assert api.repo.saved == [("formula_tools", "Added formula tool budget_check")]
    view = api.get(BASE + "/tools", headers=H).json()
    assert [f["name"] for f in view["formula"]] == ["budget_check"] and view["formula"][0]["required"] is True
    stored = definition_from_dict(api.repo.head["definition"])
    assert stored.required_tools == ["budget_check"] and stored.custom_tools[0].name == "budget_check"
    # the draft view and section read carry it too
    assert api.get(BASE + "/sections/formula_tools", headers=H).json()["value"][0]["name"] == "budget_check"
    # rename keeps it required; deleting removes it from required_tools as well
    etag = view["etag"]
    r = api.put(BASE + "/tools/formula/budget_check", json={"tool": {**BUDGET, "name": "spend_check"}, "etag": etag}, headers=H)
    assert r.status_code == 200 and definition_from_dict(api.repo.head["definition"]).required_tools == ["spend_check"]
    assert api.delete(BASE + "/tools/formula/nope", params={"etag": r.json()["etag"]}, headers=H).status_code == 404
    r = api.delete(BASE + "/tools/formula/spend_check", params={"etag": r.json()["etag"]}, headers=H)
    assert r.status_code == 200
    gone = definition_from_dict(api.repo.head["definition"])
    assert gone.custom_tools is None and gone.required_tools == []


def test_routes_need_edit_permission_and_the_right_tenant(api):
    assert api.get(BASE + "/tools", headers={**H, "X-Actor-Role": "viewer"}).status_code == 403
    assert api.post(BASE + "/tools/formula/test", json={"tool": BUDGET}, headers={**H, "X-Actor-Role": "viewer"}).status_code == 403
    assert api.put(BASE + "/tools/formula/x", json={"tool": BUDGET, "etag": "v1-aa"}, headers={**H, "X-Actor-Role": "viewer"}).status_code == 403
    other = BASE.replace(TENANT, "22222222-2222-2222-2222-222222222222")
    assert api.get(other + "/tools", headers=H).status_code == 403
    assert api.get(BASE + "/tools", headers={k: v for k, v in H.items() if k != "X-Gateway-Key"}).status_code == 401
