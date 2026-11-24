"""Run API (api.py): authorization, sync and async runs, run record and trace, redaction, errors, observability (logs and
metrics), health. In-memory repository, scripted model, real router. No database."""
import json
import logging
import time

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder.runner import tool_turn
from app.agent_builder.store import NotFoundError
from app.agent_builder.store.schema import load_migrations
from app.control import metrics
from tests.agent_builder.byo_support import GATEWAY_KEY
from tests.agent_builder.runner_support import GOOD, MemoryRepo, RuleValidator, definition, err, make_runner, submit

TENANT, OTHER = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
BASE = f"/internal/agent-builder/tenants/{TENANT}"
RUNS = BASE + "/agent-runs"
DOC_TEXT = "CONFIDENTIAL-DOCUMENT-BODY-" + "x" * 400
RUN_SECRET = "SECRET-KEY-123456"  # the api key of the fake resolved model in runner_support.make_runner


def hdr(role="tenant_admin", tenant=TENANT, actor="admin@example.com", key=GATEWAY_KEY):
    h = {"X-Gateway-Key": key, "X-Actor-Role": role, "X-Actor": actor}
    if tenant:
        h["X-Tenant-Id"] = tenant
    return h


class ApiRepo(MemoryRepo):
    """MemoryRepo plus the few repository methods the API adds."""

    async def get_version_by_number(self, agent_id, number):
        for v in self.versions.values():
            if v["agent_id"] == agent_id and v["number"] == number:
                return dict(v)
        raise NotFoundError(number)

    async def create_run(self, version_id, *, workflow_id=None, instance_id=None, activity_id=None, **kw):
        run, created = await super().create_run(version_id, workflow_id=workflow_id, instance_id=instance_id, activity_id=activity_id, **kw)
        self.runs[run["id"]].update(workflow_id=workflow_id, instance_id=instance_id, activity_id=activity_id)  # the real repo stores them
        return {**run, "workflow_id": workflow_id, "instance_id": instance_id, "activity_id": activity_id}, created

    async def list_runs(self, *, limit=50, instance_id=None, activity_id=None, **kw):
        rows = [r for r in self.runs.values()
                if (not instance_id or r.get("instance_id") == instance_id) and (not activity_id or r.get("activity_id") == activity_id)]
        return [{**r, "started_at": None} for r in rows[:limit]]

    async def run_stats(self, **kw):
        return {"by_status": {}, "stale_running": 0}


def make_app(repo, script, *, validator_factory=None, runner_kwargs=None):
    """``script`` is a callable returning a fresh scripted model turn list for each run."""
    app = FastAPI()
    app.include_router(run_api.router)
    app.state.agent_builder_runner_factory = lambda request, r: make_runner(r, script(), validator_factory=validator_factory, **(runner_kwargs or {}))[0]

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    return app


@pytest.fixture(autouse=True)
def gateway(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_max_input_bytes", 20000, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_max_concurrent_runs", 2, raising=False)


def simple_script():
    return [submit(GOOD)]


@pytest.fixture
def repo():
    r = ApiRepo(TENANT)
    r.add_agent_version(definition())
    return r


@pytest.fixture
def client(repo):
    with TestClient(make_app(repo, simple_script)) as c:
        c.repo = repo
        yield c


def run_body(**kw):
    return {"agent": "toy", "inputs": {"documents": {}, "text": "hello"}, **kw}


# ----------------------------------------------------------- authorization
def test_gateway_key_and_actor_are_required(client):
    assert client.post(RUNS, json=run_body(), headers={**hdr(), "X-Gateway-Key": "wrong"}).status_code == 401
    assert client.post(RUNS, json=run_body(), headers={k: v for k, v in hdr().items() if k != "X-Gateway-Key"}).status_code == 401
    assert client.post(RUNS, json=run_body(), headers=hdr(role="viewer")).status_code == 403
    assert client.post(RUNS, json=run_body(), headers=hdr(actor="")).status_code == 403
    assert client.post(RUNS, json=run_body(), headers=hdr(tenant=OTHER)).status_code == 403  # admin of another tenant
    assert client.post(RUNS, json=run_body(), headers=hdr(tenant=None)).status_code == 403
    assert client.get(RUNS, headers=hdr(tenant=OTHER)).status_code == 403
    assert client.get(f"{RUNS}/{'0' * 8}-0000-0000-0000-{'0' * 12}", headers=hdr(tenant=OTHER)).status_code == 403
    assert client.post(RUNS, json=run_body(), headers=hdr(role="staff", tenant=OTHER)).status_code == 200  # staff: tenant from the path
    assert client.repo.runs  # and only the allowed calls reached the repository


