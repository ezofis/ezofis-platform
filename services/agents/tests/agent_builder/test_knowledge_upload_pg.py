"""Upload -> read -> in use -> searchable, on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL)."""
import json

from app.agent_builder import knowledge_upload as ku
from app.agent_builder.runner import tool_turn
from app.agent_builder.files import BlobProblem
from app.agent_builder.store import AgentBuilderRepository
from tests.agent_builder.conftest import needs_db
from tests.agent_builder.test_p4_data_pg import A, B, SLUG, agent_def, base, c  # noqa: F401 - c is the client fixture
from tests.agent_builder.test_p4_draft_pg import hdr, make_live
from tests.agent_builder.test_resources_e2e_pg import make_runner

pytestmark = needs_db

TEXT = b"Maintenance\n\nThe brake gap of the machine must be set to 0.3 millimetres."


def blob(n: str, file_name: str) -> str:
    return f"agent-knowledge/2026/12/11/{n * 32}_{file_name}"


def store(client, files):
    def read(tenant, path, max_bytes):
        if path not in files:
            raise BlobProblem("file_not_found")
        return files[path]

    app = client._transport.app  # noqa: SLF001
    app.state.agent_builder_blob_reader = read
    return app


async def upload(client, file_name="Manual.txt", data=TEXT, n="a", **kw):
    app = store(client, {blob(n, file_name): data})
    r = await client.post(base() + "/documents", json={"blob_path": blob(n, file_name), "file_name": file_name}, headers=hdr(**kw))
    await ku.ingests(app.state).drain()
    return r


async def doc(client, name="Manual.txt"):
    docs = (await client.get(base() + "/overview", headers=hdr())).json()["documents"]
    return next((d for d in docs if d["name"] == name), None)


async def draft_of(client):
    return (await client.get(f"/internal/agent-builder/tenants/{A}/agents/{SLUG}/draft", headers=hdr())).json()


async def search(pool, words):
    repo = AgentBuilderRepository(pool, A)
    aid = str((await repo.find_agent_by_slug(SLUG))["id"])
    return await repo.search_chunks(aid, words, resource_names=["Manual.txt"])


async def test_an_upload_is_in_use_searchable_and_gives_the_agent_the_tool(c, pool):
    await make_live(pool, definition_dict=agent_def())
    r = await upload(c)
    assert r.status_code == 202 and r.json() == {"name": "Manual.txt", "revision": 1, "state": "processing"}, r.text
    d = await doc(c)
    assert d["newest"]["state"] == "live" and d["declared"] is True and d["live_revision"] == 1 and d["newest"]["chunks"] >= 1
    view = await draft_of(c)
    assert "search_memory" in view["sections"]["tools"]["enabled"]
    assert [x["name"] for x in view["sections"]["knowledge"]["documents"]] == ["Manual.txt"]
    assert "0.3 millimetres" in (await search(pool, "brake gap"))[0]["text"]
    # the same file name again is the next revision
    assert (await upload(c, data=b"The brake gap is now 0.5 millimetres.", n="b")).json()["revision"] == 2
    assert "0.5" in (await search(pool, "brake gap"))[0]["text"]


async def test_a_run_of_the_draft_finds_and_can_quote_the_upload(c, pool):
    """What "Try it" does after an upload: the run offers search_memory and the tool answers with the document's words."""
    await make_live(pool, definition_dict=agent_def())
    await upload(c)
    repo = AgentBuilderRepository(pool, A)
    versions = await repo.list_versions(str((await repo.find_agent_by_slug(SLUG))["id"]))
    runner, fake = make_runner(repo, [tool_turn(("search_memory", {"query": "brake gap"})),
                                      tool_turn(("submit_output", {"output": {"summary": "0.3 millimetres", "decision": "ok"}}))])
    env = await runner.run_version(str(versions[0]["id"]), {"text": "What is the brake gap?"})
    assert env["status"] == "succeeded", env
    assert "search_memory" in [t["function"]["name"] if "function" in t else t["name"] for t in fake.requests[0].tools]
    found = json.loads(next(m for m in fake.requests[1].messages if m["role"] == "tool")["content"])
    assert "0.3 millimetres" in found["results"][0]["text"] and found["results"][0]["source"] == "Manual.txt"


async def test_a_file_that_cannot_be_read_is_failed_and_not_added(c, pool):
    await make_live(pool, definition_dict=agent_def())
    assert (await upload(c, file_name="Broken.pdf", data=b"not a pdf")).status_code == 202
    d = await doc(c, "Broken.pdf")
    assert d["newest"]["state"] == "failed" and "PDF" in d["newest"]["error"] and d["declared"] is False
    assert "search_memory" not in (await draft_of(c))["sections"]["tools"]["enabled"]
    r = await c.delete(base() + "/documents/Broken.pdf", headers=hdr())
    assert r.status_code == 200 and r.json()["kept_revisions"] == 0 and await doc(c, "Broken.pdf") is None


async def test_remove_takes_the_document_and_the_tool_off_and_keeps_the_revision(c, pool):
    await make_live(pool, definition_dict=agent_def())
    await upload(c)
    r = await c.delete(base() + "/documents/Manual.txt", headers=hdr())
    assert r.status_code == 200 and r.json()["kept_revisions"] == 1, r.text
    assert (await doc(c))["declared"] is False
    view = await draft_of(c)
    assert "search_memory" not in view["sections"]["tools"]["enabled"] and view["sections"]["knowledge"]["documents"] == []


async def test_with_the_evaluation_gate_the_upload_is_a_draft_until_published(c, pool, monkeypatch):
    from app import config

    await make_live(pool, definition_dict=agent_def())
    monkeypatch.setattr(config._base_settings(), "agent_builder_save_requires_evaluation", True, raising=False)
    await upload(c)
    d = await doc(c)
    assert d["newest"]["state"] == "draft" and d["live_revision"] is None and d["declared"] is False
    assert await search(pool, "brake gap") == []
    r = await c.post(base() + "/documents/Manual.txt/publish", json={"revision": 1}, headers=hdr())
    assert r.status_code == 200, r.text
    assert r.json()["agent"]["live"] is False  # the definition change waits in the agent's draft
    d = await doc(c)
    assert d["newest"]["state"] == "live" and d["declared"] is True and await search(pool, "brake gap")


async def test_refusals_and_tenant_isolation(c, pool):
    await make_live(pool, definition_dict=agent_def())
    r = await c.post(base() + "/documents", json={"blob_path": "agent-test/2026/12/11/" + "a" * 32 + "_x.pdf", "file_name": "x.pdf"}, headers=hdr())
    assert r.status_code == 422
    assert (await upload(c, file_name="x.exe")).status_code == 422
    r = await c.post(base(B) + "/documents", json={"blob_path": blob("a", "x.pdf"), "file_name": "x.pdf"}, headers=hdr(tenant=A))
    assert r.status_code in (403, 404)
