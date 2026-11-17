"""Phase 2 (P2-A) authorization: every route x every role. No database (repository calls are answered by a stub that fails fast with
404/422 before anything real would run, so 'allowed' = any status except 403 and 'denied' = exactly 403)."""
import json

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import api_common, catalog_api, draft_api
from app.agent_builder.store import NotFoundError
from tests.agent_builder.byo_support import GATEWAY_KEY

T, OTHER = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
VID = "00000000-0000-4000-8000-0000000000a1"
RID = "00000000-0000-4000-8000-000000000201"
BASE = f"/internal/agent-builder/tenants/{T}"

ALL = frozenset(api_common.ACTIONS)
# (name, method, path, required actions | "any" | "staff", reachable by workflow_engine), written independently of DEFAULT_ROUTE_ACTIONS
ROUTES = [
    ("agents_list", "GET", "/agents", {"view"}, False),
    ("agent_get", "GET", "/agents/ftl-qualify", {"view"}, False),
    ("agent_versions", "GET", "/agents/ftl-qualify/versions", {"view"}, False),
    ("version_summary", "GET", f"/agent-versions/{VID}/summary", {"view"}, False),
    ("agent_import", "POST", "/agents/import", {"edit"}, False),
    ("starter_install", "POST", "/starter-agents/install", "staff", False),
    ("run_create", "POST", "/agent-runs", {"create"}, True),
    ("run_list", "GET", "/agent-runs", {"view"}, True),
    ("run_get", "GET", f"/agent-runs/{RID}", {"view"}, True),
    ("run_get_full", "GET", f"/agent-runs/{RID}?detail=full", {"view", "manage"}, False),
    ("publish", "POST", f"/agent-versions/{VID}/publish", "any", False),
    ("rollback", "POST", "/agents/ftl-qualify/rollback", "any", False),
    ("policy_read", "GET", "/agents/ftl-qualify/publish-policy", {"manage"}, False),
    ("policy_write", "PUT", "/agents/ftl-qualify/publish-policy", {"manage"}, False),
    ("tenant_health", "GET", "/health", {"view"}, False),
    ("draft_get", "GET", "/agents/ftl-qualify/draft", {"edit"}, False),
    ("draft_section_get", "GET", "/agents/ftl-qualify/draft/sections/skills", {"edit"}, False),
    ("draft_section_put", "PUT", "/agents/ftl-qualify/draft/sections/skills", {"edit"}, False),
    ("draft_history", "GET", "/agents/ftl-qualify/draft/history", {"edit"}, False),
    ("draft_diff", "GET", "/agents/ftl-qualify/draft/diff", {"edit"}, False),
    ("draft_audit", "GET", "/agents/ftl-qualify/draft/audit", {"edit"}, False),
    ("draft_rollback", "POST", "/agents/ftl-qualify/draft/rollback", {"edit"}, False),
    ("draft_settings_get", "GET", "/agents/ftl-qualify/draft/settings", {"edit"}, False),
    ("draft_settings_put", "PUT", "/agents/ftl-qualify/draft/settings", {"manage"}, False),
]


class StubRepo:
    tenant_id = T

    async def list_agents(self, **kw):
        return []

    async def find_agent_by_slug(self, slug):
        return None

    async def get_version(self, vid):
        raise NotFoundError(vid)

    async def get_run(self, rid):
        raise NotFoundError(rid)

    async def list_runs(self, **kw):
        return []

    async def run_stats(self, **kw):
        return {"by_status": {}, "stale_running": 0}


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", "", raising=False)

    async def fake_install(repo, actor, slugs=catalog_api.STARTER_SLUGS):
        return {"installed": [], "skipped": []}

    monkeypatch.setattr(catalog_api, "install_starters", fake_install)
    app = FastAPI()
    app.include_router(run_api.router)
    app.include_router(catalog_api.router)
    app.include_router(draft_api.router)

    async def get_repo(tenant_id: str, actor=Depends(run_api.get_actor)):
        return StubRepo()

    app.dependency_overrides[run_api.get_repo] = get_repo
    return TestClient(app, raise_server_exceptions=False)


