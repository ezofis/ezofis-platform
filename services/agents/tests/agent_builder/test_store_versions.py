"""Publish retires the previous version; rollback creates a new published version."""
import asyncpg
import pytest

from app.agent_builder.definition import load_example
from app.agent_builder.store import ImmutableVersionError, NotFoundError


def _toy(s=""):
    d = load_example("toy-summarizer")
    return d.model_copy(update={"instructions": d.instructions + s})


async def _states(repo, agent_id):
    return {v["number"]: v["state"] for v in await repo.list_versions(agent_id)}


async def _publish_n(repo, agent_id, n):
    ids = []
    for i in range(1, n + 1):
        v = await repo.save_draft(agent_id, _toy(f" v{i}"))
        await repo.publish_version(v["id"])
        ids.append(v["id"])
    return ids


async def test_publish_retires_previous_and_keeps_it(repo):
    a = await repo.create_agent(name="A")
    ids = await _publish_n(repo, a["id"], 3)
    assert await _states(repo, a["id"]) == {1: "retired", 2: "retired", 3: "published"}
    assert (await repo.get_agent(a["id"]))["current_version_id"] == ids[2]
    old = await repo.get_version(ids[0])
    assert old["retired_at"] is not None and "v1" in old["definition"]["instructions"]


async def test_exactly_one_published_per_agent_db_enforced(pool, repo):
    a = await repo.create_agent(name="A")
    ids = await _publish_n(repo, a["id"], 2)
    v3 = await repo.save_draft(a["id"], _toy(" v3"))
    # raw publish without retiring the live one must violate the unique index
    with pytest.raises(asyncpg.UniqueViolationError):
        await pool.execute(
            "UPDATE agents.agent_version SET state='published', published_at=now() WHERE id=$1::uuid", v3["id"]
        )
    assert sum(1 for s in (await _states(repo, a["id"])).values() if s == "published") == 1


async def test_other_agents_unaffected_by_publish(repo):
    a = await repo.create_agent(name="A")
    b = await repo.create_agent(name="B")
    await _publish_n(repo, a["id"], 1)
    await _publish_n(repo, b["id"], 2)
    assert await _states(repo, a["id"]) == {1: "published"}


async def test_rollback_creates_new_published_version(repo):
    a = await repo.create_agent(name="A")
    ids = await _publish_n(repo, a["id"], 3)
    v1_before = await repo.get_version(ids[0])
    new = await repo.rollback_to_version(a["id"], 1, created_by="u")
    assert new["number"] == 4 and new["state"] == "published"
    assert new["meta"] == {"rolled_back_from": 1}
    assert new["definition"]["version"] == 4
    assert {k: v for k, v in new["definition"].items() if k != "version"} == {
        k: v for k, v in v1_before["definition"].items() if k != "version"
    }
    assert new["content_hash"] == v1_before["content_hash"]
    assert await _states(repo, a["id"]) == {1: "retired", 2: "retired", 3: "retired", 4: "published"}
    assert (await repo.get_agent(a["id"]))["current_version_id"] == new["id"]
    # the source version is untouched (still frozen, same row)
    assert await repo.get_version(ids[0]) == v1_before


async def test_rollback_validations(repo):
    a = await repo.create_agent(name="A")
    await _publish_n(repo, a["id"], 2)
    draft = await repo.save_draft(a["id"], _toy(" d"))
    with pytest.raises(ValueError):
        await repo.rollback_to_version(a["id"], 2)  # already published
    with pytest.raises(ValueError):
        await repo.rollback_to_version(a["id"], draft["number"])  # draft
    with pytest.raises(NotFoundError):
        await repo.rollback_to_version(a["id"], 99)


async def test_rollback_moves_open_draft_above_new_version(repo):
    a = await repo.create_agent(name="A")
    await _publish_n(repo, a["id"], 2)
    draft = await repo.save_draft(a["id"], _toy(" draft"))
    assert draft["number"] == 3
    new = await repo.rollback_to_version(a["id"], 1)
    assert new["number"] == 4
    states = await _states(repo, a["id"])
    assert states[5] == "draft" and states[4] == "published"
    d = await repo.get_version_by_number(a["id"], 5)
    assert d["definition"]["version"] == 5
    pub = await repo.publish_version(d["id"])  # history stays linear
    assert pub["number"] == 5 and (await _states(repo, a["id"]))[4] == "retired"


async def test_rollback_chain_and_retired_stay_frozen(pool, repo):
    a = await repo.create_agent(name="A")
    ids = await _publish_n(repo, a["id"], 2)
    r1 = await repo.rollback_to_version(a["id"], 1)       # v3 = copy of v1
    r2 = await repo.rollback_to_version(a["id"], 2)       # v4 = copy of v2
    assert (r1["number"], r2["number"]) == (3, 4)
    assert r2["meta"] == {"rolled_back_from": 2}
    assert [s for s in (await _states(repo, a["id"])).values()].count("published") == 1
    for vid in (ids[0], r1["id"]):
        with pytest.raises(asyncpg.RestrictViolationError):
            await pool.execute("UPDATE agents.agent_version SET state='published' WHERE id=$1::uuid", vid)
        with pytest.raises(ImmutableVersionError):
            await repo.publish_version(vid)


async def test_rollback_tenant_scoped(repo, other_repo):
    a = await repo.create_agent(name="A")
    await _publish_n(repo, a["id"], 2)
    with pytest.raises(NotFoundError):
        await other_repo.rollback_to_version(a["id"], 1)
