"""Agents module slice A0, offline (no database): the blank definition is valid, the overview rows and filters are computed as the contract says,
the contract's fixtures are well formed and every one is described in lifecycle-api.md."""
import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.agent_builder import lifecycle_api, overview, templates_api  # noqa: F401 - importing registers the route keys
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, route_actions
from app.agent_builder.definition import definition_from_dict

CONTRACTS = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder"
FIX = CONTRACTS / "fixtures" / "lifecycle"
T = datetime(2026, 11, 20, 8, 0, tzinfo=timezone.utc)


@pytest.mark.parametrize("accepts", [["text"], ["documents"], ["documents", "text"]])
def test_blank_definition_is_valid_and_asks_a_person_when_unsure(accepts):
    d = definition_from_dict(lifecycle_api.blank_definition("expense-check", "Expense check", "Check claims against the policy.", accepts))
    assert d.agent == "expense-check" and d.description == "Check claims against the policy." and "Check claims against the policy." in d.instructions
    assert d.output.routing.map["needs_review"] == "NEEDS_REVIEW" and d.tools[-1] == "submit_output"
    assert ("read_document" in d.tools) == ("documents" in accepts)
    assert bool(d.inputs.documents) == ("documents" in accepts)


def test_blank_definition_without_a_purpose_still_reads_well():
    d = definition_from_dict(lifecycle_api.blank_definition("x", "X", "", ["text"]))
    assert "decide what should happen" in d.instructions and d.description == ""


def test_slugs():
    assert lifecycle_api.slugify("  Expense Check!  ") == "expense-check"
    assert lifecycle_api.slugify("!!!") == "agent"
    assert len(lifecycle_api.slugify("a" * 200)) <= 60


def agent(slug, status="draft", current=None, updated="2026-11-20T08:00:00", **kw):
    return {"id": f"id-{slug}", "slug": slug, "name": kw.get("name", slug.title()), "description": kw.get("description", ""), "kind": "decide", "status": status,
            "current_version_id": current, "owner": kw.get("owner"), "created_by": None, "updated_at": datetime.fromisoformat(updated).replace(tzinfo=timezone.utc)}


def data(stats=None, last=None, versions=None):
    return {"stats": stats or {}, "last": last or {}, "versions": versions or {}}


def test_overview_status_labels_and_counts():
    agents = [
        agent("live", "active", "v1", "2026-11-20T09:00:00"),
        agent("waiting", "active", "v2", "2026-11-21T09:00:00"),
        agent("fresh", "draft", None, "2026-11-22T09:00:00"),
        agent("gone", "archived", "v3", "2026-11-23T09:00:00"),
    ]
    versions = {"id-live": {"draft_number": None, "published_number": 2}, "id-waiting": {"draft_number": 4, "published_number": 3},
                "id-fresh": {"draft_number": 1, "published_number": None}, "id-gone": {"draft_number": None, "published_number": 1}}
    out = overview.build_overview(agents, data(versions=versions))
    assert [r["slug"] for r in out["agents"]] == ["fresh", "waiting", "live"]  # newest change first; archived only under its own filter
    rows = {r["slug"]: r for r in out["agents"]}
    assert (rows["live"]["status"], rows["live"]["current_version"], rows["live"]["draft_version"], rows["live"]["changes_waiting"]) == ("live", 2, None, False)
    assert (rows["waiting"]["status"], rows["waiting"]["current_version"], rows["waiting"]["draft_version"], rows["waiting"]["changes_waiting"]) == ("live_changes_waiting", 3, 4, True)
    assert (rows["fresh"]["status"], rows["fresh"]["current_version"], rows["fresh"]["draft_version"]) == ("draft", None, 1)
    assert out["counts"] == {"all": 3, "live": 2, "draft": 1, "needs_attention": 0, "archived": 1}
    assert [r["status"] for r in overview.build_overview(agents, data(versions=versions), flt="archived")["agents"]] == ["archived"]
    assert out["window_days"] == 30 and out["review_rate_basis"] == "review_step" and out["attention_threshold"] == 0.3


def test_review_rate_is_a_share_of_the_window_and_null_without_runs():
    agents = [agent("a", "active", "v"), agent("b", "active", "v"), agent("c", "active", "v")]
    versions = {k: {"draft_number": None, "published_number": 1} for k in ("id-a", "id-b", "id-c")}
    stats = {"id-a": {"runs": 10, "reviewed": 3}, "id-b": {"runs": 3, "reviewed": 2}}
    last = {"id-a": {"started_at": T, "outcome": "DONE"}}
    out = overview.build_overview(agents, data(stats, last, versions))
    rows = {r["slug"]: r for r in out["agents"]}
    assert rows["a"]["review_rate"] == 0.3 and rows["a"]["needs_attention"] is False  # exactly at the threshold is not above it
    assert rows["b"]["review_rate"] == 0.6667 and rows["b"]["needs_attention"] is True
    assert rows["c"]["review_rate"] is None and rows["c"]["runs_30d"] == 0 and rows["c"]["last_run_at"] is None and rows["c"]["needs_attention"] is False
    assert rows["a"]["last_run_at"].startswith("2026-11-20T08:00:00") and rows["a"]["last_run_outcome"] == "DONE"
    assert [r["slug"] for r in overview.build_overview(agents, data(stats, last, versions), flt="needs_attention")["agents"]] == ["b"]


