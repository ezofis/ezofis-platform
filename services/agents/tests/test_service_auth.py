"""Service-token auth: the agents ask the API for a token with a per-environment key, no user login."""
from __future__ import annotations

import base64
import json
import time

import httpx
import pytest

from app.config import Settings
from app.integrations import service_auth
from app.integrations.ezofis_client import EzofisClient
from app.integrations.service_auth import ServiceToken, is_fresh, jwt_expiry, request_service_token
from app.tools import file_fetcher
from app.tools.progress_reporter import InstanceProgress

TENANT = "27c3bd05-d668-47f9-926e-5223aeef28f3"
OTHER_TENANT = "5ad5e2e6-0000-4000-8000-000000000002"
KEY = "unit-test-service-key-not-a-real-secret"


def _settings(**overrides) -> Settings:
    base = dict(ezofis_api_base="http://api:5000/api", ezofis_service_key=KEY, ezofis_env="live")
    base.update(overrides)
    return Settings(**base)


def _jwt(exp: float) -> str:
    def b64(obj) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()
    return f"{b64({'alg': 'HS256'})}.{b64({'exp': exp})}.sig"


class _Resp:
    def __init__(self, status_code=200, payload=None):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}
        self.content = b"{}" if payload is not None else b""
        self.text = json.dumps(self._payload)

    def json(self):
        return self._payload


class _FakeApi:
    """Stands in for the API: records every request and issues numbered tokens."""

    def __init__(self, expires_in=3600, status=200):
        self.calls: list[tuple[str, str, dict, dict]] = []
        self.expires_in = expires_in
        self.status = status

    async def post(self, url, headers=None, json=None, **kw):
        self.calls.append(("POST", url, headers or {}, json or {}))
        if self.status != 200:
            return _Resp(self.status, {"error": "no"})
        n = len([c for c in self.calls if c[1].endswith("/internal/service-token")])
        return _Resp(200, {"accessToken": f"svc-token-{n}", "tokenType": "Bearer", "expiresInSeconds": self.expires_in})

    @property
    def logins(self):
        return [c for c in self.calls if "/auth/ezofis/login" in c[1]]

    @property
    def exchanges(self):
        return [c for c in self.calls if c[1].endswith("/internal/service-token")]


def _patch_async_client(monkeypatch, api: _FakeApi):
    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return api

        async def __aexit__(self, *a):
            return False

    monkeypatch.setattr(httpx, "AsyncClient", _Client)


# ---------------------------------------------------------------- the exchange itself

async def test_request_service_token_sends_key_header_and_tenant():
    api = _FakeApi()
    issued = await request_service_token(_settings(), TENANT, client=api)

    assert issued.token == "svc-token-1" and issued.token_type == "Bearer"
    method, url, headers, body = api.calls[0]
    assert url == "http://api:5000/api/internal/service-token"
    assert headers["X-Service-Key"] == KEY
    assert body == {"tenantId": TENANT}
    assert issued.expires_at == pytest.approx(time.time() + 3600, abs=5)


@pytest.mark.parametrize("status", [401, 404, 503])
async def test_request_service_token_failure_never_leaks_the_key(status):
    with pytest.raises(RuntimeError) as err:
        await request_service_token(_settings(), TENANT, client=_FakeApi(status=status))
    assert str(status) in str(err.value)
    assert KEY not in str(err.value)


async def test_request_service_token_requires_key_and_tenant():
    with pytest.raises(RuntimeError):
        await request_service_token(_settings(ezofis_service_key=""), TENANT, client=_FakeApi())
    with pytest.raises(RuntimeError):
        await request_service_token(_settings(), "  ", client=_FakeApi())


def test_jwt_expiry_and_freshness():
    exp = time.time() + 600
    assert jwt_expiry(_jwt(exp)) == pytest.approx(exp)
    assert jwt_expiry("not-a-jwt") is None
    assert is_fresh(None)                                   # unknown expiry never lapses
    assert is_fresh(time.time() + 3600)
    assert not is_fresh(time.time() + 60)                   # inside the 2-minute skew
    assert not is_fresh(time.time() - 1)


# --------------------------------------------------------------- EzofisClient

