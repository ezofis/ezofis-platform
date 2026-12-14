"""MCP slice S7: the Agent Builder API gaps a coding agent needs (contracts/agent-builder/mcp-tools.md section 9), offline (in-memory repository,
fake draft store, scripted model; no database, no network, no real model).

G-02 one agent by slug, G-04 idempotent evaluation start and the running evaluation named in the 409, G-06 whole-definition save, G-13 publish
pinned by If-Match, G-14 ``X-Expect-Save-Mode: draft`` refuses a save that would go live."""
import datetime

import pytest

pytest.importorskip("cel_expr_python")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import draft_api, lifecycle_api, overview  # noqa: E402
from app.agent_builder.definition.loader import dump_definition  # noqa: E402
from app.agent_builder.definition.schema import content_hash  # noqa: E402
from app.agent_builder.store import draft_repo  # noqa: E402
from app.agent_builder.store.draft_repo import SETTING_EVALUATION_GATE, etag_of  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.runner_support import MemoryRepo, definition  # noqa: E402
from tests.agent_builder.test_eval_api import AGENT as EVAL_AGENT  # noqa: E402
from tests.agent_builder.test_eval_api import H as EVAL_H  # noqa: E402
from tests.agent_builder.test_eval_api import add_cases, wait_done, world  # noqa: E402,F401 - the evaluation API fixture

TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}"
H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}
DRAFT_ONLY = {**H, "X-Expect-Save-Mode": "draft"}
V2 = "22222222-2222-4222-8222-222222222222"
V3 = "33333333-3333-4333-8333-333333333333"


class FakeDrafts:
    """The draft store in memory: one head per test, the evaluation gate as a tenant setting."""

    settings: dict = {}
    repo = None

    def __init__(self, repo):
        self.repo = repo

    async def head(self, agent_id):
        return dict(self.repo.head)

    async def get_setting(self, key):
        return FakeDrafts.settings.get(key)

    async def save(self, agent_id, new_definition, *, expected_etag, actor, actor_role, section, note, publish, publish_issues=None, may_link=False):
        head = self.repo.head
        if etag_of(head) != expected_etag:
            raise draft_repo.StaleEtagError(etag_of(head))
        live = publish and not publish_issues
        v = {**head, "id": f"v{head['number'] + 1}", "number": head["number"] + 1, "definition": new_definition, "content_hash": content_hash(new_definition),
             "state": "published" if live else "draft", "note": note}
        self.repo.head = v
        self.repo.saved.append((section, note, v["state"]))
        return {"version": v, "outcome": "published" if live else "draft"}


@pytest.fixture
def api(monkeypatch):
    FakeDrafts.settings = {}
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(draft_repo, "DraftRepository", FakeDrafts)
    repo = MemoryRepo(TENANT)
    vid = repo.add_agent_version(definition())
    aid = repo.versions[vid]["agent_id"]
    doc = repo.versions[vid]["definition"]
    repo.versions[vid]["content_hash"] = content_hash(doc)
    repo.head = {"id": vid, "agent_id": aid, "number": 1, "state": "published", "definition": doc, "content_hash": content_hash(doc), "meta": {}}
    repo.saved = []
    repo.agents[aid].update(name="Toy", kind="extract", status="active", description="Qualifies requests.")

    async def no_data(_repo):
        return {"stats": {}, "last": {}, "versions": {}}

    monkeypatch.setattr(overview, "fetch_overview_data", no_data)
    app = FastAPI()
    for r in (run_api.router, draft_api.router, lifecycle_api.router, overview.router):
        app.include_router(r)

    async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    with TestClient(app) as c:
        c.repo = repo
        yield c


def gate(on: bool) -> None:
    FakeDrafts.settings[SETTING_EVALUATION_GATE] = on


def etag(api) -> str:
    return etag_of(api.repo.head)


