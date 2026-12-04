"""Agent releases (releases.py) without a database: the states a client tenant's agent can be in, what a dry run says and what apply writes.

The repository is a small in-memory stand-in for ``AgentBuilderRepository`` (the methods the release uses); the release marker is kept in a dict.
The same flows against PostgreSQL, the staff routes and the client lock: ``test_releases_pg.py``."""
import itertools
from typing import Any

import pytest

from app.agent_builder import releases
from app.agent_builder.definition import load_definition
from app.agent_builder.store import NotFoundError
from tests.agent_builder.runner_support import definition

SOURCE, CLIENT = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
_ids = itertools.count(1)


class FakeRepo:
    def __init__(self, tenant_id: str):
        self.tenant_id = tenant_id
        self.agents: dict[str, dict[str, Any]] = {}
        self.versions: dict[str, dict[str, Any]] = {}
        self.settings: dict[str, Any] = {}

    async def find_agent_by_slug(self, slug):
        return next((a for a in self.agents.values() if a["slug"] == slug), None)

    async def list_agents(self):
        return list(self.agents.values())

    async def get_agent(self, agent_id):
        if agent_id not in self.agents:
            raise NotFoundError(agent_id)
        return self.agents[agent_id]

    async def create_agent(self, *, name, slug=None, description="", kind="extract", owner=None, created_by=None):
        aid = f"a{next(_ids)}"
        self.agents[aid] = {"id": aid, "name": name, "slug": slug, "kind": kind, "owner": owner, "created_by": created_by,
                            "current_version_id": None, "status": "draft"}
        return self.agents[aid]

    async def update_agent(self, agent_id, *, updated_by=None, **fields):
        self.agents[agent_id].update(fields)
        return self.agents[agent_id]

    async def list_versions(self, agent_id):
        return sorted((v for v in self.versions.values() if v["agent_id"] == agent_id), key=lambda v: -v["number"])

    async def get_version(self, version_id):
        if version_id not in self.versions:
            raise NotFoundError(version_id)
        return self.versions[version_id]

    async def get_version_by_number(self, agent_id, number):
        v = next((v for v in self.versions.values() if v["agent_id"] == agent_id and v["number"] == number), None)
        if v is None:
            raise NotFoundError(f"{agent_id} v{number}")
        return v

    async def save_draft(self, agent_id, d, *, created_by=None, note=None):
        d = d if hasattr(d, "content_hash") else load_definition(d)
        draft = next((v for v in self.versions.values() if v["agent_id"] == agent_id and v["state"] == "draft"), None)
        number = draft["number"] if draft else 1 + max([v["number"] for v in self.versions.values() if v["agent_id"] == agent_id] or [0])
        vid = draft["id"] if draft else f"v{next(_ids)}"
        self.versions[vid] = {"id": vid, "agent_id": agent_id, "number": number, "state": "draft", "definition": {**d.to_dict(), "version": number},
                              "content_hash": d.content_hash(), "created_by": created_by, "note": note, "meta": {}}
        return self.versions[vid]

    async def publish_version(self, version_id, *, check=None, meta=None, expected_hash=None):
        v = self.versions[version_id]
        for other in self.versions.values():
            if other["agent_id"] == v["agent_id"] and other["state"] == "published":
                other["state"] = "retired"
        v.update(state="published", meta={**v["meta"], **(meta or {})})
        self.agents[v["agent_id"]].update(current_version_id=version_id, status="active")
        return v

    # test helpers
    async def make_live(self, d: dict, created_by="builder@example.com") -> dict:
        agent = await self.find_agent_by_slug(d["agent"]) or await self.create_agent(name=d.get("name") or d["agent"], slug=d["agent"], created_by=created_by)
        v = await self.save_draft(agent["id"], d, created_by=created_by)
        return await self.publish_version(v["id"])


@pytest.fixture(autouse=True)
def memory_markers(monkeypatch):
    """The marker lives in agents.tenant_setting; here a dict per fake repository."""

    async def marker(repo, agent):
        return repo.settings.get(releases.SETTING_PREFIX + str(agent["id"]))

    async def mark(repo, agent, release, released_by):
        repo.settings[releases.SETTING_PREFIX + str(agent["id"])] = {**release, "released_by": released_by, "released_at": "now"}

    monkeypatch.setattr(releases, "release_marker", marker)
    monkeypatch.setattr(releases, "_mark", mark)


def ap(instructions="Read the invoice.", **over) -> dict:
    d = definition(instructions=instructions)
    d.update(agent="ap-invoice-2", name="AP Invoice (generic)", **over)
    return d


async def release(src, dst, *, apply=True, **kw):
    return await releases.install_release(src, dst, source_slug="ap-invoice-2", target_slug="ap-invoice", name="AP Invoice", apply=apply, **kw)


