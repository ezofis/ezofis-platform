"""Agents module A1a: Try it (interactive test) offline: in-memory repository, scripted model."""
import asyncio
import time

import pytest

pytest.importorskip("cel_expr_python")

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import config  # noqa: E402
from app.agent_builder import api as run_api  # noqa: E402
from app.agent_builder import eval_api, readiness, try_api, try_sessions  # noqa: E402
from tests.agent_builder.eval_support import decide  # noqa: E402
from tests.agent_builder.test_eval_api import AGENT, EDITOR as EDIT_ONLY, H, assert_shape, fx, make_world  # noqa: E402


EDITOR = {**EDIT_ONLY, "X-Actor-Perms": "view,edit,create"}


@pytest.fixture
def tryc(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", "g" * 32, raising=False)
    readiness.set_rules_provider(None)
    holder = {}

    def build(plans=None, **kw):
        repo, draft, runner = make_world(plans if plans is not None else {"alpha": [decide("qualify"), decide("disqualify")]}, **kw)
        app = FastAPI()
        app.include_router(eval_api.router)
        app.include_router(try_api.router)
        app.state.agent_builder_runner_factory = lambda request, r: runner

        async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
            return repo

        app.dependency_overrides[run_api.get_repo] = get_repo
        c = TestClient(app)
        c.__enter__()
        holder["c"] = c
        c.repo, c.draft = repo, draft
        return c

    yield build
    if "c" in holder:
        holder["c"].__exit__(None, None, None)


def test_try_draft_answers_in_plain_language_then_follows_up_and_saves_a_case(tryc):
    c = tryc()
    r = c.post(AGENT + "/draft/try", json={"message": "alpha request", "fields": {"amount": 450}}, headers=EDITOR)
    assert r.status_code == 200, r.text
    t = r.json()["try"]
    assert_shape(fx("try.response.json"), r.json())
    assert t["ran"]["target"] == "draft" and t["ran"]["version"]["state"] == "draft" and t["ran"]["label"] == "Running your draft (version 2), not live yet."
    assert t["status"] == "done" and t["output"]["decision"] == "qualify" and t["summary"].startswith("The agent answered: qualify")
    assert t["turn"] == 1 and t["follow_up_allowed"] and t["checks"] and all("ok" in x and "text" in x for x in t["checks"])
    assert t["admin"]["run_id"]
    assert t["admin"]["model"] == "tenant_default:fake" and t["admin"]["version"] == 2  # the model that ran is recorded and shown, and the version it ran
    # the run is a test run with no ticket
    run = next(iter(c.repo.runs.values()))
    assert (run.get("input_refs") or {}).get("source") == {"kind": "test", "node": "try"} and not run.get("instance_id")
    # follow-up in the same session gets the earlier turn
    f = c.post(f"{AGENT}/draft/try/{t['session']}/turns", json={"message": "alpha request again"}, headers=EDITOR).json()["try"]
    assert f["turn"] == 2 and f["output"]["decision"] == "disqualify" and f["session"] == t["session"]
    # save the first turn as a case
    s = c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json=fx("try.save-case.request.json"), headers=EDITOR)
    assert s.status_code == 201, s.text
    assert_shape(fx("try.save-case.response.json"), s.json())
    assert s.json()["case"]["expected"] == {"decision": "approve"} and s.json()["case"]["source"] == "try_it" and s.json()["case"]["important"]
    # without `expected`, the answer's decision is used; the same name twice conflicts
    d = c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "Second", "turn": 2}, headers=EDITOR).json()
    assert d["case"]["expected"] == {"decision": "disqualify"} and d["test_set"]["created"] is False
    assert c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "Second"}, headers=EDITOR).json()["detail"]["error"] == "case_exists"
    assert c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "x", "turn": 9}, headers=EDITOR).status_code == 422
    # end the session
    assert c.delete(f"{AGENT}/draft/try/{t['session']}", headers=EDITOR).json() == {"ended": True}
    gone = c.post(f"{AGENT}/draft/try/{t['session']}/turns", json={"message": "x"}, headers=EDITOR)
    assert gone.status_code == 404 and gone.json()["detail"]["error"] == "session_expired"
    assert_shape(fx("error.session_expired.json"), gone.json()["detail"])


def test_target_published_and_the_refusals(tryc):
    c = tryc()
    pub = c.post(AGENT + "/draft/try", json={"message": "alpha request", "target": "published"}, headers=EDITOR).json()["try"]
    assert pub["ran"]["target"] == "published" and pub["ran"]["version"]["number"] == 1 and "live" in pub["ran"]["label"] and "no ticket" in pub["ran"]["label"]
    assert c.post(AGENT + "/draft/try", json={"target": "live", "message": "x"}, headers=EDITOR).status_code == 422
    assert c.post(AGENT + "/draft/try", json={}, headers=EDITOR).status_code == 422
    assert c.post(AGENT + "/draft/try", json={"message": "x", "junk": 1}, headers=EDITOR).status_code == 422
    # no unpublished changes: the draft cannot be tried, and nothing runs
    del c.repo.versions[c.draft]
    no = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR)
    assert no.status_code == 409 and no.json()["detail"]["error"] == "no_draft"
    assert_shape(fx("error.no_draft.json"), no.json()["detail"])
    # a first version has no published one
    c2 = tryc(first_version=True)
    assert c2.post(AGENT + "/draft/try", json={"message": "x", "target": "published"}, headers=EDITOR).json()["detail"]["error"] == "no_published_version"


