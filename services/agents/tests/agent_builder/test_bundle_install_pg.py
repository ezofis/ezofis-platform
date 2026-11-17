"""Staff bundle install of the FTL Quote agent on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): the dry run changes
nothing, apply installs and publishes the agent and imports the six resources without embeddings, a second apply changes nothing, and what the
customer changed is kept (a resource of their own, a draft of their own) unless they say to replace it."""
import httpx
import pytest
from fastapi import FastAPI

pytest.importorskip("openpyxl")
pytest.importorskip("cel_expr_python")

from app import config  # noqa: E402
from app.agent_builder import staff_setup  # noqa: E402
from app.agent_builder.resources import IngestOptions, build_embedder, ingest_resource  # noqa: E402
from app.agent_builder.store import AgentBuilderRepository  # noqa: E402
from app.agent_builder.store.resources_repo import ResourcesRepository  # noqa: E402
from app.agent_builder.store.startup import TenantSchemaGate  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402

pytestmark = needs_db
T = "44444444-4444-4444-8444-444444444444"
URL = f"/internal/gateway/tenants/{T}/agent-builder/bundles/ftl-quote/install"


class _Pools:
    def __init__(self, pool):
        self.pool = pool

    async def acquire(self, tenant_id):
        return self.pool


@pytest.fixture
async def c(pool, monkeypatch):
    monkeypatch.setattr(config._base_settings(), "gateway_admin_key", GATEWAY_KEY, raising=False)
    app = FastAPI()
    app.include_router(staff_setup.router)
    app.state.ap_tenant_pools = _Pools(pool)
    app.state.agent_builder_schema_gate = TenantSchemaGate("lazy")
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", headers={"X-Gateway-Key": GATEWAY_KEY}, timeout=120) as client:
        yield client


async def test_unknown_bundle_and_missing_key(c):
    assert (await c.post(URL.replace("ftl-quote", "nope"), json={})).status_code == 404
    assert (await c.post(URL, json={}, headers={"X-Gateway-Key": "wrong"})).status_code in (401, 403)


async def test_dry_run_changes_nothing_and_says_what_it_would_do(c, pool):
    out = (await c.post(URL, json={"apply": False})).json()
    assert out["apply"] is False and out["agent"]["state"] == "missing" and out["agent"]["action"] == "would_create"
    assert {r["name"]: r["action"] for r in out["resources"]} == {n: "would_create" for n in
        ("ftl-overrides", "ftl-rulebook", "ftl-price-book", "ftl-freight", "ftl-recommendations", "ftl-inflow")}
    assert out["number_series"] == [{"name": "EST", "format": "{name}-{n:000000}", "reset": "none"}]
    assert out["summary"]["would_create"] == 7
    assert await AgentBuilderRepository(pool, T).find_agent_by_slug("ftl-quote") is None  # nothing was written


async def test_apply_installs_publishes_and_a_second_apply_changes_nothing(c, pool):
    out = (await c.post(URL, json={"apply": True})).json()
    assert out["issues"] == [], out
    assert out["agent"]["action"] == "published" and out["agent"]["published_version"] == 1
    got = {r["name"]: (r["ok"], r["rows_active"]) for r in out["resources"]}
    assert got["ftl-price-book"] == (True, 104) and got["ftl-rulebook"] == (True, 238) and got["ftl-freight"] == (True, 75)
    assert out["checklist"]["published_version"] == 1 and out["checklist"]["tables"]["ftl-price-book"] == 104
    repo = AgentBuilderRepository(pool, T)
    for r in await repo.list_resources((await repo.find_agent_by_slug("ftl-quote"))["id"]):
        assert r["embedding_model"] is None  # no embeddings anywhere

    again = (await c.post(URL, json={"apply": True})).json()
    assert again["agent"]["state"] == "up_to_date" and again["agent"]["action"] == "none"
    assert {r["action"] for r in again["resources"]} == {"none"} and all(r["state"] == "up_to_date" for r in again["resources"])
    assert again["summary"]["created"] == 0 and again["summary"]["updated"] == 0
    dry = (await c.post(URL, json={"apply": False})).json()
    assert dry["summary"]["would_create"] == 0 and dry["summary"]["would_update"] == 0


async def test_resource_the_customer_uploaded_is_kept_unless_they_say_replace(c, pool):
    await c.post(URL, json={"apply": True})
    repo = AgentBuilderRepository(pool, T)
    agent = await repo.find_agent_by_slug("ftl-quote")
    rrepo = ResourcesRepository(pool, T)
    from app.agent_builder.builtin import ftl_quote_import as Q

    spec = next(s for s in Q.resource_specs() if s.name == "ftl-freight")
    opts = spec.options()
    opts.created_by = "customer@example.com"  # their own upload replaces the active revision
    opts.source_file_ref = "my-freight.xlsx"
    await ingest_resource(rrepo, build_embedder("none"), agent_id=str(agent["id"]), name="ftl-freight", data=spec.data, filename="my-freight.xlsx", options=opts)

    dry = (await c.post(URL, json={"apply": False})).json()
    freight = next(r for r in dry["resources"] if r["name"] == "ftl-freight")
    assert freight["state"] == "tenant_edited" and freight["action"] == "kept"
    assert any("uploaded by the customer" in w for w in dry["warnings"])
    kept = (await c.post(URL, json={"apply": True})).json()
    assert next(r for r in kept["resources"] if r["name"] == "ftl-freight")["action"] == "kept"
    rev = [x for x in await rrepo.list_revisions(str(agent["id"]), "ftl-freight") if x["status"] == "active"][0]
    assert rev["created_by"] == "customer@example.com"  # untouched

    replaced = (await c.post(URL, json={"apply": True, "overwrite_tenant_edits": True})).json()
    assert next(r for r in replaced["resources"] if r["name"] == "ftl-freight")["action"] == "updated"
    rev = [x for x in await rrepo.list_revisions(str(agent["id"]), "ftl-freight") if x["status"] == "active"][0]
    assert rev["created_by"] == "staff-console"


async def test_a_draft_the_customer_saved_is_not_replaced(c, pool):
    repo = AgentBuilderRepository(pool, T)
    from app.agent_builder.builtin import builtin_path

    text = builtin_path("ftl-quote").read_text(encoding="utf-8") if builtin_path("ftl-quote").is_file() else None
    if text is None:
        from app.agent_builder.builtin.ftl_quote_import import _default_definition_text

        text = _default_definition_text()
    mine = await repo.import_definition(text.replace("description:", "description: customer draft -", 1), fmt="yaml", created_by="customer@example.com")
    out = (await c.post(URL, json={"apply": True})).json()
    assert out["agent"]["state"] == "kept_tenant_draft" and out["agent"]["action"] == "kept" and out["agent"]["published_version"] is None
    assert any("draft saved by the customer" in w for w in out["warnings"])
    still = [v for v in await repo.list_versions(mine["agent_id"]) if v["state"] == "draft"]
    assert len(still) == 1 and still[0]["created_by"] == "customer@example.com"
