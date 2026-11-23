"""P4-10 run panel, offline: saving a run as a test case into a test set (in-memory repository) and the run-history columns."""
import itertools

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import config
from app.agent_builder import api as run_api
from app.agent_builder import run_panel_api
from tests.agent_builder.byo_support import GATEWAY_KEY

TENANT = "11111111-1111-1111-1111-111111111111"
BASE = f"/internal/agent-builder/tenants/{TENANT}/agents/toy"
H = {"X-Gateway-Key": GATEWAY_KEY, "X-Actor-Role": "tenant_admin", "X-Actor": "admin@example.com", "X-Tenant-Id": TENANT}


class SetsRepo:
    """Only what the run panel routes use."""

    def __init__(self):
        self.sets: list[dict] = []
        self.cases: list[dict] = []
        self._n = itertools.count(1)

    async def find_agent_by_slug(self, slug):
        return {"id": "a-1", "slug": "toy"} if slug == "toy" else None

    async def list_test_sets(self, agent_id):
        return [{**s, "case_count": 0} for s in self.sets if s["agent_id"] == agent_id]

    async def find_test_set(self, agent_id, name):
        return next((s for s in self.sets if s["agent_id"] == agent_id and s["name"] == name), None)

    async def create_test_set(self, agent_id, *, name, description="", created_by=None):
        s = {"id": f"s-{next(self._n)}", "agent_id": agent_id, "name": name, "description": description, "created_by": created_by}
        self.sets.append(s)
        return s

    async def list_test_cases(self, test_set_id, *, split=None):
        return [c for c in self.cases if c["test_set_id"] == test_set_id]

    async def add_test_case(self, test_set_id, *, name, inputs=None, expected_accepted=None, expected_raw=None, tags=None, split="dev", source=None, notes=None):
        c = {"id": f"c-{next(self._n)}", "test_set_id": test_set_id, "name": name, "inputs": inputs, "expected_accepted": expected_accepted,
             "tags": tags or [], "source": source, "notes": notes, "created_at": None}
        self.cases.append(c)
        return c


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    repo = SetsRepo()
    app = FastAPI()
    app.include_router(run_panel_api.router)

    async def get_repo(tenant_id: str, actor=run_api.Depends(run_api.get_actor)):
        return repo

    app.dependency_overrides[run_api.get_repo] = get_repo
    with TestClient(app) as c:
        c.repo = repo
        yield c


def test_save_case_creates_the_set_then_lists_it(api):
    body = {"name": "Small order", "inputs": {"message": "Order of 3 widgets", "files": [{"name": "po.pdf", "blob_path": "agent-test/2026/11/22/x_po.pdf"}]},
            "expected": {"decision": "approve"}, "tags": ["smoke"]}
    r = api.post(BASE + "/test-cases", json=body, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["test_set"] == {"id": "s-1", "name": run_panel_api.DEFAULT_SET, "created": True}
    saved = api.repo.cases[0]
    assert saved["source"] == "run_panel" and saved["expected_accepted"] == {"decision": "approve"} and saved["inputs"]["message"] == "Order of 3 widgets"
    # a second case goes into the same set; the same name twice is a clear conflict
    assert api.post(BASE + "/test-cases", json={**body, "name": "Big order"}, headers=H).json()["test_set"]["created"] is False
    dup = api.post(BASE + "/test-cases", json=body, headers=H)
    assert dup.status_code == 409 and dup.json()["detail"]["error"] == "case_exists"
    listing = api.get(BASE + "/test-sets", headers=H).json()
    assert listing["test_sets"][0]["name"] == run_panel_api.DEFAULT_SET
    assert [c["name"] for c in listing["test_sets"][0]["cases"]] == ["Small order", "Big order"]
    assert "inputs" not in listing["test_sets"][0]["cases"][0]  # the listing never carries the inputs


def test_save_case_refuses_bad_shapes(api):
    def post(**over):
        return api.post(BASE + "/test-cases", json={"name": "c", "inputs": {"message": "hi"}, **over}, headers=H)

    assert post(inputs={}).status_code == 422
    assert post(inputs={"documents": {"a": 1}}).status_code == 422  # only message / files / ticket / fields
    assert post(inputs={"ticket": {"workflow_id": "w"}}).status_code == 422
    assert post(name="  ").status_code == 422
    assert post(test_set="bad\nname").status_code == 422
    assert post(expected={"x": "y" * 500_000}).status_code == 413
    assert api.repo.cases == []
    ok = post(inputs={"ticket": {"workflow_id": "w", "instance_id": "i", "activity_id": "n"}})
    assert ok.status_code == 200 and api.repo.cases[0]["inputs"] == {"ticket": {"workflow_id": "w", "instance_id": "i", "activity_id": "n"}}


def test_unknown_agent_and_permissions(api):
    assert api.post(f"/internal/agent-builder/tenants/{TENANT}/agents/nope/test-cases", json={"name": "c", "inputs": {"message": "x"}}, headers=H).status_code == 404
    viewer = {**H, "X-Actor-Role": "viewer"}
    assert api.get(BASE + "/test-sets", headers=viewer).status_code == 403
    assert api.post(BASE + "/test-cases", json={"name": "c", "inputs": {"message": "x"}}, headers=viewer).status_code == 403
    assert api.get(BASE + "/test-sets", headers={k: v for k, v in H.items() if k != "X-Gateway-Key"}).status_code == 401