async def test_dry_run_writes_nothing_and_apply_publishes_under_the_fixed_slug_and_name():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    dry = await release(src, dst, apply=False)
    assert dry["state"] == "missing" and dry["action"] == "would_create" and dst.agents == {}
    done = await release(src, dst)
    assert done["action"] == "created" and done["state"] == "up_to_date" and done["published_version"] == 1
    agent = await dst.find_agent_by_slug("ap-invoice")
    assert agent["name"] == "AP Invoice" and agent["owner"] == "ezofis" and agent["created_by"] == releases.RELEASE_AUTHOR
    live = await dst.get_version(agent["current_version_id"])
    assert live["definition"]["agent"] == "ap-invoice" and live["definition"]["instructions"] == "Read the invoice."
    assert live["meta"]["release"] == {"source_tenant": SOURCE, "source_slug": "ap-invoice-2", "source_version": 1, "content_hash": done["release"]["content_hash"]}
    assert dst.settings[releases.SETTING_PREFIX + agent["id"]]["source_version"] == 1


async def test_same_release_again_is_up_to_date_and_a_new_source_version_updates_the_client():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    await release(src, dst)
    again = await release(src, dst)
    assert again["state"] == "up_to_date" and again["action"] == "none"
    await src.make_live(ap("Read the invoice and every line."))  # v2 in the source tenant
    dry = await release(src, dst, apply=False)
    assert dry["state"] == "update_available" and dry["action"] == "would_update" and dry["released_version"] == 1
    done = await release(src, dst)
    assert done["action"] == "updated" and done["published_version"] == 2 and done["released_version"] == 2
    live = await dst.get_version((await dst.find_agent_by_slug("ap-invoice"))["current_version_id"])
    assert live["definition"]["instructions"] == "Read the invoice and every line."


async def test_a_roll_back_releases_an_earlier_source_version_as_the_clients_next_version():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    await src.make_live(ap("Version two."))
    await release(src, dst)
    back = await release(src, dst, version=1)
    assert back["action"] == "updated" and back["published_version"] == 2 and back["released_version"] == 1
    live = await dst.get_version((await dst.find_agent_by_slug("ap-invoice"))["current_version_id"])
    assert live["definition"]["instructions"] == "Read the invoice."


async def test_the_clients_own_agent_with_that_slug_is_never_taken_over():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    own = ap("The client's own AP agent.")
    own["agent"] = "ap-invoice"
    await dst.make_live(own, created_by="client@example.com")
    out = await release(src, dst)
    assert out["state"] == "slug_taken" and out["action"] == "kept" and out["warnings"]
    live = await dst.get_version((await dst.find_agent_by_slug("ap-invoice"))["current_version_id"])
    assert live["definition"]["instructions"] == "The client's own AP agent."


async def test_a_published_change_after_the_release_is_kept_and_the_release_waits_as_a_draft():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    await release(src, dst)
    changed = ap("Changed by staff for this client.")
    changed["agent"] = "ap-invoice"
    await dst.make_live(changed, created_by="staff@example.com")
    await src.make_live(ap("Version two."))
    out = await release(src, dst)
    assert out["state"] == "tenant_edited" and out["action"] == "draft_saved" and out["warnings"]
    agent = await dst.find_agent_by_slug("ap-invoice")
    assert (await dst.get_version(agent["current_version_id"]))["definition"]["instructions"] == "Changed by staff for this client."
    draft = next(v for v in await dst.list_versions(agent["id"]) if v["state"] == "draft")
    assert draft["definition"]["instructions"] == "Version two." and draft["created_by"] == releases.RELEASE_AUTHOR
    forced = await release(src, dst, overwrite_tenant_edits=True)
    assert forced["action"] == "updated"
    assert (await dst.get_version(agent["current_version_id"]))["definition"]["instructions"] == "Version two."


async def test_someone_elses_draft_is_kept():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    await release(src, dst)
    agent = await dst.find_agent_by_slug("ap-invoice")
    mine = ap("A staff draft.")
    mine["agent"] = "ap-invoice"
    await dst.save_draft(agent["id"], mine, created_by="staff@example.com")
    await src.make_live(ap("Version two."))
    out = await release(src, dst)
    assert out["state"] == "kept_tenant_draft" and out["action"] == "kept"


@pytest.mark.parametrize("setup, code", [
    (lambda src: None, "source_agent_not_found"),
    (lambda src: src.agents.update({"x": {"id": "x", "slug": "ap-invoice-2", "name": "AP", "current_version_id": None}}), "source_not_published"),
])
async def test_the_source_must_have_a_published_version(setup, code):
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    setup(src)
    with pytest.raises(releases.ReleaseError) as e:
        await release(src, dst)
    assert e.value.code == code