def headers(role, perms=None, tenant=T, actor="someone@example.com"):
    h = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": role, "X-Actor": actor}
    if tenant:
        h["X-Tenant-Id"] = tenant
    if perms is not None:
        h["X-Actor-Perms"] = perms
    return h


def call(client, method, path, h):
    body = {"POST": b"{}", "PUT": b"{}"}.get(method)
    return client.request(method, BASE + path, headers={**h, "content-type": "application/json"}, content=body)


def expected_allowed(role, perms, req, engine_ok):
    if role == "staff":
        return True
    if role == "tenant_admin":
        return req != "staff"
    if role == "workflow_engine":
        return engine_ok
    if role == "tenant_user":
        if req == "staff" or not perms or not perms <= ALL:
            return False
        return True if req == "any" else req <= perms
    return False


PERM_SETS = [frozenset(), frozenset({"view"}), frozenset({"create"}), frozenset({"edit"}), frozenset({"manage"}), frozenset({"approve"}),
             frozenset({"view", "manage"}), ALL]
CASES = [("staff", None), ("tenant_admin", None), ("workflow_engine", None)] + [("tenant_user", p) for p in PERM_SETS]


def case_id(v):
    if isinstance(v, str):
        return v
    return ",".join(sorted(v)) or "none"


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r[0])
@pytest.mark.parametrize("role,perms", CASES, ids=lambda v: "-" if v is None else case_id(v))
def test_permission_matrix(client, route, role, perms):
    name, method, path, req, engine_ok = route
    h = headers(role, ",".join(sorted(perms)) if perms is not None else None)
    status = call(client, method, path, h).status_code
    if expected_allowed(role, perms, req, engine_ok):
        assert status != 403, f"{role} {sorted(perms or [])} should reach {name}, got {status}"
    else:
        assert status == 403, f"{role} {sorted(perms or [])} must be denied on {name}, got {status}"


@pytest.mark.parametrize("route", ROUTES, ids=lambda r: r[0])
@pytest.mark.parametrize("role,perms", [("tenant_admin", None), ("workflow_engine", None), ("tenant_user", "view,create,edit,delete,approve,export,manage")])
def test_tenant_isolation_every_route(client, route, role, perms):
    """A non-staff caller bound to tenant OTHER can never act on tenant T, and a missing X-Tenant-Id is the same refusal."""
    name, method, path, req, engine_ok = route
    assert call(client, method, path, headers(role, perms, tenant=OTHER)).status_code == 403
    assert call(client, method, path, headers(role, perms, tenant=None)).status_code == 403


def test_tenant_header_spelling_does_not_matter(client):
    assert client.get(BASE + "/agents", headers=headers("tenant_admin", tenant=T.replace("-", "").upper())).status_code == 200


def test_staff_may_act_on_any_tenant_in_the_path(client):
    assert client.get(f"/internal/agent-builder/tenants/{OTHER}/agents", headers=headers("staff", tenant=None)).status_code == 200


@pytest.mark.parametrize("role", ["", "admin", "owner", "TENANT-ADMIN", "service"])
def test_unknown_roles_are_refused(client, role):
    assert client.get(BASE + "/agents", headers=headers(role)).status_code == 403


def test_missing_actor_and_gateway_key(client):
    h = headers("staff")
    h.pop("X-Actor")
    assert client.get(BASE + "/agents", headers=h).status_code == 403
    assert client.get(BASE + "/agents", headers={**headers("staff"), "X-Gateway-Key": "wrong"}).status_code == 401
    assert client.get(BASE + "/agents", headers={k: v for k, v in headers("staff").items() if k != "X-Gateway-Key"}).status_code == 401


@pytest.mark.parametrize("perms", ["", "  ", "everything", "view,root", "VIEWX"])
def test_tenant_user_needs_known_permissions(client, perms):
    assert client.get(BASE + "/agents", headers=headers("tenant_user", perms)).status_code == 403


