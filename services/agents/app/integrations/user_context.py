"""The signed-in user's token, for the length of one request (pass-through identity).

When someone uses the chatbot, the web app sends their token, the API forwards it, and the agents must call back
into the API **as that person**: their permissions apply and the audit trail shows them. Using the unrestricted
service identity instead would let anyone who can chat make the AI do things they cannot do themselves.

The token lives in a ``ContextVar``, so concurrent requests never see each other's. It is never cached, never
written to the shared per-tenant token cache, and never logged. The agents do not verify the signature: they only
forward it, and the API verifies it on every call.

Fail closed: a request that carries a user token which is unusable (expired, or for another tenant) must not fall
back to the service identity, and a chatbot request with no token at all is refused.
"""
from __future__ import annotations

import base64
import json
import time
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Optional

# Allow a few seconds of clock difference when checking expiry.
_EXPIRY_SKEW_SECONDS = 5.0


class UserTokenError(RuntimeError):
    """The request needs the user's token and it is missing, expired, or for another tenant."""


@dataclass(frozen=True)
class UserContext:
    token: Optional[str]
    require: bool
    issuer: str = "Ezofis"


_current: ContextVar[Optional[UserContext]] = ContextVar("agents_user_context", default=None)


def strip_bearer(value: Optional[str]) -> Optional[str]:
    """The bare token from ``Bearer xyz`` or ``xyz``. None when empty."""
    raw = (value or "").strip()
    if raw.lower() == "bearer":
        return None  # a scheme with no token after it
    if raw.lower().startswith("bearer "):
        raw = raw[7:].strip()
    return raw or None


def jwt_claims(token: str) -> dict[str, Any]:
    """The claims of a JWT, read without verifying it. Empty when unreadable."""
    try:
        payload = token.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def bind(raw_token: Optional[str], *, require: bool, issuer: str = "Ezofis") -> UserContext:
    """Attach the user's token to the current request. Call once, early in the request."""
    ctx = UserContext(token=strip_bearer(raw_token), require=require, issuer=(issuer or "Ezofis").strip())
    _current.set(ctx)
    return ctx


def clear() -> None:
    _current.set(None)


def current() -> Optional[UserContext]:
    return _current.get()


def resolve_for_tenant(tenant_id: str) -> Optional[str]:
    """The user's token to use for calls on ``tenant_id``, or None to use the service identity.

    Raises UserTokenError when the request is user-initiated and no usable token is available.
    """
    ctx = _current.get()
    if ctx is None:
        return None
    if ctx.token is None:
        if ctx.require:
            raise UserTokenError("This action needs the signed-in user's token, and none was sent.")
        return None

    claims = jwt_claims(ctx.token)
    exp = claims.get("exp")
    if isinstance(exp, (int, float)) and time.time() >= float(exp) - _EXPIRY_SKEW_SECONDS:
        raise UserTokenError("The signed-in user's token has expired. Sign in again.")

    # Tokens we issue carry the EZOFIS tenant in `tid`, so they can be checked here. Tokens from an external
    # identity provider (Entra ID, Auth0) use `tid` for something else; the API checks those against X-Tenant-Id.
    if str(claims.get("iss") or "") == ctx.issuer:
        token_tenant = str(claims.get("tid") or "").strip().lower()
        if not token_tenant or token_tenant != (tenant_id or "").strip().lower():
            raise UserTokenError("The signed-in user's token is for a different organization.")
    return ctx.token