# ------------------------------------------------------------------------------------------------------------------- G-02
def test_one_agent_has_its_row_versions_etag_and_save_mode(api):
    gate(True)
    r = api.get(f"{BASE}/agent-overview/toy", headers=H)
    assert r.status_code == 200, r.text
    a = r.json()
    assert a["slug"] == "toy" and a["name"] == "Toy" and a["purpose"] == "Qualifies requests." and a["status"] == "live"
    assert a["etag"] == etag(api) and a["head"]["number"] == 1 and a["live"]["live"] is True and a["pending_draft"] is False
    assert a["save"]["mode"] == "draft" and a["kind"] == "extract"
    assert "sections" not in a and "instructions" not in a  # no section text
    assert api.get(f"{BASE}/agent-overview/nobody", headers=H).status_code == 404
    viewer = {**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view"}
    assert api.get(f"{BASE}/agent-overview/toy", headers=viewer).status_code == 200
    assert api.get(f"{BASE}/agent-overview/toy", headers={**viewer, "X-Actor-Perms": "edit"}).status_code == 403


# ------------------------------------------------------------------------------------------------------------------- G-14
def test_expect_draft_refuses_a_save_that_would_be_live_and_stores_nothing(api):
    gate(False)
    body = {"value": "New instructions.", "etag": etag(api)}
    r = api.put(f"{BASE}/agents/toy/draft/sections/instructions", json=body, headers=DRAFT_ONLY)
    assert r.status_code == 409 and r.json()["detail"]["error"] == "save_would_be_live" and r.json()["detail"]["save"]["mode"] == "live"
    assert api.repo.saved == []
    # without the header (the web) or with "live" the same save goes live, as before
    r = api.put(f"{BASE}/agents/toy/draft/sections/instructions", json=body, headers={**H, "X-Expect-Save-Mode": "live"})
    assert r.status_code == 200 and r.json()["live"] is True


def test_expect_draft_passes_when_the_gate_keeps_a_draft(api):
    gate(True)
    r = api.put(f"{BASE}/agents/toy/draft/sections/instructions", json={"value": "New instructions.", "etag": etag(api)}, headers=DRAFT_ONLY)
    assert r.status_code == 200 and r.json()["outcome"] == "draft" and r.json()["live"] is False
    assert api.repo.saved[-1][2] == "draft"


def test_an_unknown_expect_value_is_ignored():
    from starlette.requests import Request

    from app.agent_builder.api_common import expected_save_mode

    def req(v):
        return Request({"type": "http", "headers": [(b"x-expect-save-mode", v.encode())]})

    assert expected_save_mode(req(" Draft ")) == "draft" and expected_save_mode(req("live")) == "live" and expected_save_mode(req("maybe")) is None


# ------------------------------------------------------------------------------------------------------------------- G-06
def test_whole_definition_put_saves_the_next_version_with_the_etag(api):
    gate(True)
    new = definition(instructions="Qualify the request; ask a person when unsure.")
    text = dump_definition(new, "yaml")
    r = api.put(f"{BASE}/agents/toy/definition", json={"definition": text, "format": "yaml", "etag": etag(api), "note": "From the repo"}, headers=H)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["outcome"] == "draft" and out["live"] is False and out["etag"] == etag(api) and out["found"]["skills"] == 0
    assert api.repo.head["definition"]["instructions"].startswith("Qualify the request") and "version" not in api.repo.head["definition"]
    assert api.repo.saved[-1][:2] == ("definition", "From the repo")
    # a JSON object works too, and the ETag can come from If-Match
    r = api.put(f"{BASE}/agents/toy/definition", json={"definition": definition(instructions="Third.")}, headers={**H, "If-Match": f'"{etag(api)}"'})
    assert r.status_code == 200 and api.repo.head["number"] == 3


def test_whole_definition_put_refusals_store_nothing(api):
    gate(True)
    put = lambda body, headers=H: api.put(f"{BASE}/agents/toy/definition", json=body, headers=headers)  # noqa: E731
    assert put({"definition": definition()}).json()["detail"]["error"] == "etag_required"
    stale = put({"definition": definition(), "etag": "v9-0000"})
    assert stale.status_code == 409 and stale.json()["detail"]["error"] == "stale_etag" and stale.json()["detail"]["current_etag"] == etag(api)
    other = put({"definition": definition(agent="someone-else"), "etag": etag(api)})
    assert other.status_code == 422 and other.json()["detail"]["issues"][0]["path"] == "agent"
    broken = put({"definition": {**definition(), "output": {"json_schema": "nope"}}, "etag": etag(api)})
    assert broken.status_code == 422 and broken.json()["detail"]["error"] == "invalid" and broken.json()["detail"]["issues"]
    gate(False)
    live = put({"definition": definition(instructions="Live?"), "etag": etag(api)}, DRAFT_ONLY)
    assert live.status_code == 409 and live.json()["detail"]["error"] == "save_would_be_live"
    assert api.repo.saved == []
    viewer = {**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view,create"}
    assert put({"definition": definition(), "etag": etag(api)}, viewer).status_code == 403


def test_whole_definition_put_is_live_with_the_gate_off(api):
    gate(False)
    r = api.put(f"{BASE}/agents/toy/definition", json={"definition": definition(instructions="Live now."), "etag": etag(api)}, headers=H)
    assert r.status_code == 200 and r.json()["outcome"] == "published" and r.json()["live"] is True


# ------------------------------------------------------- "Import a new version": adopt + check
WITH_TABLE = {"tools": ["submit_output", "lookup_many"], "resources": [{"name": "price-book", "kind": "table"}]}


@pytest.fixture
def no_table_data(monkeypatch):
    """Every table / rule set is still empty, so the save warns about it (no database here)."""
    from app.agent_builder.store import data_repo

    class Empty:
        def __init__(self, repo):
            pass

        async def newest_number(self, agent_id, name):
            return 0

    monkeypatch.setattr(data_repo, "DataRepository", Empty)


def test_check_says_what_a_file_from_another_agent_would_change_and_stores_nothing(api, no_table_data):
    gate(True)
    before = etag(api)
    other = definition(agent="ftl-quote", name="FTL Quote", instructions="Quote it.", **WITH_TABLE)
    r = api.put(f"{BASE}/agents/toy/definition?check=true", json={"definition": dump_definition(other, "yaml"), "adopt": True}, headers=H)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["ok"] is True and out["issues"] == [] and out["slug"] == "toy" and out["name"] == "Toy"
    assert out["changes"]["tools"] == {"added": ["lookup_many"], "removed": []}
    assert out["changes"]["tables"] == {"added": ["price-book"], "removed": []} and out["changes"]["instructions_changed"] is True
    assert out["changes"]["changed"] is True
    text = " ".join(out["warnings"])
    assert "ftl-quote" in text and "keeps its name 'Toy'" in text and "Table 'price-book' has no data yet" in text
    assert api.repo.saved == [] and etag(api) == before


def test_check_without_adopt_or_with_a_broken_file_lists_the_problems(api):
    put = lambda body: api.put(f"{BASE}/agents/toy/definition?check=true", json=body, headers=H)  # noqa: E731
    other = put({"definition": definition(agent="someone-else")}).json()
    assert other["ok"] is False and other["issues"][0]["path"] == "agent"
    broken = put({"definition": {**definition(), "output": {"json_schema": "nope"}}, "adopt": True})
    assert broken.status_code == 200 and broken.json()["ok"] is False and broken.json()["issues"]
    same = put({"definition": definition(), "adopt": True}).json()
    assert same["ok"] is True and same["changes"]["changed"] is False
    viewer = {**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view,create"}
    assert api.put(f"{BASE}/agents/toy/definition?check=true", json={"definition": definition()}, headers=viewer).status_code == 403
    assert api.repo.saved == []


def test_adopt_saves_the_file_into_this_agent_which_keeps_its_id_and_name(api, no_table_data):
    gate(True)
    other = definition(agent="ftl-quote", name="FTL Quote", instructions="Quote it.", **WITH_TABLE)
    r = api.put(f"{BASE}/agents/toy/definition", json={"definition": other, "adopt": True, "etag": etag(api)}, headers=H)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["outcome"] == "draft" and any("price-book" in w for w in out["warnings"])
    head = api.repo.head["definition"]
    assert head["agent"] == "toy" and head.get("name") != "FTL Quote" and "lookup_many" in head["tools"]
    assert api.repo.agents[api.repo.head["agent_id"]]["name"] == "Toy"
    assert api.repo.saved[-1][:2] == ("definition", "Imported a new version")
    # a stale ETag still stores nothing
    stale = api.put(f"{BASE}/agents/toy/definition", json={"definition": other, "adopt": True, "etag": "v1-0000"}, headers=H)
    assert stale.status_code == 409 and len(api.repo.saved) == 1


# ------------------------------------------------------------------------------------------------------------------- G-13
def _with_draft(api):
    """A draft version 2 on top of the live version 1 (the gate is on), as the head."""
    repo = api.repo
    doc = definition(instructions="Draft two.")
    repo.versions[V2] = {"id": V2, "agent_id": repo.head["agent_id"], "number": 2, "state": "draft", "definition": {**doc, "version": 2},
                           "content_hash": content_hash(doc)}
    repo.head = dict(repo.versions[V2])
    published = []

    async def publish_version(vid, *, check=None, expected_hash=None, meta=None):
        published.append(vid)
        return {**repo.versions[vid], "state": "published", "published_at": None, "meta": meta}

    repo.publish_version = publish_version
    return published


def test_publish_with_if_match_goes_ahead_only_for_the_head_that_was_shown(api, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_gate", False, raising=False)
    published = _with_draft(api)
    shown = etag(api)
    stale = api.post(f"{BASE}/agent-versions/{V2}/publish", json={}, headers={**H, "If-Match": "v2-ffffffffffffffff"})
    assert stale.status_code == 409 and stale.json()["detail"]["error"] == "stale_etag" and stale.json()["detail"]["current_etag"] == shown
    assert published == []
    ok = api.post(f"{BASE}/agent-versions/{V2}/publish", json={}, headers={**H, "If-Match": f'W/"{shown}"'})
    assert ok.status_code == 200, ok.text
    assert published == [V2]


def test_publish_if_match_refuses_when_a_newer_version_is_the_head(api, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "agent_builder_publish_gate", False, raising=False)
    published = _with_draft(api)
    old_etag = etag(api)
    api.repo.versions[V3] = {**api.repo.versions[V2], "id": V3, "number": 3}
    api.repo.head = dict(api.repo.versions[V3])
    r = api.post(f"{BASE}/agent-versions/{V2}/publish", json={}, headers={**H, "If-Match": old_etag})
    assert r.status_code == 409 and r.json()["detail"]["error"] == "stale_etag" and published == []
    # the web sends no If-Match and keeps today's behaviour
    assert api.post(f"{BASE}/agent-versions/{V2}/publish", json={}, headers=H).status_code == 200


# ------------------------------------------------------------------------------------------------------------------- G-04
def test_evaluation_start_with_the_same_idempotency_key_answers_the_same_evaluation(world):  # noqa: F811
    c = world()
    add_cases(c)
    key = {**EVAL_H, "Idempotency-Key": "retry-same-start"}
    first = c.post(EVAL_AGENT + "/evaluations", json={}, headers=key)
    assert first.status_code == 202, first.text
    eid = first.json()["evaluation"]["id"]
    c.repo.eval_runs[eid]["started_at"] = datetime.datetime.now(datetime.timezone.utc)  # the database sets it; the memory store does not
    again = c.post(EVAL_AGENT + "/evaluations", json={}, headers=key)
    assert again.status_code == 202 and again.json()["evaluation"]["id"] == eid and again.json()["replayed"] is True
    wait_done(c, eid)
    assert c.post(EVAL_AGENT + "/evaluations", json={}, headers=key).json()["evaluation"]["id"] == eid  # still the same after it finished
    stored = c.repo.eval_runs[eid]["summary"]["idempotency_key"]
    assert "retry-same-start" not in stored and len(stored) == 64  # only a hash is kept
    # another person with the same key, or a new key, starts a new one
    other = c.post(EVAL_AGENT + "/evaluations", json={}, headers={**key, "X-Actor": "someone@example.com"})
    assert other.status_code == 202 and other.json()["evaluation"]["id"] != eid
    wait_done(c, other.json()["evaluation"]["id"])


def test_an_old_idempotency_key_starts_a_new_evaluation(world):  # noqa: F811
    c = world()
    add_cases(c)
    key = {**EVAL_H, "Idempotency-Key": "retry-old-start"}
    eid = c.post(EVAL_AGENT + "/evaluations", json={}, headers=key).json()["evaluation"]["id"]
    wait_done(c, eid)
    c.repo.eval_runs[eid]["started_at"] = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=11)
    again = c.post(EVAL_AGENT + "/evaluations", json={}, headers=key)
    assert again.status_code == 202 and again.json()["evaluation"]["id"] != eid
    wait_done(c, again.json()["evaluation"]["id"])


def test_a_running_evaluation_is_named_in_the_409(world):  # noqa: F811
    c = world()
    add_cases(c, names=["alpha"])
    ts = next(iter(c.repo.test_sets))
    row = {"id": c.repo._id(), "tenant_id": TENANT, "agent_version_id": c.draft, "test_set_id": ts, "repeat_n": 1, "status": "running",
           "summary": {"total": 4}, "seq": 99, "started_at": datetime.datetime.now(datetime.timezone.utc)}
    c.repo.eval_runs[row["id"]] = row
    busy = c.post(EVAL_AGENT + "/evaluations", json={}, headers=EVAL_H)
    assert busy.status_code == 409
    detail = busy.json()["detail"]
    assert detail["error"] == "evaluation_running" and detail["evaluation"] == {"id": row["id"], "state": "running", "progress": {"done": 0, "total": 4}, "partial": False}
