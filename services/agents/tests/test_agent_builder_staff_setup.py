"""Staff setup of Agent Builder (no database): the gateway key protects the routes, the model assignment works through the seeded
catalog agent (inference point ``agent-builder``), bad input is refused before any database is touched."""
import httpx
import pytest
from fastapi import FastAPI

from app import config
from app.agent_builder import staff_setup
from app.catalog.defaults import BUILTIN_AGENTS, RESERVED_SLUGS
from tests.agent_builder.byo_support import GATEWAY_KEY

T = "11111111-1111-4111-8111-111111111111"
H = {"X-Gateway-Key": GATEWAY_KEY}


@pytest.fixture
async def c(monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(staff_setup.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def test_agent_builder_is_a_seeded_catalog_agent_so_it_is_an_inference_point():
    assert "agent-builder" in {a["slug"] for a in BUILTIN_AGENTS}
    assert "agent-builder" in RESERVED_SLUGS  # nobody can create a custom agent with that slug


async def test_routes_need_the_gateway_key(c):
    for path in (f"/internal/gateway/tenants/{T}/agent-builder/starter-agents/install", f"/internal/gateway/tenants/{T}/agent-builder/ftl-import"):
        assert (await c.post(path)).status_code == 401
        assert (await c.post(path, headers={"X-Gateway-Key": "x" * 32})).status_code == 401


async def test_a_tenant_that_is_not_a_guid_is_refused(c):
    r = await c.post("/internal/gateway/tenants/not-a-guid/agent-builder/starter-agents/install", headers=H)
    assert r.status_code == 404


async def test_import_without_files_is_refused(c):
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", headers=H, data={"embedder": "fake"})
    assert r.status_code == 422


async def test_import_with_an_unknown_embedder_is_refused(c):
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", headers=H, data={"embedder": "evil"}, files={"rulebook": ("a.xlsx", b"x")})
    assert r.status_code == 422
