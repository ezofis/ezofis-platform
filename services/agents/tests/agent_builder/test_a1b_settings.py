"""Slice A1b: account settings, the gate default, tighten-only per-agent rules and the first-version minimum. No database: an in-memory
stand-in for the tenant settings table is enough. Fixtures: contracts/agent-builder/fixtures/settings/*.json."""
import json
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import draft_api, settings_api
from app.agent_builder.api_common import Actor
from app.agent_builder.publish import effective_thresholds, first_version_reasons, judge
from tests.agent_builder.byo_support import GATEWAY_KEY

FIX = Path(__file__).resolve().parents[4] / "contracts" / "agent-builder" / "fixtures" / "settings"
T = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{T}"
SERVER = {"min_critical_pass_rate": 1.0, "min_overall_match": None, "max_failed_rate": 0.0}


def fixture(name: str) -> Any:
    return json.loads((FIX / name).read_text(encoding="utf-8"))


# ---------------------------------------------------------------------------------------------------------- an in-memory settings table
class _Conn:
    def __init__(self, store: dict[str, Any]):
        self.s = store

    @asynccontextmanager
    async def transaction(self):
        yield

    async def execute(self, sql: str, *args: Any) -> None:
        if sql.startswith("SELECT pg_advisory"):
            return
        if sql.startswith("DELETE") and "LIKE" in sql:
            prefix = args[1].rstrip("%")
            for k in [k for k in self.s if k.startswith(prefix)]:
                del self.s[k]
        elif sql.startswith("DELETE"):
            self.s.pop(args[1], None)
        elif sql.startswith("INSERT"):
            self.s[args[1]] = json.loads(args[2])

    async def fetchrow(self, sql: str, *args: Any) -> Any:
        return {"value": self.s[args[1]]} if args[1] in self.s else None