def test_failed_run_is_plain_and_sessions_belong_to_their_owner(tryc):
    c = tryc(plans={"alpha": []})
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR)
    # a model failure never leaks a technical message
    body = t.json()
    if t.status_code == 200:
        assert body["try"]["status"] == "failed" and body["try"]["output"] is None and "Traceback" not in str(body)
    c = tryc()
    sid = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]["session"]
    other = {**EDITOR, "X-Actor": "someone.else@example.com"}
    assert c.post(f"{AGENT}/draft/try/{sid}/turns", json={"message": "x"}, headers=other).status_code == 404
    assert c.post(AGENT + "/draft/try", json={"message": "x"}, headers=EDIT_ONLY).status_code == 403  # needs create
    assert c.post(f"{AGENT}/draft/try/{sid}/save-case", json={"name": "n"}, headers={**H, "X-Actor-Role": "tenant_user", "X-Actor-Perms": "view,create"}).status_code == 403


def test_sessions_expire_and_are_bounded():
    now = [0.0]
    s = try_sessions.TrySessions(clock=lambda: now[0])
    a = s.start("t", "u", "agent", "draft", "v")
    assert s.get(a.id, "t", "u", "agent") is a and s.get(a.id, "t", "other", "agent") is None and s.get(a.id, "t", "u", "other-agent") is None
    now[0] += try_sessions.TTL_S - 1
    assert s.get(a.id, "t", "u", "agent") is a  # a turn renews it
    now[0] += try_sessions.TTL_S + 1
    assert s.get(a.id, "t", "u", "agent") is None
    for _ in range(try_sessions.MAX_SESSIONS):
        s.start("t", "u", "agent", "draft", "v")
    assert s.full()


def test_every_try_route_has_a_permission_key():
    from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES

    for route in try_api.router.routes:
        assert ENDPOINT_ROUTES.get(route.name) in DEFAULT_ROUTE_ACTIONS


def _slow(monkeypatch, delay: float):
    real = try_api._run_turn

    async def slow(*args):
        await asyncio.sleep(delay)
        return await real(*args)

    monkeypatch.setattr(try_api, "_run_turn", slow)
    monkeypatch.setattr(try_api, "WAIT_S", 0.02)


def _read_until_done(c, sid):
    for _ in range(200):
        t = c.get(f"{AGENT}/draft/try/{sid}", headers=EDITOR).json()["try"]
        if t["status"] != "running":
            return t
        time.sleep(0.02)
    raise AssertionError("still running")


def test_a_slow_turn_answers_running_and_is_read_until_done(tryc, monkeypatch):
    c = tryc()
    _slow(monkeypatch, 0.3)
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]
    assert t["status"] == "running" and t["output"] is None and t["turn"] == 1 and "admin" not in t
    busy = c.post(f"{AGENT}/draft/try/{t['session']}/turns", json={"message": "x"}, headers=EDITOR)
    assert busy.status_code == 409 and busy.json()["detail"]["error"] == "try_running"
    done = _read_until_done(c, t["session"])
    assert done["status"] == "done" and done["output"]["decision"] == "qualify" and done["turn"] == 1
    assert c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "Slow"}, headers=EDITOR).status_code == 201


def test_a_running_turn_lists_the_steps_done_so_far(tryc, monkeypatch):
    c = tryc()
    _slow(monkeypatch, 30)
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]

    async def so_far(store, session):
        return ["Looked up the request"]

    monkeypatch.setattr(try_api, "_steps_so_far", so_far)
    read = c.get(f"{AGENT}/draft/try/{t['session']}", headers=EDITOR).json()["try"]
    assert read["status"] == "running" and read["steps"] == ["Looked up the request"] and "admin" not in read
    c.delete(f"{AGENT}/draft/try/{t['session']}", headers=EDITOR)


def test_running_turns_are_limited_stoppable_and_time_bounded(tryc, monkeypatch):
    c = tryc()
    _slow(monkeypatch, 30)
    ids = [c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]["session"] for _ in range(try_api.MAX_RUNNING)]
    assert c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).status_code == 429
    assert c.delete(f"{AGENT}/draft/try/{ids[0]}", headers=EDITOR).json() == {"ended": True}
    assert c.get(f"{AGENT}/draft/try/{ids[0]}", headers=EDITOR).status_code == 404
    monkeypatch.setattr(try_api, "MAX_RUN_S", 0.1)
    sid = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]["session"]
    stopped = _read_until_done(c, sid)
    assert stopped["status"] == "failed" and "too long" in stopped["summary"]
    for other in ids[1:]:
        c.delete(f"{AGENT}/draft/try/{other}", headers=EDITOR)


def test_a_saved_answer_of_a_routing_agent_carries_its_decision(tryc):
    c = tryc()
    t = c.post(AGENT + "/draft/try", json={"message": "alpha request"}, headers=EDITOR).json()["try"]
    for version in c.repo.versions.values():  # an agent that answers with `status` and routes on it
        version["definition"]["output"] = {**version["definition"]["output"], "routing": {"field": "status"}}
    saved = c.post(f"{AGENT}/draft/try/{t['session']}/save-case", json={"name": "corrected", "expected": {"status": "partial", "note": "x"}}, headers=EDITOR)
    assert saved.status_code == 201, saved.text
    assert saved.json()["case"]["expected"] == {"status": "partial", "note": "x", "decision": "partial"}