def test_no_run_is_created_by_a_refused_call(client):
    client.post(RUNS, json=run_body(), headers=hdr(role="viewer"))
    client.post(RUNS, json=run_body(), headers=hdr(tenant=OTHER))
    assert client.repo.runs == {}


# ---------------------------------------------------------------- sync run
def test_sync_run_returns_the_envelope_and_the_record_shows_the_trace(client):
    r = client.post(RUNS, json=run_body(correlation_id="corr-1"), headers=hdr())
    assert r.status_code == 200
    env = r.json()
    assert env["status"] == "succeeded" and env["outcome"] == "DONE" and env["output"] == GOOD
    assert env["agent"] == "toy" and env["agent_version"] == 1 and env["correlation_id"] == "corr-1"
    assert env["usage"]["tokens_in"] == 100 and env["usage"]["tokens_out"] == 20
    rec = client.get(f"{RUNS}/{env['run_id']}", headers=hdr()).json()
    assert rec["run"]["status"] == "succeeded" and rec["run"]["output"] == GOOD
    assert rec["record"]["model_ref"] == "tenant_default:fake" and rec["record"]["tokens_in"] == 100 and rec["record"]["latency_ms"] is not None
    tr = rec["trace"]
    assert tr["detail"] == "summary"
    assert [s["kind"] for s in tr["steps"]] == ["model_call", "tool_call", "validator"]
    assert tr["tool_calls"][0]["name"] == "submit_output" and tr["tool_calls"][0]["ok"] is True
    assert tr["model_calls"][0]["tool_calls"] == ["submit_output"] and tr["repairs"] == []
    assert [v["accepted"] for v in tr["validator_results"]] == [True]  # no validators configured: the schema check alone, accepted


def test_run_by_version_id_and_by_version_number(client):
    vid = next(iter(client.repo.versions))
    assert client.post(RUNS, json={"version_id": vid, "inputs": {"documents": {}}}, headers=hdr()).json()["status"] == "succeeded"
    assert client.post(RUNS, json={**run_body(), "version": 1}, headers=hdr()).json()["status"] == "succeeded"
    assert client.post(RUNS, json={**run_body(), "version": 7}, headers=hdr()).status_code == 404


def test_idempotency_key_returns_the_stored_run_without_new_work(client):
    a = client.post(RUNS, json=run_body(idempotency_key="wf1:act1:1"), headers=hdr()).json()
    b = client.post(RUNS, json=run_body(idempotency_key="wf1:act1:1"), headers=hdr()).json()
    assert a["run_id"] == b["run_id"] and len(client.repo.runs) == 1


def test_review_and_failed_runs_are_http_200_with_the_status_in_the_body():
    repo = ApiRepo(TENANT)
    repo.add_agent_version(definition(validators=[{"id": "V-1", "expect": "true"}]))
    always_bad = RuleValidator(lambda out, ctx: [err("nope")])
    with TestClient(make_app(repo, lambda: [submit(GOOD)] * 3, validator_factory=lambda d: always_bad)) as c:
        env = c.post(RUNS, json=run_body(), headers=hdr()).json()
        assert env["status"] == "review" and env["output"] is None and env["review"]["errors"]
        rec = c.get(f"{RUNS}/{env['run_id']}", headers=hdr()).json()
        assert len(rec["trace"]["validator_results"]) == 3 and len(rec["trace"]["repairs"]) == 3
        assert rec["trace"]["validator_results"][0]["issues"][0]["id"] == "V-1"
    repo2 = ApiRepo(TENANT)
    repo2.add_agent_version(definition())
    from app.agent_builder.runner.fake import error_turn

    with TestClient(make_app(repo2, lambda: [error_turn("provider exploded")])) as c:
        env = c.post(RUNS, json=run_body(), headers=hdr()).json()
        assert env["status"] == "failed" and env["output"] is None and env["error"].startswith("model_error")