class _Pool(_Conn):
    @asynccontextmanager
    async def acquire(self):
        yield self

    async def fetchrow(self, sql: str, *args: Any) -> Any:
        return {"value": self.s[args[1]]} if args[1] in self.s else None

    async def fetch(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        prefix = args[1].rstrip("%")
        return [{"key": k} for k in self.s if k.startswith(prefix)]


class FakeRepo:
    tenant_id = T

    def __init__(self, agents: list[dict[str, Any]] | None = None):
        self.store: dict[str, Any] = {}
        self._pool = _Pool(self.store)
        self.agents = agents if agents is not None else []

    async def list_agents(self, **kw: Any) -> list[dict[str, Any]]:
        return self.agents

    async def find_agent_by_slug(self, slug: str) -> Any:
        return next((a for a in self.agents if a["slug"] == slug), None)


def agent(n: int, status: str = "active") -> dict[str, Any]:
    return {"id": f"00000000-0000-4000-8000-00000000000{n}", "slug": f"agent-{n}", "status": status, "publish_policy": {}}


def admin() -> Actor:
    return Actor(id="admin@example.com", role="tenant_admin", perms=frozenset(config_actions()))


def config_actions():
    from app.agent_builder.api_common import ACTIONS

    return ACTIONS


def viewer() -> Actor:
    return Actor(id="viewer@example.com", role="tenant_user", perms=frozenset({"view"}))


# ------------------------------------------------------------------------------------------------------------------------- the settings
@pytest.mark.asyncio
async def test_defaults_are_the_decided_ones_and_match_the_fixture():
    repo = FakeRepo([agent(1), agent(2)])
    view = await settings_api.settings_view(repo, admin())
    expected = fixture("settings.get.json")
    assert view["thresholds"] == expected["thresholds"]
    assert view["gate"] == expected["gate"]
    assert set(view) == set(expected)
    assert view["thresholds"]["correct_decisions"] == {"value": 0.9, "source": "default"}
    assert view["thresholds"]["min_cases"] == {"value": 5, "source": "default"}


@pytest.mark.asyncio
async def test_a_viewer_reads_the_rules_but_not_who_changed_them_and_cannot_change():
    repo = FakeRepo([agent(1)])
    await settings_api.apply_changes(repo, admin(), {"gate_enabled": True, "correct_decisions": 0.95, "min_cases": 8})
    seen = await settings_api.settings_view(repo, viewer())
    assert seen["can_change"] is False
    assert "recent_changes" not in seen and seen["updated_by"] is None
    assert seen["thresholds"]["correct_decisions"] == {"value": 0.95, "source": "tenant"}
    assert set(seen) == set(fixture("settings.get.viewer.json"))
    mine = await settings_api.settings_view(repo, admin())
    assert mine["updated_by"] == "admin@example.com" and mine["recent_changes"][0]["changes"]["min_cases"] == {"from": None, "to": 8}
    assert set(mine) == set(fixture("settings.put.response.json"))


@pytest.mark.asyncio
async def test_a_change_is_stored_logged_and_null_puts_a_value_back():
    repo = FakeRepo()
    done = await settings_api.apply_changes(repo, admin(), {"important_cases": 0.8})
    assert done == {"important_cases": {"from": None, "to": 0.8}}
    assert (await settings_api.load_rules(repo, SERVER))["min_critical_pass_rate"] == {"value": 0.8, "source": "tenant"}
    assert await settings_api.apply_changes(repo, admin(), {"important_cases": 0.8}) == {}  # nothing changed: no log entry
    assert len(repo.store[settings_api.KEY_LOG]) == 1
    await settings_api.apply_changes(repo, admin(), {"important_cases": None})
    assert (await settings_api.load_rules(repo, SERVER))["min_critical_pass_rate"] == {"value": 1.0, "source": "server default"}
    assert len(repo.store[settings_api.KEY_LOG]) == 2


@pytest.mark.parametrize("raw,path", [
    ({"correct_decisions": 1.5}, "correct_decisions"), ({"important_cases": "high"}, "important_cases"), ({"important_cases": True}, "important_cases"),
    ({"min_cases": 0}, "min_cases"), ({"min_cases": 2.5}, "min_cases"), ({"min_cases": 501}, "min_cases"), ({"gate_enabled": "yes"}, "gate_enabled"),
    ({"model": "x"}, "model"),
])
def test_bad_values_are_refused_with_plain_messages(raw, path):
    with pytest.raises(Exception) as err:
        settings_api.parse_changes(raw)
    detail = err.value.detail
    assert detail["error"] == "invalid" and detail["issues"][0]["path"] == path and detail["issues"][0]["message"].endswith(".")


def test_an_empty_or_non_object_body_is_refused_and_integers_are_valid_rates():
    for raw in ({}, [], "x"):
        with pytest.raises(Exception):
            settings_api.parse_changes(raw)
    assert settings_api.parse_changes({"important_cases": 1, "correct_decisions": 0, "min_cases": 5, "gate_enabled": None}) == {
        "important_cases": 1.0, "correct_decisions": 0.0, "min_cases": 5, "gate_enabled": None}


# ----------------------------------------------------------------------------------------------------------------------------- the gate
@pytest.mark.asyncio
async def test_a_new_agent_starts_gated_and_a_live_one_keeps_its_setting():
    legacy, fresh = agent(1), agent(2)
    repo = FakeRepo([legacy, fresh])
    assert await settings_api.stamp_new_agent(repo, fresh["id"]) is True
    legacy_mode = await draft_api.save_mode(repo, legacy)
    fresh_mode = await draft_api.save_mode(repo, fresh)
    assert legacy_mode["mode"] == "live" and legacy_mode["gate_off_for_agent"] is True and legacy_mode["gate_scope"] == "default"
    assert fresh_mode["mode"] == "draft" and fresh_mode["gate_off_for_agent"] is False and fresh_mode["gate_scope"] == "agent"
    assert set(legacy_mode) == set(fixture("draft-settings.get.json"))
    assert "gate_off_for_agent" not in await draft_api.save_mode(repo)  # callers without an agent see the old answer
    view = await settings_api.settings_view(repo, admin())
    assert view["gate"]["agents_without_gate"] == 1 and view["gate"]["enabled"] is False and view["gate"]["new_agents"] is True


@pytest.mark.asyncio
async def test_turning_the_gate_on_covers_every_agent_and_off_on_purpose_is_respected():
    a, b = agent(1), agent(2)
    repo = FakeRepo([a, b])
    await settings_api.stamp_new_agent(repo, b["id"])
    await settings_api.apply_changes(repo, admin(), {"gate_enabled": True})
    assert not [k for k in repo.store if k.startswith("agent_gate:")]  # the account switch alone decides now
    assert (await draft_api.save_mode(repo, a))["gate_scope"] == "tenant" and (await draft_api.save_mode(repo, a))["mode"] == "draft"
    assert (await settings_api.settings_view(repo, admin()))["gate"]["agents_without_gate"] == 0
    await settings_api.apply_changes(repo, admin(), {"gate_enabled": False})
    assert await settings_api.stamp_new_agent(repo, "00000000-0000-4000-8000-000000000009") is False  # an admin chose off: no start mark
    view = await settings_api.settings_view(repo, admin())
    assert view["gate"] == {"enabled": False, "source": "tenant", "new_agents": False, "agents_without_gate": 2}
    assert (await draft_api.save_mode(repo, b))["mode"] == "live"


@pytest.mark.asyncio
async def test_an_archived_agent_is_not_counted():
    repo = FakeRepo([agent(1), agent(2, status="archived")])
    assert (await settings_api.settings_view(repo, admin()))["gate"]["agents_without_gate"] == 1


# ------------------------------------------------------------------------------------------------------------------ tighten-only policy
def test_without_account_defaults_the_old_behaviour_is_unchanged():
    th = effective_thresholds({"min_critical_pass_rate": 0.5}, SERVER)
    assert th["min_critical_pass_rate"] == {"value": 0.5, "source": "agent"}


def test_an_agent_can_ask_for_more_than_the_account_but_never_less():
    tenant = {"min_critical_pass_rate": {"value": 0.9, "source": "tenant"}, "min_overall_match": {"value": 0.9, "source": "default"}}
    th = effective_thresholds({"min_critical_pass_rate": 0.5, "min_overall_match": 0.95}, SERVER, tenant)
    assert th["min_critical_pass_rate"] == {"value": 0.9, "source": "tenant"}  # an old looser value is read as the account value
    assert th["min_overall_match"] == {"value": 0.95, "source": "agent"}
    assert effective_thresholds(None, SERVER, tenant)["min_overall_match"] == {"value": 0.9, "source": "default"}


@pytest.mark.asyncio
async def test_the_policy_route_refuses_a_looser_value(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", "", raising=False)
    repo = FakeRepo([agent(1)])
    saved: dict[str, Any] = {}

    async def set_policy(agent_id, policy, *, actor):
        saved.update(policy)
        return policy

    repo.set_publish_policy = set_policy  # type: ignore[attr-defined]
    app = FastAPI()
    app.include_router(run_api.router)

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    client = TestClient(app, raise_server_exceptions=False)
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": T}
    bad = client.put(f"{BASE}/agents/agent-1/publish-policy", headers=h, json={"min_critical_pass_rate": 0.5, "min_overall_match": None})
    assert bad.status_code == 422
    assert bad.json()["detail"]["error"] == "looser_than_tenant" and bad.json()["detail"]["minimum"] == 1.0 and not saved
    assert set(bad.json()["detail"]) == set(fixture("error.looser_than_tenant.json"))
    ok = client.put(f"{BASE}/agents/agent-1/publish-policy", headers=h, json={"min_critical_pass_rate": 1, "min_overall_match": 0.95})
    assert ok.status_code == 200, ok.text
    assert ok.json()["effective"]["min_overall_match"] == {"value": 0.95, "source": "agent"}
    assert set(ok.json()) == set(fixture("policy.get.json"))
    got = client.get(f"{BASE}/agents/agent-1/publish-policy", headers=h)
    assert set(got.json()["tenant_defaults"]) == {"min_critical_pass_rate", "min_overall_match"}


# ------------------------------------------------------------------------------------------------------ the first-version minimum cases
def _eval(cases: Any = 5, **extra: Any) -> dict[str, Any]:
    res = {"rulebooks": {}, "resources": {}}
    s = {"version_content_hash": "h1", "resource_revisions": res, "resource_revisions_end": res, "skipped": 0, "store_errors": 0, "cap_reached": False,
         "summary": {"k": {"critical_n": 3, "critical_pass_rate": 1.0, "failed_rate": 0.0, "runs": 3}}, **extra}
    if cases is not None:
        s["cases"] = cases
    return {"id": "e1", "agent_version_id": "v1", "status": "completed", "repeat_n": 1, "summary": s}


V = {"id": "v1", "content_hash": "h1"}
RES = {"rulebooks": {}, "resources": {}}


def _judge(e: dict[str, Any], rules: Any) -> list[str]:
    return judge(e, V, thresholds=effective_thresholds(None, SERVER), current_resources=RES, rules=rules)[0]


def test_the_first_version_needs_the_minimum_number_of_cases():
    rules = {"min_cases": 5, "first_version": True}
    assert _judge(_eval(5), rules) == []
    short = _judge(_eval(3), rules)
    assert short == fixture("publish.error.min_cases.json")["reasons"]
    assert "add 1 more test case and run" in _judge(_eval(4), rules)[0]
    assert "did not record how many test cases" in _judge(_eval(None), rules)[0]


def test_validator_failures_block_a_first_version():
    out = _judge(_eval(6, validator_failures=2), {"min_cases": 5, "first_version": True})
    assert len(out) == 1 and "2 test cases did not run cleanly" in out[0]
    assert first_version_reasons({"cases": 5, "validator_failures": 1}, 5)[0].startswith("1 test case did not run cleanly")


def test_a_later_version_and_a_call_without_rules_are_unchanged():
    assert _judge(_eval(1), {"min_cases": 5, "first_version": False}) == []
    assert _judge(_eval(1), None) == []
    assert judge(_eval(1), V, thresholds=effective_thresholds(None, SERVER), current_resources=RES)[0] == []


# --------------------------------------------------------------------------------------------------------------------------- authorization
def _client(monkeypatch, repo: FakeRepo) -> TestClient:
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", "", raising=False)
    app = FastAPI()
    app.include_router(settings_api.router)

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    return TestClient(app, raise_server_exceptions=False)


def _h(role: str, perms: str | None = None) -> dict[str, str]:
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": "someone@example.com", "X-Tenant-Id": T}
    if perms:
        h["X-Actor-Perms"] = perms
    return h


def test_everyone_who_can_view_reads_but_only_manage_writes(monkeypatch):
    client = _client(monkeypatch, FakeRepo([agent(1)]))
    url = f"{BASE}/settings"
    assert client.get(url, headers=_h("tenant_user", "view")).json()["can_change"] is False
    assert client.get(url, headers=_h("tenant_user", "edit")).status_code == 403  # edit alone does not include view: roles are explicit
    assert client.put(url, headers=_h("tenant_user", "view,edit,create,export"), json={"min_cases": 6}).status_code == 403
    assert client.put(url, headers=_h("workflow_engine"), json={"min_cases": 6}).status_code == 403
    assert client.get(url, headers=_h("workflow_engine")).status_code == 403
    changed = client.put(url, headers=_h("tenant_user", "view,manage"), json={"min_cases": 6})
    assert changed.status_code == 200 and changed.json()["thresholds"]["min_cases"] == {"value": 6, "source": "tenant"} and changed.json()["can_change"] is True
    assert client.put(url, headers=_h("tenant_admin"), json={"min_cases": 0}).status_code == 422
    other = client.get(url, headers={**_h("tenant_admin"), "X-Tenant-Id": "22222222-2222-2222-2222-222222222222"})
    assert other.status_code == 403  # an admin of another account
    assert client.get(url, headers=_h("staff")).status_code == 200


def test_the_contract_fixtures_are_valid_json_with_the_documented_keys():
    for p in FIX.glob("*.json"):
        json.loads(p.read_text(encoding="utf-8"))
    for name in ("settings.get.json", "settings.get.viewer.json", "settings.put.response.json"):
        d = fixture(name)
        assert set(d["thresholds"]) == {"correct_decisions", "important_cases", "min_cases"}
        assert set(d["gate"]) == {"enabled", "source", "new_agents", "agents_without_gate"}
    split = fixture("role-split.dry-run.json")
    assert split["applied"] is False and split["summary"]["actions_removed"] == sum(len(r["remove"]) for r in split["roles"])


def test_the_case_count_falls_back_to_the_per_kind_blocks_of_a_finished_evaluation():
    done = {"summary": {"a": {"cases": 3}, "b": {"cases": 2}}}  # the runner's final summary keeps only the per-kind blocks
    assert first_version_reasons(done, 5) == []
    assert "used 5" in first_version_reasons(done, 6)[0]
