"""Console additions for Agent Builder setup (no database): the same Basic login protects them, the model assignment works through the
seeded catalog agent, bad input is refused before any database is touched."""
from app.catalog.defaults import BUILTIN_AGENTS, RESERVED_SLUGS
from tests.conftest import CONSOLE_TEST_PASSWORD, CONSOLE_TEST_USER

T = "11111111-1111-4111-8111-111111111111"


def test_agent_builder_is_a_seeded_catalog_agent_so_the_tenant_model_grid_accepts_it():
    assert "agent-builder" in {a["slug"] for a in BUILTIN_AGENTS}
    assert "agent-builder" in RESERVED_SLUGS  # nobody can create a custom agent with that slug


def test_console_agent_builder_routes_need_the_console_login(client):
    client.auth = None
    assert client.post(f"/console/agent-builder/tenants/{T}/starter-agents/install").status_code == 401
    assert client.post(f"/console/agent-builder/tenants/{T}/ftl-import").status_code == 401
    client.auth = (CONSOLE_TEST_USER, "wrong-password-123")
    assert client.post(f"/console/agent-builder/tenants/{T}/starter-agents/install").status_code == 401


def test_a_tenant_that_is_not_a_guid_is_refused(client):
    client.auth = (CONSOLE_TEST_USER, CONSOLE_TEST_PASSWORD)
    assert client.post("/console/agent-builder/tenants/not-a-guid/starter-agents/install").status_code == 404


def test_import_without_files_is_refused(client):
    client.auth = (CONSOLE_TEST_USER, CONSOLE_TEST_PASSWORD)
    r = client.post(f"/console/agent-builder/tenants/{T}/ftl-import", data={"embedder": "fake"})
    assert r.status_code == 422


def test_import_with_an_unknown_embedder_is_refused(client):
    client.auth = (CONSOLE_TEST_USER, CONSOLE_TEST_PASSWORD)
    r = client.post(f"/console/agent-builder/tenants/{T}/ftl-import", data={"embedder": "evil"}, files={"rulebook": ("a.xlsx", b"x")})
    assert r.status_code == 422
