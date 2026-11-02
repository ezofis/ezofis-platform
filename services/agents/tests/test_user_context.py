"""Pass-through identity: calls back into the API run as the signed-in user, and never fall back to the service identity."""
from __future__ import annotations

import asyncio
import base64
import json
import time

import httpx
import pytest

from app.config import Settings
from app.integrations import user_context
from app.integrations.ezofis_client import EzofisClient
from app.integrations.user_context import UserTokenError, bind, resolve_for_tenant, strip_bearer
from app.models.chat import DocumentPayload

TENANT = "27c3bd05-d668-47f9-926e-5223aeef28f3"
OTHER = "5ad5e2e6-0000-4000-8000-000000000002"
KEY = "unit-test-service-key-not-a-real-secret"


def _jwt(**claims) -> str:
    def b64(obj) -> str:
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).rstrip(b"=").decode()
    return f"{b64({'alg': 'HS256'})}.{b64(claims)}.sig"


def _user(tenant=TENANT, **extra) -> str:
    claims = {"iss": "Ezofis", "tid": tenant, "sub": "user-1", "exp": time.time() + 3000}
    claims.update(extra)
    return _jwt(**claims)


@pytest.fixture(autouse=True)
def _fresh_context():
    user_context.clear()
    yield
    user_context.clear()


# ------------------------------------------------------------------ the helper

def test_no_context_means_use_the_service_identity():
    assert resolve_for_tenant(TENANT) is None


def test_strip_bearer():
    assert strip_bearer("Bearer abc") == "abc"
    assert strip_bearer("bearer   abc ") == "abc"
    assert strip_bearer("abc") == "abc"
    assert strip_bearer("  ") is None and strip_bearer(None) is None
    assert strip_bearer("Bearer ") is None and strip_bearer("bearer") is None   # scheme with no token


def test_matching_tenant_returns_the_users_token():
    token = _user()
    bind(f"Bearer {token}", require=True)
    assert resolve_for_tenant(TENANT) == token
    assert resolve_for_tenant(TENANT.upper()) == token       # tenant ids compare ignoring case


def test_a_token_for_another_tenant_is_refused_even_when_not_required():
    bind(_user(OTHER), require=False)
    with pytest.raises(UserTokenError, match="different organization"):
        resolve_for_tenant(TENANT)


def test_an_issued_token_without_a_tenant_claim_is_refused():
    bind(_jwt(iss="Ezofis", sub="u", exp=time.time() + 3000), require=False)
    with pytest.raises(UserTokenError):
        resolve_for_tenant(TENANT)


def test_an_expired_token_is_refused_and_never_replaced_by_the_service_identity():
    bind(_user(exp=time.time() - 60), require=False)
    with pytest.raises(UserTokenError, match="expired"):
        resolve_for_tenant(TENANT)


def test_external_identity_provider_tokens_are_forwarded_for_the_api_to_check():
    token = _jwt(iss="https://login.microsoftonline.com/x/v2.0", tid="azure-directory-id", exp=time.time() + 3000)
    bind(token, require=True)
    assert resolve_for_tenant(TENANT) == token


def test_no_token_is_fine_unless_the_request_requires_one():
    bind(None, require=False)
    assert resolve_for_tenant(TENANT) is None
    bind("   ", require=True)
    with pytest.raises(UserTokenError, match="needs the signed-in user's token"):
        resolve_for_tenant(TENANT)


async def test_concurrent_requests_never_see_each_others_token():
    seen: dict[str, str | None] = {}

    async def request(name: str, tenant: str, delay: float):
        bind(_user(tenant, sub=name), require=True)
        await asyncio.sleep(delay)                 # let the other request run in between
        seen[name] = resolve_for_tenant(tenant)

    await asyncio.gather(request("a", TENANT, 0.05), request("b", OTHER, 0.01))

    assert user_context.jwt_claims(seen["a"])["sub"] == "a"
    assert user_context.jwt_claims(seen["b"])["sub"] == "b"


# ----------------------------------------------------- the client's behaviour