async def test_a_draft_version_or_an_agent_with_data_or_the_same_tenant_is_refused():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    agent = await src.find_agent_by_slug("ap-invoice-2")
    await src.save_draft(agent["id"], ap("Unfinished."))
    with pytest.raises(releases.ReleaseError) as e:
        await release(src, dst, version=2)
    assert e.value.code == "source_not_published"
    with pytest.raises(releases.ReleaseError) as e:
        await release(src, FakeRepo(SOURCE))
    assert e.value.code == "same_tenant"
    data = FakeRepo(SOURCE)
    await data.make_live(ap(resources=[{"name": "price-book", "kind": "table"}]))
    with pytest.raises(releases.ReleaseError) as e:
        await release(data, dst)
    assert e.value.code == "release_has_data"


async def test_released_list_says_which_release_each_agent_runs():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap())
    await release(src, dst)
    await dst.make_live({**ap("Own."), "agent": "own-agent"}, created_by="client@example.com")
    got = await releases.list_released(dst)
    assert [(a["slug"], a["published_version"], a["matches_release"], a["release"]["source_version"]) for a in got] == [("ap-invoice", 1, True, 1)]


def test_released_definition_keeps_the_content_and_changes_only_slug_and_name():
    d = {**ap(), "version": 7}
    out = releases.released_definition(d, target_slug="ap-invoice", name="AP Invoice")
    assert out["agent"] == "ap-invoice" and out["name"] == "AP Invoice" and "version" not in out
    assert {k: v for k, v in out.items() if k not in ("agent", "name")} == {k: v for k, v in d.items() if k not in ("agent", "name", "version")}
    assert d["agent"] == "ap-invoice-2"  # the source is not changed
    assert releases.released_definition(d, target_slug="ap-invoice", name=None)["name"] == "AP Invoice (generic)"



class _FakeDrafts:
    def __init__(self, repo):
        self.repo = repo

    async def get_setting(self, key):
        return self.repo.settings.get(key)

    async def set_setting(self, agent_id, key, value, *, actor, actor_role):
        self.repo.settings[key] = value


async def test_the_current_release_records_the_version_number_and_replaces_the_same_client_slug(monkeypatch):
    from app.agent_builder.store import draft_repo

    monkeypatch.setattr(draft_repo, "DraftRepository", _FakeDrafts)
    src = FakeRepo(SOURCE)
    await src.make_live(ap())
    assert await releases.current_releases(src) == []
    first = await releases.set_current_release(src, source_slug="ap-invoice-2", target_slug="ap-invoice", name="AP Invoice", version=None,
                                               released_by="staff@example.com")
    assert (first["version"], first["name"], first["released_by"]) == (1, "AP Invoice", "staff@example.com")
    await src.make_live(ap("Version two."))
    await releases.set_current_release(src, source_slug="ap-invoice-2", target_slug="ap-invoice", name=None, version=None, released_by="s")
    back = await releases.set_current_release(src, source_slug="ap-invoice-2", target_slug="ap-invoice", name=None, version=1, released_by="s")
    got = await releases.current_releases(src)
    assert len(got) == 1 and got[0]["version"] == 1 and back["name"] == "AP Invoice (generic)"
    with pytest.raises(releases.ReleaseError) as e:
        await releases.set_current_release(src, source_slug="nope", target_slug="x", name=None, version=None, released_by="s")
    assert e.value.code == "source_agent_not_found"


async def test_the_description_clients_read_replaces_the_source_notes_and_updates_existing_clients():
    src, dst = FakeRepo(SOURCE), FakeRepo(CLIENT)
    await src.make_live(ap(description="Installed for Invoice Process: Matched at 90."))
    first = await release(src, dst)
    agent = await dst.find_agent_by_slug("ap-invoice")
    assert agent["description"] == "Installed for Invoice Process: Matched at 90."  # no description given: the source's own
    clean = "Reads supplier invoices and matches them to the PO."
    dry = await release(src, dst, apply=False, description=clean)
    assert dry["state"] == "update_available"  # a new description is a new release for clients that have it
    done = await release(src, dst, description=clean)
    assert done["action"] == "updated" and done["published_version"] == first["published_version"] + 1
    agent = await dst.find_agent_by_slug("ap-invoice")
    assert agent["description"] == clean and agent["name"] == "AP Invoice"
    assert (await dst.get_version(agent["current_version_id"]))["definition"]["description"] == clean
    source = await src.get_version((await src.find_agent_by_slug("ap-invoice-2"))["current_version_id"])
    assert source["definition"]["description"] == "Installed for Invoice Process: Matched at 90."  # the source is not changed


async def test_the_current_release_keeps_the_description_for_signups(monkeypatch):
    from app.agent_builder.store import draft_repo

    monkeypatch.setattr(draft_repo, "DraftRepository", _FakeDrafts)
    src = FakeRepo(SOURCE)
    await src.make_live(ap())
    entry = await releases.set_current_release(src, source_slug="ap-invoice-2", target_slug="ap-invoice", name="AP Invoice", version=None,
                                               released_by="s", description="Reads supplier invoices.")
    assert entry["description"] == "Reads supplier invoices."
    plain = await releases.set_current_release(src, source_slug="ap-invoice-2", target_slug="ap-invoice", name=None, version=None, released_by="s")
    assert "description" not in plain