async def test_client_authenticates_with_a_service_token_and_never_logs_in(monkeypatch):
    api = _FakeApi()
    _patch_async_client(monkeypatch, api)
    client = EzofisClient(settings=_settings())

    assert client._live_enabled()                           # live with only the key, no login configured
    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == "Bearer svc-token-1"
    assert len(api.exchanges) == 1 and api.logins == []


async def test_client_reuses_a_fresh_token_per_tenant_and_keeps_tenants_apart(monkeypatch):
    api = _FakeApi()
    _patch_async_client(monkeypatch, api)
    client = EzofisClient(settings=_settings())

    first = await client._auth_headers(TENANT)
    again = await client._auth_headers(TENANT)
    other = await client._auth_headers(OTHER_TENANT)

    assert first["Authorization"] == again["Authorization"]
    assert other["Authorization"] != first["Authorization"]
    assert len(api.exchanges) == 2


async def test_client_refreshes_a_token_close_to_expiry(monkeypatch):
    api = _FakeApi(expires_in=60)                           # lands inside the refresh skew every time
    _patch_async_client(monkeypatch, api)
    client = EzofisClient(settings=_settings())

    a = await client._auth_headers(TENANT)
    b = await client._auth_headers(TENANT)

    assert a["Authorization"] != b["Authorization"]
    assert len(api.exchanges) == 2


async def test_client_refreshes_a_handed_token_once_it_expires(monkeypatch):
    api = _FakeApi()
    _patch_async_client(monkeypatch, api)
    client = EzofisClient(settings=_settings())
    client.use_access_token(_jwt(time.time() - 10), tenant_id=TENANT)   # already expired

    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == "Bearer svc-token-1"


async def test_client_uses_a_fresh_handed_token_without_calling_the_api(monkeypatch):
    api = _FakeApi()
    _patch_async_client(monkeypatch, api)
    client = EzofisClient(settings=_settings())
    handed = _jwt(time.time() + 3000)
    client.use_access_token(handed, tenant_id=TENANT)

    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == f"Bearer {handed}"
    assert api.calls == []


async def test_client_without_key_or_login_is_not_live():
    assert not EzofisClient(settings=_settings(ezofis_service_key=None))._live_enabled()


# ----------------------------------------------------------------- file fetcher

async def test_file_fetcher_login_uses_service_token_and_caches_it():
    file_fetcher._service_tokens.clear()
    api = _FakeApi()
    settings = _settings()

    one = await file_fetcher._login(api, "http://api:5000/api", TENANT, settings)
    two = await file_fetcher._login(api, "http://api:5000/api", TENANT, settings)

    assert one == two == "Bearer svc-token-1"
    assert len(api.exchanges) == 1 and api.logins == []


async def test_file_fetcher_login_refreshes_an_expiring_cached_token():
    file_fetcher._service_tokens.clear()
    file_fetcher._service_tokens[TENANT] = ServiceToken("old", "Bearer", time.time() + 30)
    api = _FakeApi()

    got = await file_fetcher._login(api, "http://api:5000/api", TENANT, _settings())

    assert got == "Bearer svc-token-1"


async def test_file_fetcher_request_supplied_login_still_wins():
    file_fetcher._service_tokens.clear()

    class _LoginApi(_FakeApi):
        async def post(self, url, headers=None, json=None, **kw):
            self.calls.append(("POST", url, headers or {}, json or {}))
            return _Resp(200, {"accessToken": "login-token", "tokenType": "Bearer"})

    api = _LoginApi()
    got = await file_fetcher._login(api, "http://api:5000/api", TENANT, _settings(),
                                    email="someone@example.com", password="their-own-password")

    assert got == "Bearer login-token"
    assert len(api.logins) == 1 and api.exchanges == []


# -------------------------------------------------------------- progress reporter

def test_progress_reporter_is_enabled_with_only_the_service_key():
    progress = InstanceProgress(tenant_id=TENANT, workflow_id="wf", instance_id="inst", settings=_settings())
    assert progress.enabled


def test_progress_reporter_is_off_with_no_key_and_no_login():
    progress = InstanceProgress(tenant_id=TENANT, workflow_id="wf", instance_id="inst",
                                settings=_settings(ezofis_service_key=None))
    assert not progress.enabled