# ---------------------------------------------------------- no secrets / docs
def test_trace_redacts_secrets_and_clips_documents_but_logs_never_carry_them(repo, caplog):
    leaky = [tool_turn(("submit_output", {"output": GOOD, "api_key": "sk-abcdefghijklmnopqrstuvwxyz", "note": "Bearer abcdefghijklmnop1234"}))]
    with TestClient(make_app(repo, lambda: list(leaky))) as c, caplog.at_level(logging.DEBUG):
        r = c.post(RUNS, json={"agent": "toy", "inputs": {"documents": {"d1": {"text": DOC_TEXT}}}}, headers=hdr())
        env = r.json()
        for detail in ("summary", "full"):
            text = c.get(f"{RUNS}/{env['run_id']}?detail={detail}", headers=hdr()).text
            assert "sk-abcdefghijklmnopqrstuvwxyz" not in text and "Bearer abcdefghijklmnop" not in text and RUN_SECRET not in text
    logs = " ".join(f"{rec.getMessage()} {json.dumps(rec.__dict__, default=str)}" for rec in caplog.records)
    assert DOC_TEXT[:40] not in logs and "sk-abcdefghijklmnop" not in logs and RUN_SECRET not in logs
    assert "agent_run_finished" in logs


def test_validation_errors_do_not_echo_the_input(client):
    secret = "TOP-SECRET-INPUT-VALUE"
    r = client.post(RUNS, json={"agent": "toy", "inputs": {"x": secret}, "unexpected": secret}, headers=hdr())
    assert r.status_code == 422 and secret not in r.text
    r = client.post(RUNS, content=b"{not json" + secret.encode(), headers={**hdr(), "Content-Type": "application/json"})
    assert r.status_code == 422 and secret not in r.text


# -------------------------------------------------------------- bad requests
def test_request_errors(client):
    assert client.post(RUNS, json={"inputs": {}}, headers=hdr()).status_code == 422  # neither agent nor version_id
    assert client.post(RUNS, json=run_body(version_id=next(iter(client.repo.versions))), headers=hdr()).status_code == 422  # both
    assert client.post(RUNS, json={"version_id": "not-a-uuid", "inputs": {}}, headers=hdr()).status_code == 422
    assert client.post(RUNS, json={"agent": "nope", "inputs": {}}, headers=hdr()).status_code == 404
    assert client.post(RUNS, json=run_body(mode="later"), headers=hdr()).status_code == 422
    assert client.post(RUNS, json=run_body(idempotency_key="has space"), headers=hdr()).status_code == 422
    assert client.post(RUNS, json=run_body(correlation_id="x" * 200), headers=hdr()).status_code == 422
    assert client.post(RUNS, json=run_body(attempt=0), headers=hdr()).status_code == 422
    big = client.post(RUNS, json={"agent": "toy", "inputs": {"t": "x" * 30000}}, headers=hdr())
    assert big.status_code == 413
    assert client.get(f"{RUNS}/not-a-uuid", headers=hdr()).status_code == 422


def test_a_rejected_id_says_why(client):
    too_long = client.post(RUNS, json=run_body(idempotency_key="a:" * 51), headers=hdr())
    assert too_long.status_code == 422 and "idempotency_key" in too_long.text and "102 characters long" in too_long.text
    odd = client.post(RUNS, json=run_body(idempotency_key="has space"), headers=hdr())
    assert odd.status_code == 422 and "characters outside those" in odd.text and "has space" not in odd.text  # the value is never echoed
    assert client.post(RUNS, json=run_body(idempotency_key="i" * 36 + ":a:" + "b" * 41), headers=hdr()).status_code == 200  # exactly 80 is fine


def test_unknown_run_is_404(repo):
    class Missing(ApiRepo):
        async def get_run(self, run_id):
            raise NotFoundError(run_id)

    with TestClient(make_app(Missing(TENANT), simple_script)) as c:
        assert c.get(f"{RUNS}/{'1' * 8}-1111-1111-1111-{'1' * 12}", headers=hdr()).status_code == 404