def test_tenant_user_without_the_header_is_refused(client):
    assert client.get(BASE + "/agents", headers=headers("tenant_user")).status_code == 403


def test_permissions_header_is_ignored_for_other_roles(client):
    """X-Actor-Perms can neither widen nor narrow staff / tenant_admin / workflow_engine."""
    assert client.get(BASE + "/agents", headers=headers("tenant_admin", "approve")).status_code == 200
    assert call(client, "GET", "/agents", headers("workflow_engine", "view,create,edit,delete,approve,export,manage")).status_code == 403
    assert call(client, "POST", "/agent-runs", headers("workflow_engine", "")).status_code != 403


def test_workflow_engine_cannot_publish_or_do_anything_but_runs(client):
    for name, method, path, req, engine_ok in ROUTES:
        status = call(client, method, path, headers("workflow_engine")).status_code
        assert (status != 403) == engine_ok, name


def test_publish_and_rollback_need_only_access_not_approve(client):
    for perms in ("view", "approve", "export"):
        assert call(client, "POST", f"/agent-versions/{VID}/publish", headers("tenant_user", perms)).status_code == 404  # reaches the lookup
        assert call(client, "POST", "/agents/ftl-qualify/rollback", headers("tenant_user", perms)).status_code != 403


def test_full_trace_needs_view_and_manage(client):
    path = f"/agent-runs/{RID}?detail=full"
    assert call(client, "GET", path, headers("tenant_user", "view")).status_code == 403
    assert call(client, "GET", path, headers("tenant_user", "manage")).status_code == 403
    assert call(client, "GET", path, headers("tenant_user", "view,manage")).status_code == 404
    assert call(client, "GET", f"/agent-runs/{RID}", headers("tenant_user", "view")).status_code == 404  # summary detail: view is enough


def test_route_table_is_configuration(client, monkeypatch):
    """Tightening later is a settings change: agent_import now needs manage, the read routes need export as well."""
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions",
                        json.dumps({"agent_import": ["manage"], "agent_read": ["view", "export"]}), raising=False)
    assert call(client, "POST", "/agents/import", headers("tenant_user", "edit")).status_code == 403
    assert call(client, "POST", "/agents/import", headers("tenant_user", "manage")).status_code != 403
    assert call(client, "GET", "/agents", headers("tenant_user", "view")).status_code == 403
    assert call(client, "GET", "/agents", headers("tenant_user", "view,export")).status_code == 200
    assert call(client, "GET", "/agents", headers("tenant_admin")).status_code == 200


def test_bad_route_table_entries_cannot_open_a_route(monkeypatch):
    for raw in ("not json", "[]", json.dumps({"agent_import": []}), json.dumps({"agent_import": ["root"]}), json.dumps({"nope": ["view"]}),
                json.dumps({"agent_import": [1]})):
        monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", raw, raising=False)
        assert api_common.route_actions()["agent_import"] == ["edit"], raw
    assert "nope" not in api_common.route_actions()


def test_engine_routes_cannot_be_widened_by_configuration(client, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "agent_builder_route_actions", json.dumps({"publish": ["any"], "agent_import": ["any"]}), raising=False)
    assert call(client, "POST", f"/agent-versions/{VID}/publish", headers("workflow_engine")).status_code == 403
    assert call(client, "POST", "/agents/import", headers("workflow_engine")).status_code == 403


def test_every_registered_route_has_a_route_key():
    """A new endpoint without an entry in ENDPOINT_ROUTES answers 403 (fail closed); this keeps the table complete."""
    names = {r.name for router in (run_api.router, catalog_api.router, draft_api.router) for r in router.routes if "/tenants/{tenant_id}/" in r.path or r.path.endswith("/health")}
    names.discard("subsystem_health")
    assert names <= set(api_common.ENDPOINT_ROUTES), names - set(api_common.ENDPOINT_ROUTES)
    assert set(api_common.ENDPOINT_ROUTES.values()) <= set(api_common.DEFAULT_ROUTE_ACTIONS)
