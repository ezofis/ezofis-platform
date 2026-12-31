"""Microsoft Entra ID sign-in for a tenant's own Azure OpenAI resource (service principal, client credentials).

The credential travels in the same field as an API key, ``entra:<directory id>:<client id>:<client secret>``, so it is stored
encrypted and never returned, exactly like a key. A short-lived token is requested when the model is used.
"""
from __future__ import annotations

import hashlib
import time
import uuid
from dataclasses import dataclass, field
from typing import Optional
from urllib.parse import urlsplit

import httpx

PREFIX = "entra:"
SCOPE = "https://cognitiveservices.azure.com/.default"
AZURE_HOSTS = (".openai.azure.com", ".cognitiveservices.azure.com", ".services.ai.azure.com")

_cache: dict[str, tuple[str, float]] = {}


class EntraError(ValueError):
    """Safe to show: never contains the secret or the token."""


@dataclass(frozen=True)
class Credential:
    tenant_id: str
    client_id: str
    client_secret: str = field(repr=False)


def is_entra(key: Optional[str]) -> bool:
    return bool(key) and str(key).startswith(PREFIX)


def parse(key: str) -> Credential:
    parts = key[len(PREFIX):].split(":", 2)
    try:
        tenant_id, client_id = str(uuid.UUID(parts[0])), str(uuid.UUID(parts[1]))
        secret = parts[2]
    except (ValueError, IndexError):
        raise EntraError("Entra ID needs a directory (tenant) ID, an application (client) ID and a client secret") from None
    if not secret:
        raise EntraError("Entra ID needs a client secret")
    return Credential(tenant_id, client_id, secret)


def check(provider: str, endpoint: str, key: Optional[str]) -> None:
    """A token is only ever sent to an Azure address."""
    if not is_entra(key):
        return
    parse(str(key))
    host = (urlsplit(endpoint).hostname or "").lower()
    if provider != "azure-openai" or urlsplit(endpoint).scheme != "https" or not host.endswith(AZURE_HOSTS):
        raise EntraError("Entra ID works only with an Azure OpenAI endpoint (https://<resource>.openai.azure.com)")


async def token(key: str, *, transport: Optional[httpx.AsyncBaseTransport] = None, timeout_s: float = 10.0) -> str:
    cred = parse(key)
    cache_key = hashlib.sha256(key.encode()).hexdigest()
    cached = _cache.get(cache_key)
    if cached and cached[1] > time.monotonic():
        return cached[0]
    try:
        async with httpx.AsyncClient(transport=transport, timeout=timeout_s) as http:
            reply = await http.post(
                f"https://login.microsoftonline.com/{cred.tenant_id}/oauth2/v2.0/token",
                data={"grant_type": "client_credentials", "client_id": cred.client_id,
                      "client_secret": cred.client_secret, "scope": SCOPE},
            )
        body = reply.json()
    except (httpx.HTTPError, ValueError):
        raise EntraError("Microsoft sign-in could not be reached; try again") from None
    value = body.get("access_token") if reply.status_code == 200 else None
    if not value:
        code = str(body.get("error") or reply.status_code)[:60]
        raise EntraError(f"Microsoft sign-in was refused ({code}); check the IDs and the client secret")
    # Ask again a few minutes before it runs out.
    _cache[cache_key] = (value, time.monotonic() + max(int(body.get("expires_in") or 0) - 300, 0))
    return value