def test_agent_without_published_version_and_archived_agent(repo):
    for a in repo.agents.values():
        a["current_version_id"] = None
    with TestClient(make_app(repo, simple_script)) as c:
        assert c.post(RUNS, json=run_body(), headers=hdr()).status_code == 409
        assert c.post(RUNS, json={**run_body(), "version": 1}, headers=hdr()).status_code == 200  # an explicit version can be tested
    for a in repo.agents.values():
        a["status"] = "archived"
    with TestClient(make_app(repo, simple_script)) as c:
        assert c.post(RUNS, json={**run_body(), "version": 1}, headers=hdr()).status_code == 409


# ------------------------------------------------------------------- async
def _wait(c, run_id, want, timeout=5.0):
    end = time.time() + timeout
    while time.time() < end:
        rec = c.get(f"{RUNS}/{run_id}", headers=hdr()).json()
        if rec["record"]["status"] == want:
            return rec
        time.sleep(0.02)
    raise AssertionError(f"run did not reach {want}")


def test_async_run_answers_202_with_the_run_id_and_finishes_in_the_background(repo):
    slow = lambda: [{**submit(GOOD), "delay_s": 0.3}]
    with TestClient(make_app(repo, slow)) as c:
        r = c.post(RUNS, json=run_body(mode="async"), headers=hdr())
        assert r.status_code == 202
        j = r.json()
        assert j["status"] == "running" and j["created"] is True and j["location"].endswith(f"/agent-runs/{j['run_id']}")
        assert c.get(f"{RUNS}/{j['run_id']}", headers=hdr()).json()["record"]["status"] == "running"
        done = _wait(c, j["run_id"], "succeeded")
        assert done["run"]["output"] == GOOD


def test_async_idempotent_repeat_is_200_and_does_not_start_a_second_run(repo):
    slow = lambda: [{**submit(GOOD), "delay_s": 0.2}]
    with TestClient(make_app(repo, slow)) as c:
        a = c.post(RUNS, json=run_body(mode="async", idempotency_key="k1"), headers=hdr())
        b = c.post(RUNS, json=run_body(mode="async", idempotency_key="k1"), headers=hdr())
        assert a.status_code == 202 and b.status_code == 200 and b.json()["created"] is False
        assert a.json()["run_id"] == b.json()["run_id"] and len(repo.runs) == 1
        _wait(c, a.json()["run_id"], "succeeded")


def test_async_admission_limit_answers_429(repo):
    slow = lambda: [{**submit(GOOD), "delay_s": 0.5}]
    with TestClient(make_app(repo, slow)) as c:
        codes = [c.post(RUNS, json=run_body(mode="async"), headers=hdr()).status_code for _ in range(3)]
        assert codes == [202, 202, 429]
        r = c.post(RUNS, json=run_body(mode="async"), headers=hdr())
        assert r.headers.get("retry-after") == "5"
        for run in list(repo.runs):
            _wait(c, run, "succeeded")
        assert c.post(RUNS, json=run_body(mode="async"), headers=hdr()).status_code == 202  # capacity is back


def test_shutdown_records_a_cancelled_run_as_failed_interrupted(repo):
    slow = lambda: [{**submit(GOOD), "delay_s": 5}]
    app = make_app(repo, slow)
    with TestClient(app) as c:
        j = c.post(RUNS, json=run_body(mode="async"), headers=hdr()).json()
        c.portal.call(app.state.agent_builder_async_runs.shutdown)
        rec = c.get(f"{RUNS}/{j['run_id']}", headers=hdr()).json()
        assert rec["record"]["status"] == "failed" and rec["run"]["error"].startswith("interrupted")
        assert app.state.agent_builder_async_runs.in_flight == 0


def test_async_start_failure_is_reported_not_hung(repo):
    class Boom(ApiRepo):
        async def create_run(self, *a, **k):
            raise NotFoundError("gone")

    repo2 = Boom(TENANT)
    repo2.add_agent_version(definition())
    with TestClient(make_app(repo2, simple_script)) as c:
        assert c.post(RUNS, json=run_body(mode="async"), headers=hdr()).status_code == 404


