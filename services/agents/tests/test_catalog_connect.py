"""Startup connection to the catalog DB: retried before falling back, and the state shown on /health."""
import asyncio

from app.catalog.connect import CONNECTED, FALLBACK, NOT_CONFIGURED, catalog_state, connect_catalog_pool


class _Pool:
    pass


def _run(coro):
    return asyncio.run(coro)


def _connector(failures: int):
    calls = {"n": 0}

    async def create_pool():
        calls["n"] += 1
        if calls["n"] <= failures:
            raise OSError("too many clients")
        return _Pool()

    return create_pool, calls


def _sleeper():
    waits: list[float] = []

    async def sleep(s: float):
        waits.append(s)

    return sleep, waits


def test_connects_first_time_without_waiting():
    create, calls = _connector(0)
    sleep, waits = _sleeper()
    pool = _run(connect_catalog_pool(create, attempts=5, retry_s=3, sleep=sleep))
    assert isinstance(pool, _Pool) and calls["n"] == 1 and waits == []


def test_a_brief_hiccup_is_retried():
    create, calls = _connector(2)
    sleep, waits = _sleeper()
    pool = _run(connect_catalog_pool(create, attempts=5, retry_s=3, sleep=sleep))
    assert isinstance(pool, _Pool)
    assert calls["n"] == 3
    assert waits == [3.0, 6.0]  # retry_s * n after failure n


def test_gives_up_after_the_attempts_without_a_last_wait():
    create, calls = _connector(99)
    sleep, waits = _sleeper()
    assert _run(connect_catalog_pool(create, attempts=3, retry_s=1, sleep=sleep)) is None
    assert calls["n"] == 3
    assert waits == [1.0, 2.0]


def test_zero_attempts_still_tries_once():
    create, calls = _connector(0)
    sleep, _ = _sleeper()
    assert isinstance(_run(connect_catalog_pool(create, attempts=0, retry_s=1, sleep=sleep)), _Pool)
    assert calls["n"] == 1


def test_catalog_state():
    assert catalog_state(False, None) == NOT_CONFIGURED
    assert catalog_state(True, _Pool()) == CONNECTED
    assert catalog_state(True, None) == FALLBACK


def test_health_is_degraded_when_running_without_the_catalog(client):
    app = client.app
    old = getattr(app.state, "catalog_state", None)
    try:
        app.state.catalog_state = FALLBACK
        body = client.get("/health").json()
        assert body["status"] == "degraded" and body["catalog"] == FALLBACK
        app.state.catalog_state = CONNECTED
        body = client.get("/health").json()
        assert body["status"] == "ok" and body["catalog"] == CONNECTED
    finally:
        app.state.catalog_state = old
