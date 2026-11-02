"""Service tokens: how the agents authenticate to the API without a user login.

The API issues a short-lived signed token at ``POST {api}/internal/service-token`` to a caller that presents the
per-environment key (``EZOFIS_SERVICE_KEY``) in ``X-Service-Key``. This replaces logging in as the shared
pilot user (``EZOFIS_LOGIN_*``), which stays only as a deprecated fallback while the key is rolled out.
"""
from __future__ import annotations

import base64
import json
import logging
import time
from dataclasses import dataclass
from typing import Any, Optional

import httpx

from app.config import Settings

logger = logging.getLogger("orchestrator.service_auth")

# Refresh this many seconds before a token expires, so a call never starts with a token about to lapse.
EXPIRY_SKEW_SECONDS = 120.0
KEY_HEADER = "X-Service-Key"


@dataclass(frozen=True)
class ServiceToken:
    token: str
    token_type: str
    expires_at: float  # time.time() seconds


def service_key(settings: Settings) -> str:
    return (settings.ezofis_service_key or "").strip()


def service_auth_enabled(settings: Settings) -> bool:
    return bool(service_key(settings))


def jwt_expiry(token: str) -> Optional[float]:
    """The ``exp`` of a JWT in epoch seconds, read without verifying it. None when unreadable."""
    try:
        payload = token.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        exp = data.get("exp")
        return float(exp) if exp is not None else None
    except Exception:
        return None


def is_fresh(expires_at: Optional[float], now: Optional[float] = None) -> bool:
    """True when a token with this expiry is still safe to use. Unknown expiry counts as fresh."""
    if expires_at is None:
        return True
    return (now if now is not None else time.time()) < expires_at - EXPIRY_SKEW_SECONDS


async def request_service_token(
    settings: Settings,
    tenant_id: str,
    *,
    client: Optional[httpx.AsyncClient] = None,
    base: Optional[str] = None,
) -> ServiceToken:
    """Ask the API for a service token for one tenant. Raises RuntimeError on any failure."""
    key = service_key(settings)
    tenant = (tenant_id or "").strip()
    if not key:
        raise RuntimeError("EZOFIS_SERVICE_KEY is not set.")
    if not tenant:
        raise RuntimeError("A tenant id is required to request a service token.")
    api = (base or settings.ezofis_api_base or "").rstrip("/")
    url = f"{api}/internal/service-token"

    async def _post(c: httpx.AsyncClient) -> httpx.Response:
        return await c.post(
            url,
            headers={"accept": "application/json", "Content-Type": "application/json", KEY_HEADER: key},
            json={"tenantId": tenant},
        )

    if client is not None:
        response = await _post(client)
    else:
        async with httpx.AsyncClient(timeout=settings.ezofis_timeout_seconds) as owned:
            response = await _post(owned)
    if response.status_code != 200:
        # Never include the key or the body in the message; the status is enough to diagnose.
        raise RuntimeError(f"Service token request failed (HTTP {response.status_code}).")
    data: Any = response.json() if response.content else {}
    token = str((data or {}).get("accessToken") or "").strip()
    if not token:
        raise RuntimeError("Service token response did not include an access token.")
    token_type = str((data or {}).get("tokenType") or "Bearer").strip() or "Bearer"
    expires_in = (data or {}).get("expiresInSeconds")
    expires_at = (
        time.time() + float(expires_in) if isinstance(expires_in, (int, float)) and expires_in > 0
        else jwt_expiry(token) or (time.time() + 900.0)
    )
    return ServiceToken(token=token, token_type=token_type, expires_at=expires_at)