class _FakeApi:
    def __init__(self):
        self.exchanges = 0

    async def post(self, url, headers=None, json=None, **kw):
        self.exchanges += 1

        class R:
            status_code = 200
            content = b"{}"
            text = "{}"

            def json(self_inner):
                return {"accessToken": "service-token", "tokenType": "Bearer", "expiresInSeconds": 3600}

        return R()


def _client(monkeypatch):
    api = _FakeApi()

    class _C:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return api

        async def __aexit__(self, *a):
            return False

    monkeypatch.setattr(httpx, "AsyncClient", _C)
    settings = Settings(ezofis_api_base="http://api:5000/api", ezofis_service_key=KEY, ezofis_env="live")
    return EzofisClient(settings=settings), api


async def test_client_acts_as_the_signed_in_user(monkeypatch):
    client, api = _client(monkeypatch)
    token = _user()
    bind(f"Bearer {token}", require=True)

    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == f"Bearer {token}"
    assert headers["X-Tenant-Id"] == TENANT
    assert api.exchanges == 0                      # no service token was requested
    assert client._tokens_by_tenant == {}          # the user's token is never cached


async def test_the_users_token_does_not_leak_into_a_later_request(monkeypatch):
    client, api = _client(monkeypatch)
    bind(_user(), require=True)
    await client._auth_headers(TENANT)
    user_context.clear()                            # the next request has no user

    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == "Bearer service-token"
    assert api.exchanges == 1


async def test_chatbot_request_without_a_token_is_refused_not_run_as_the_service(monkeypatch):
    client, api = _client(monkeypatch)
    bind(None, require=True)

    with pytest.raises(UserTokenError):
        await client._auth_headers(TENANT)

    assert api.exchanges == 0                      # it did not quietly use the service identity


async def test_wrong_tenant_token_is_refused_not_replaced(monkeypatch):
    client, api = _client(monkeypatch)
    bind(_user(OTHER), require=False)

    with pytest.raises(UserTokenError):
        await client._auth_headers(TENANT)

    assert api.exchanges == 0


async def test_requests_that_are_not_user_initiated_still_use_the_service_identity(monkeypatch):
    client, api = _client(monkeypatch)
    bind(None, require=False)                       # e.g. a background AP run

    headers = await client._auth_headers(TENANT)

    assert headers["Authorization"] == "Bearer service-token"


async def test_create_user_action_reports_failure_instead_of_acting_as_the_service(monkeypatch):
    client, api = _client(monkeypatch)
    bind(None, require=True)                        # the chatbot, but no user token arrived

    result = await client.create_user(tenant_id=TENANT, email="new.person@example.com", display_name="New Person")

    assert result.get("ok") is False
    assert api.exchanges == 0


# ------------------------------------------------------------- model and wiring

def test_payload_accepts_the_token_under_the_names_callers_use_and_hides_it_from_repr():
    for name in ("token", "userToken", "user_token"):
        parsed = DocumentPayload.model_validate({name: "Bearer abc.def.ghi"})
        assert parsed.user_token == "Bearer abc.def.ghi"
    assert "abc.def.ghi" not in repr(parsed)


def test_chat_handler_binds_the_user_token_and_requires_it_for_the_chatbot(client, monkeypatch):
    import app.main as main

    calls = []
    real = main.bind_user_context
    monkeypatch.setattr(main, "bind_user_context", lambda *a, **k: (calls.append((a, k)), real(*a, **k))[1])

    client.post("/chat", json={"session_id": "s-ut-1", "intent": "chatbot", "message": "hello",
                               "payload": {"tenantId": TENANT, "token": "Bearer abc.def.ghi"}})
    client.post("/chat", json={"session_id": "s-ut-2", "intent": "chat", "message": "hello",
                               "payload": {"tenantId": TENANT, "token": "Bearer abc.def.ghi"}})

    assert calls[0][0][0] == "Bearer abc.def.ghi" and calls[0][1]["require"] is True
    assert calls[1][1]["require"] is False         # only the chatbot insists on a user token