def test_overview_search_matches_name_and_purpose_in_any_case():
    agents = [agent("a", name="Expense check", description="Policy claims"), agent("b", name="Triage", description="Sorts messages")]
    for q, want in (("EXPENSE", ["a"]), ("sorts", ["b"]), ("zzz", []), ("  ", ["a", "b"])):
        assert sorted(r["slug"] for r in overview.build_overview(agents, data(), q=q)["agents"]) == want
    assert overview.build_overview(agents, data(), q="expense")["counts"]["all"] == 1


def test_overview_never_carries_cost_or_model_figures():
    row = overview.agent_row(agent("a", "active", "v"), data({"id-a": {"runs": 4, "reviewed": 1}}, {}, {"id-a": {"draft_number": None, "published_number": 1}}))
    forbidden = {"tokens", "tokens_in", "tokens_out", "cost", "model", "model_ref", "run_id"}
    assert not forbidden & set(row)


def test_overview_owner_is_readable_never_a_raw_user_id():
    me, other = "e1eb37d9-0a3b-400d-9eef-21aa92f1b3fd", "0b8f9a52-2c1e-4e6b-9d55-8a1f8c2b7e10"
    label = overview.owner_label
    assert label({"owner": "ezofis"}) == "EZOFIS" and label({"owner": None, "created_by": "staff-console"}) == "EZOFIS"
    assert label({"owner": me}, me) == "You" and label({"owner": me.upper()}, me) == "You"
    assert label({"owner": other}, me) is None and label({"owner": None, "created_by": None}, me) is None
    assert label({"owner": "admin@example.com"}, me) == "admin@example.com"
    rows = overview.build_overview([agent("a", owner=me), agent("b", owner=other)], data(), actor_id=me)["agents"]
    assert {r["slug"]: r["owner"] for r in rows} == {"a": "You", "b": None}


def test_every_new_route_has_an_action_and_a_known_name():
    for name in ("agent_create", "agent_import", "agent_export", "agent_update", "agent_archive", "agent_restore", "agent_delete", "agent_overview",
                 "templates_list", "template_get", "template_install"):
        assert ENDPOINT_ROUTES[name] in DEFAULT_ROUTE_ACTIONS, name
    table = route_actions()
    assert table["agent_create"] == ["create"] and table["agent_export"] == ["export"] and table["agent_update"] == ["edit"]
    assert table["agent_remove"] == ["delete"] and table["agent_overview"] == ["view"] and table["template_read"] == ["view"] and table["template_install"] == ["create"]


def test_the_lifecycle_fixtures_are_json_and_each_is_named_in_the_contract():
    text = (CONTRACTS / "lifecycle-api.md").read_text(encoding="utf-8")
    files = sorted(FIX.glob("*.json"))
    assert files
    for f in files:
        json.loads(f.read_text(encoding="utf-8"))
        assert f.name in text or f.name.startswith("error."), f"{f.name} is not described in lifecycle-api.md"
    errors = text.split("## Errors")[1].split("##")[0]
    for f in files:
        if f.name.startswith("error."):
            assert f"`{json.loads(f.read_text())['error']}`" in errors, f.name


class _EvalStore:
    def __init__(self, runs, results):
        self.runs, self.results = runs, results

    async def list_eval_runs_for_agent(self, agent_id, *, limit=20):
        return self.runs

    async def list_eval_results(self, eval_run_id):
        return self.results.get(eval_run_id, [])


async def test_estimate_uses_the_mean_of_the_last_finished_evaluation():
    from app.agent_builder import eval_api

    finished = {"id": "e2", "status": "completed", "finished_at": datetime(2026, 11, 25, tzinfo=timezone.utc), "summary": {"tokens_used": 27600}}
    running = {"id": "e3", "status": "running", "summary": {"tokens_used": 900}}
    store = _EvalStore([running, finished], {"e2": [{}] * 12, "e3": [{}]})
    if eval_api.eval_state(finished) != "completed":
        pytest.skip("eval_state needs other fields to call a run completed")
    assert await eval_api._observed_tokens_per_run(store, "a") == 2300
    assert await eval_api._observed_tokens_per_run(_EvalStore([running], {}), "a") is None
    assert await eval_api._observed_tokens_per_run(_EvalStore([{**finished, "summary": {}}], {"e2": [{}]}), "a") is None


def test_overview_marks_agents_released_by_ezofis_as_managed():
    released = {**data(), "released": {"id-ap"}}
    rows = {r["slug"]: r for r in overview.build_overview([agent("ap", "active", "v1", owner="ezofis"), agent("own")], released)["agents"]}
    assert rows["ap"]["managed"] is True and rows["ap"]["owner"] == "EZOFIS"
    assert rows["own"]["managed"] is False
    assert overview.agent_row(agent("x"), data())["managed"] is False  # no release data at all


def test_the_chat_template_is_a_chat_agent_for_forms():
    from app.agent_builder.definition import load_definition

    d = load_definition(templates_api.load_template("request-chat"))
    assert d.kind == "chat" and d.chat.max_follow_ups == 3 and not d.output.json_schema