# ---------------------------------------------------------------- list
def test_list_runs_filters_validate_and_page(client):
    for _ in range(3):
        client.post(RUNS, json=run_body(), headers=hdr())
    assert client.get(RUNS, headers=hdr()).status_code == 200
    assert client.get(RUNS + "?status=weird", headers=hdr()).status_code == 422
    assert client.get(RUNS + "?limit=0", headers=hdr()).status_code == 422
    assert client.get(RUNS + "?limit=500", headers=hdr()).status_code == 422
    assert client.get(RUNS + "?cursor=%25%25", headers=hdr()).status_code == 422
    assert client.get(RUNS + "?agent=unknown", headers=hdr()).json() == {"runs": [], "next_cursor": None}


def test_list_runs_of_one_ticket_node(client):
    mine = dict(workflow_id="wf-1", instance_id="inst-1", activity_id="agb-qualify")
    client.post(RUNS, json=run_body(**mine), headers=hdr())
    client.post(RUNS, json=run_body(workflow_id="wf-1", instance_id="inst-2", activity_id="agb-qualify"), headers=hdr())
    client.post(RUNS, json=run_body(workflow_id="wf-1", instance_id="inst-1", activity_id="agb-other"), headers=hdr())
    rows = client.get(RUNS + "?instance_id=inst-1&activity_id=agb-qualify", headers=hdr()).json()["runs"]
    assert [(r["instance_id"], r["activity_id"]) for r in rows] == [("inst-1", "agb-qualify")]
    assert len(client.get(RUNS + "?instance_id=inst-1", headers=hdr()).json()["runs"]) == 2
    # ids are validated like the ones a run is created with
    assert client.get(RUNS + "?instance_id=a%20b", headers=hdr()).status_code == 422
    assert client.get(RUNS + "?activity_id=" + "x" * 81, headers=hdr()).status_code == 422


# ---------------------------------------------------------- observability
def test_logs_are_correlated_and_metrics_use_fixed_labels(repo, caplog):
    before = _sample("agent_builder_runs_total", outcome="succeeded")
    tokens_before = _sample("agent_builder_tokens_total", kind="in")
    with TestClient(make_app(repo, simple_script)) as c, caplog.at_level(logging.INFO, logger="orchestrator.agent_builder"):
        env = c.post(RUNS, json=run_body(correlation_id="corr-xyz"), headers=hdr()).json()
    started = [r for r in caplog.records if r.getMessage() == "agent_run_started"][0]
    finished = [r for r in caplog.records if r.getMessage() == "agent_run_finished"][0]
    for rec in (started, finished):
        assert rec.run_id == env["run_id"] and rec.tenant_id == TENANT and rec.agent == "toy" and rec.agent_version == 1 and rec.correlation_id == "corr-xyz"
    assert finished.status == "succeeded" and finished.tokens_in == 100 and finished.tokens_out == 20 and finished.model_calls == 1
    assert _sample("agent_builder_runs_total", outcome="succeeded") == before + 1
    assert _sample("agent_builder_tokens_total", kind="in") == tokens_before + 100
    text = metrics.render_latest().decode()
    assert TENANT not in text and env["run_id"] not in text and "corr-xyz" not in text


def test_validator_and_repair_metrics_and_failure_kind():
    repo = ApiRepo(TENANT)
    repo.add_agent_version(definition(validators=[{"id": "V-1", "expect": "true"}]))
    bad = RuleValidator(lambda out, ctx: [err("nope")])
    v0, r0 = _sample("agent_builder_validator_failures_total", kind="error"), _sample("agent_builder_repairs_total")
    s0 = _sample("agent_builder_runs_total", outcome="review")
    with TestClient(make_app(repo, lambda: [submit(GOOD)] * 3, validator_factory=lambda d: bad)) as c:
        c.post(RUNS, json=run_body(), headers=hdr())
    assert _sample("agent_builder_validator_failures_total", kind="error") == v0 + 3
    assert _sample("agent_builder_repairs_total") == r0 + 3
    assert _sample("agent_builder_runs_total", outcome="review") == s0 + 1

    from app.agent_builder import observability

    assert observability.failure_kind("model_timeout: slow") == "model_timeout"
    assert observability.failure_kind("some random text: with colon") == "other" and observability.failure_kind(None) == "other"


