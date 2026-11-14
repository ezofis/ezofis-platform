"""Staff Agent Builder setup on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL): starter install (idempotent, issues
listed), the FTL import with SYNTHETIC files (all three -> published; one -> imported, not published), size limit, embedder check."""
import httpx
import pytest
from fastapi import FastAPI

pytest.importorskip("openpyxl")
pytest.importorskip("cel_expr_python")

from app import config  # noqa: E402
from app.agent_builder import staff_setup  # noqa: E402
from app.agent_builder.store.startup import TenantSchemaGate  # noqa: E402
from tests.agent_builder.byo_support import GATEWAY_KEY  # noqa: E402
from tests.agent_builder.conftest import needs_db  # noqa: E402
from tests.agent_builder.test_ftl_import_pg import OVERRIDES, PRICES, RULEBOOK  # noqa: E402

pytestmark = needs_db
T = "33333333-3333-4333-8333-333333333333"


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
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test", headers={"X-Gateway-Key": GATEWAY_KEY}) as client:
        yield client


async def test_starter_install_is_idempotent_and_lists_issues(c):
    first = (await c.post(f"/internal/gateway/tenants/{T}/agent-builder/starter-agents/install")).json()
    by = {i["slug"]: i for i in first["installed"]}
    assert by["document-preparation"]["state"] == "published"
    assert by["ftl-qualify"]["state"] == "draft" and by["ftl-qualify"]["issues"]  # rule books are imported separately
    second = (await c.post(f"/internal/gateway/tenants/{T}/agent-builder/starter-agents/install")).json()
    assert {s["slug"] for s in second["skipped"]} == {"document-preparation"}


def files(**only):
    all_ = {"rulebook": ("r.xlsx", RULEBOOK), "overrides": ("o.xlsx", OVERRIDES), "price_book": ("p.xlsx", PRICES)}
    return {k: v for k, v in all_.items() if not only or k in only}


async def test_full_import_publishes_and_reports_each_file(c):
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", data={"embedder": "fake"}, files=files())
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["published"] is True and out["issues"] == []
    assert {k: (v["ok"], v["rows_kept"]) for k, v in out["resources"].items()} == {"ftl-rulebook": (True, 9), "ftl-overrides": (True, 2), "ftl-price-book": (True, 2)}
    assert set(out["resources"]["ftl-price-book"]) <= {"ok", "revision", "rows_kept", "warnings", "error"}  # nothing else leaks


async def test_importing_one_file_does_not_publish(c):
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", data={"embedder": "fake"}, files=files(price_book=1))
    out = r.json()
    assert r.status_code == 200 and out["published"] is False
    assert list(out["resources"]) == ["ftl-price-book"] and out["resources"]["ftl-price-book"]["ok"]
    assert any("upload all three" in i for i in out["issues"])


async def test_a_file_that_is_not_a_workbook_is_reported_not_raised(c):
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", data={"embedder": "fake"}, files={"rulebook": ("r.xlsx", b"not a workbook")})
    out = r.json()
    assert r.status_code == 200 and out["resources"]["ftl-rulebook"]["ok"] is False and out["resources"]["ftl-rulebook"]["error"]


async def test_too_large_upload_is_refused(c, monkeypatch):
    monkeypatch.setattr(staff_setup, "MAX_UPLOAD_BYTES", 10)
    r = await c.post(f"/internal/gateway/tenants/{T}/agent-builder/ftl-import", data={"embedder": "fake"}, files={"rulebook": ("r.xlsx", b"x" * 50)})
    assert r.status_code == 413


async def test_a_changed_shipped_definition_installs_as_a_new_version_and_the_old_one_stays_current_until_then(c, pool, tmp_path, monkeypatch):
    """After a deploy that changes a built-in YAML, 'Install starter agents' must produce a NEW version (not skip as up to date) and the
    previously published version stays the current one until the new one is published."""
    from app.agent_builder import builtin
    from app.agent_builder.store import AgentBuilderRepository

    first = (await c.post(f"/internal/gateway/tenants/{T}/agent-builder/starter-agents/install")).json()
    assert {i["slug"]: i["state"] for i in first["installed"]}["document-preparation"] == "published"
    repo = AgentBuilderRepository(pool, T)
    agent = await repo.find_agent_by_slug("document-preparation")
    v1 = str(agent["current_version_id"])

    real = builtin.builtin_path("document-preparation")
    changed = tmp_path / "document-preparation.yaml"
    changed.write_text(real.read_text(encoding="utf-8").replace("kind: extract", "kind: extract\n", 1).replace("temperature: 0\n", "temperature: 0\n    max_tool_rounds: 7\n", 1).replace("    max_tool_rounds: 8\n", "", 1), encoding="utf-8")
    monkeypatch.setattr(builtin, "builtin_path", lambda slug: changed if slug == "document-preparation" else real)
    second = (await c.post(f"/internal/gateway/tenants/{T}/agent-builder/starter-agents/install")).json()
    by = {i["slug"]: i for i in second["installed"]}
    assert by["document-preparation"]["version"] == 2 and by["document-preparation"]["state"] == "published"
    now = await repo.find_agent_by_slug("document-preparation")
    assert str(now["current_version_id"]) != v1  # the new version was published by the starter install (static check passed)
