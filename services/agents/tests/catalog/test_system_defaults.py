"""System defaults: used only when neither the agent row nor the tenant default exists; validated before saving."""
import asyncio
import uuid

import pytest

from app.catalog.store import CatalogStore

A, B, C = (str(uuid.uuid4()) for _ in range(3))


class Db:
    """Just enough of the database for set_system_default: known agents and models, and a record of writes."""

    def __init__(self, models=(A, B, C)):
        self.models = set(models)
        self.writes = []

    async def fetchrow(self, query, *args):
        if "FROM catalog_agents" in query:
            return {"id": uuid.uuid4(), "slug": args[0]}
        if "FROM catalog_models" in query:
            return {"id": args[0]} if str(args[0]) in self.models else None
        return None

    async def execute(self, query, *args):
        self.writes.append((query.split()[0], args))

    async def fetch(self, query, *args):
        return []


def run(coro):
    return asyncio.run(coro)


def store(monkeypatch=None, db=None):
    s = CatalogStore(db or Db())

    async def agent(slug):
        return {"slug": slug}

    s.get_agent_by_slug = agent  # type: ignore[method-assign]
    return s


def test_saves_a_model_with_two_fallbacks():
    db = Db()
    run(store(db=db).set_system_default("chat", A, B, C))
    assert db.writes[0][0] == "INSERT"
    assert [str(x) for x in db.writes[0][1][1:]] == [A, B, C]


def test_no_model_removes_the_default():
    db = Db()
    run(store(db=db).set_system_default("chat", None))
    assert db.writes[0][0] == "DELETE"


def test_refuses_the_same_model_twice():
    with pytest.raises(ValueError):
        run(store().set_system_default("chat", A, A, None))


def test_refuses_an_unknown_model():
    with pytest.raises(ValueError):
        run(store().set_system_default("chat", str(uuid.uuid4())))


def test_system_default_is_the_last_resort_in_resolution():
    s = store()
    calls = {"system": 0}

    async def none(*_):
        return None

    async def system(_):
        calls["system"] += 1
        return {"model_slug": "gpt-a", "fallback_slug": "gpt-b", "fallback2_slug": None}

    s.get_tenant_models = none  # type: ignore[method-assign]
    s.get_tenant_agent_model = none  # type: ignore[method-assign]
    s.get_system_default = system  # type: ignore[method-assign]
    assert run(s.resolve_tenant_agent_llm_slugs("t1", "chat")) == {"default_slug": "gpt-a", "fallback_slug": "gpt-b", "fallback2_slug": None}

    async def tenant(_):
        return {"default_slug": "own", "fallback_slug": None, "fallback2_slug": None}

    s.get_tenant_models = tenant  # type: ignore[method-assign]
    assert run(s.resolve_tenant_agent_llm_slugs("t1", "chat"))["default_slug"] == "own"
    assert calls["system"] == 1  # a customer's own default means the system one is never read