def _sample(name, **labels):
    return metrics.registry.get_sample_value(name, labels) or 0.0


def test_metrics_endpoint_exposes_the_agent_builder_series():
    text = metrics.render_latest().decode()
    for name in ("agent_builder_runs_total", "agent_builder_run_latency_seconds", "agent_builder_tokens_total",
                 "agent_builder_validator_failures_total", "agent_builder_repairs_total", "agent_builder_schema_ensure_total",
                 "agent_builder_async_runs_in_flight"):
        assert name in text


def test_redact_value_and_clip():
    from app.agent_builder.observability import clip, redact_value

    out = redact_value({"api_key": "abc", "Authorization": "x", "nested": [{"password": "p", "ok": "fine"}], "s": "postgresql://u:pw@h/db", "long": "y" * 50}, limit=10)
    assert out["api_key"] == "***" and out["Authorization"] == "***" and out["nested"][0] == {"password": "***", "ok": "fine"}
    assert "pw@" not in out["s"] and out["long"].startswith("y" * 10) and "40 more" in out["long"]
    assert clip("a\nb" * 100, 10).endswith("…") and len(clip("abc", 10)) == 3


# ------------------------------------------------------------------ health
def test_subsystem_and_tenant_health(client):
    h = client.get("/internal/agent-builder/health", headers={"X-Gateway-Key": GATEWAY_KEY})
    assert h.status_code == 200
    j = h.json()
    assert j["validator_engine"] is True and j["schema"]["mode"] == "lazy" and j["schema"]["latest_migration"] == load_migrations()[-1].version
    assert "tenant_databases_unavailable" in j["problems"] and j["status"] == "degraded"  # the test app has no tenant pools
    assert j["async_runs"]["limit"] == 2
    assert client.get("/internal/agent-builder/health", headers={"X-Gateway-Key": "bad"}).status_code == 401
    t = client.get(BASE + "/health", headers=hdr()).json()
    assert t["status"] == "ok" and t["schema_version"] == load_migrations()[-1].version and t["stale_running"] == 0
    assert client.get(BASE + "/health", headers=hdr(tenant=OTHER)).status_code == 403
    assert "appuser" not in h.text and GATEWAY_KEY not in h.text


# ------------------------------------------------- review fixes
def test_non_uuid_tenant_ids_are_rejected_before_any_database_access(client):
    for t in ("foo", "tenant-a", "../x", "11111111-1111"):
        for role in ("staff", "tenant_admin"):
            r = client.get(f"/internal/agent-builder/tenants/{t}/agent-runs", headers=hdr(role=role, tenant=t))
            assert r.status_code == 404, (t, role)
    assert client.repo.runs == {}


def test_redaction_masks_secret_keys_but_not_token_counts():
    from app.agent_builder.observability import redact_value

    out = redact_value({"reasoning_tokens": 12, "token_count": 3, "authorization_status": "ok", "access_token": "a", "client_secret": "b",
                        "token": "c", "apiKey": "d", "api_key": "e", "tokens_in": 5})
    assert out["reasoning_tokens"] == 12 and out["token_count"] == 3 and out["authorization_status"] == "ok" and out["tokens_in"] == 5
    assert all(out[k] == "***" for k in ("access_token", "client_secret", "token", "api_key"))


def test_body_limit_is_enforced_while_streaming(client):
    big = b'{"agent":"toy","inputs":{"t":"' + b"x" * 30000 + b'"}}'
    r = client.post(RUNS, content=big, headers={**hdr(), "Content-Type": "application/json"})
    assert r.status_code == 413


def test_sdk_clients_never_follow_redirects():
    from app.agent_builder.runner.model import ModelConfig
    from app.agent_builder.runner.openai_client import default_sdk_factory

    for cfg in (ModelConfig(model="azure/x", api_base="https://a.openai.azure.com", api_key="k" * 12),
                ModelConfig(model="openai/x", api_base="https://example.com/v1", api_key="k" * 12)):
        assert default_sdk_factory(cfg, 5.0)._client.follow_redirects is False
