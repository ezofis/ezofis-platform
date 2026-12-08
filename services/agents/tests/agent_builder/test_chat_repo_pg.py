"""The conversation store of chat forms on a real PostgreSQL (skips without AGENT_BUILDER_TEST_DATABASE_URL)."""
from tests.agent_builder.conftest import needs_db

pytestmark = needs_db

FORM = [{"id": "summary", "label": "Summary", "type": "text", "required": True}]


async def test_a_conversation_is_claimed_once_keeps_its_turns_and_belongs_to_its_starter(pool, repo):
    from app.agent_builder.store.chat_repo import ChatRepository

    agent = await repo.create_agent(name="Buyer", slug="buyer", description="", kind="chat", owner="a", created_by="a")
    chats = ChatRepository(pool, repo.tenant_id)
    row = await chats.create(workflow_id="wf-1", actor="u1", agent_id=agent["id"], version_id=agent["id"], form=FORM)
    assert row["form"] == FORM and row["turns"] == [] and await chats.count_today("u1") == 1

    assert await chats.claim(row["id"], 300) is True
    assert await chats.claim(row["id"], 300) is False
    await chats.finish(row["id"], {"inputs": {"message": "hi"}, "output": None, "status": "done"}, {"status": "done"})
    got = await chats.get(row["id"], "u1")
    assert [t["status"] for t in got["turns"]] == ["done"] and got["answer"] == {"status": "done"} and got["running_since"] is None

    assert await chats.claim(row["id"], 300) is True
    await chats.release(row["id"])
    assert await chats.claim(row["id"], 300) is True

    assert await chats.get(row["id"], "u2") is None
    assert await ChatRepository(pool, "tenant-b").get(row["id"], "u1") is None
    assert await chats.get("not-an-id", "u1") is None
