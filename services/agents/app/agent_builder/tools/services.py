"""What the tool kinds that leave the process need for ONE run (Phase 4, P4-6 b and c): transport, DNS, secrets, policy, run lineage, budget.

A ``ToolServices`` is built by the runner for each run (``AgentRunner._services``) and reaches the tools as ``ToolContext.services``. Every
part is injectable, so the tests use a fake transport, a fake resolver and a fake secret store and never touch the network or a database.

Secrets: ``SecretStore.get(connector, field)`` returns the value of one field of a saved connector of THE RUN'S TENANT. The real store
(``ConnectorSecretStore``) reads the tenant's own connector table through the run's tenant-bound pool and decrypts with the same key the API
uses (``CONNECTOR_SECRETS_KEY`` / ``..._PREVIOUS_KEYS``), so there is exactly one place a person saves a secret and it is never copied.
``Redactor`` removes every value that was read from any text that is stored or shown.
"""
from __future__ import annotations

import base64
import binascii
import json
import logging
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Mapping, Optional, Protocol
from urllib.parse import quote

from app.agent_builder.tools.netguard import Resolver

logger = logging.getLogger("orchestrator.agent_builder")

REDACTED = "[hidden]"
ENC_PREFIX = "enc:v1:"
TOTAL_HTTP_CALLS_PER_RUN = 30  # across all web-service tools of one run, whatever each tool allows


class SecretUnavailable(Exception):
    """The saved secret cannot be used. The message names the connector and field the person typed, never a value."""


class SecretStore(Protocol):
    async def get(self, connector: str, field: str) -> str: ...
    async def exists(self, connector: str, field: str) -> bool: ...


# ------------------------------------------------------------------------------------------------------------------------- redaction
class Redactor:
    """Replaces every secret value (and its common encodings) in a text. Values shorter than 4 characters are not tracked (they would
    blank ordinary words); a secret that short is refused at read time."""

    def __init__(self) -> None:
        self._values: set[str] = set()

    def add(self, value: Optional[str]) -> None:
        if not value:
            return
        v = str(value)
        forms = {v, quote(v, safe=""), quote(v), base64.b64encode(v.encode()).decode(), base64.b64encode(v.encode()).decode().rstrip("=")}
        try:
            forms.add(json.dumps(v)[1:-1])
        except Exception:  # noqa: BLE001
            pass
        self._values |= {f for f in forms if len(f) >= 4}

    def __bool__(self) -> bool:
        return bool(self._values)

    def text(self, value: Any) -> Any:
        if isinstance(value, str):
            out = value
            for s in sorted(self._values, key=len, reverse=True):
                if s in out:
                    out = out.replace(s, REDACTED)
            return out
        if isinstance(value, dict):
            return {self.text(k) if isinstance(k, str) else k: self.text(v) for k, v in value.items()}
        if isinstance(value, (list, tuple)):
            return [self.text(v) for v in value]
        return value


# ---------------------------------------------------------------------------------------------------------------------- secret store
def parse_keys(spec: Optional[str]) -> list[bytes]:
    """``"base64key,base64key"`` (current first, then previous keys for reading) -> 32-byte keys. A bad entry is skipped."""
    out: list[bytes] = []
    for raw in (spec or "").split(","):
        raw = raw.strip()
        if not raw:
            continue
        try:
            k = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError):
            continue
        if len(k) == 32:
            out.append(k)
    return out


def unprotect(stored: Optional[str], keys: list[bytes]) -> Optional[str]:
    """Reads a connector value as the API writes it: ``enc:v1:`` + base64(nonce[12] | tag[16] | ciphertext) (AES-256-GCM), or plain text from
    before encryption was switched on."""
    if stored is None or not stored.startswith(ENC_PREFIX):
        return stored
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    try:
        payload = base64.b64decode(stored[len(ENC_PREFIX):])
    except (binascii.Error, ValueError):
        raise SecretUnavailable("the saved secret is not readable") from None
    if len(payload) < 28:
        raise SecretUnavailable("the saved secret is not readable")
    nonce, tag, cipher = payload[:12], payload[12:28], payload[28:]
    for k in keys:
        try:
            return AESGCM(k).decrypt(nonce, cipher + tag, None).decode("utf-8")
        except (InvalidTag, ValueError):
            continue
    raise SecretUnavailable("the saved secret cannot be decrypted with the configured key")


class ConnectorSecretStore:
    """Reads ``<field>`` from the ConfigJson of the tenant's connector named ``<connector>`` (table ``dbo."connector"`` of the tenant database,
    the one the web app's Connector settings write). ``pool`` is the run's tenant-bound pool: nothing here can reach another tenant."""

    def __init__(self, pool: Any, keys: list[bytes]):
        self._pool = pool
        self._keys = keys

    async def _raw(self, connector: str, field_name: str) -> Optional[str]:
        try:
            rec = await self._pool.fetchrow(
                'SELECT "ConfigJson" FROM dbo."connector" WHERE lower("Name") = lower($1) AND "IsDeleted" = false ORDER BY "CreatedAtUtc" DESC LIMIT 1',
                connector)
        except Exception:  # noqa: BLE001 - never leak the driver's message (it can carry the query)
            logger.warning("tool_secret_lookup_failed")
            raise SecretUnavailable(f"the saved connector {connector!r} could not be read") from None
        if rec is None:
            raise SecretUnavailable(f"there is no saved connector named {connector!r}")
        cfg = rec["ConfigJson"]
        try:
            data = json.loads(cfg) if isinstance(cfg, str) else (cfg or {})
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        key = next((k for k in data if isinstance(k, str) and k.lower() == field_name.lower()), None)
        v = data.get(key) if key is not None else None
        if v is None or v == "":
            raise SecretUnavailable(f"the saved connector {connector!r} has no value for {field_name!r}")
        return v if isinstance(v, str) else json.dumps(v)

    async def get(self, connector: str, field: str) -> str:  # noqa: A002 - matches the protocol
        value = unprotect(await self._raw(connector, field), self._keys)
        if not value or len(value) < 4:
            raise SecretUnavailable(f"the saved value of {field!r} in connector {connector!r} is empty or too short to be a secret")
        return value

    async def list_connectors(self, limit: int = 200) -> list[dict[str, Any]]:
        """Names, provider codes and the NAMES of the filled configuration fields of the tenant's connectors (never a value), for the editor's picker."""
        try:
            rows = await self._pool.fetch(
                'SELECT "Name", "ProviderCode", "ConfigJson" FROM dbo."connector" WHERE "IsDeleted" = false ORDER BY lower("Name") LIMIT $1', limit)
        except Exception:  # noqa: BLE001
            logger.warning("tool_secret_list_failed")
            return []
        out = []
        for r in rows:
            try:
                data = json.loads(r["ConfigJson"]) if isinstance(r["ConfigJson"], str) else (r["ConfigJson"] or {})
            except ValueError:
                data = {}
            fields = sorted(k for k, v in data.items() if isinstance(k, str) and v not in (None, "")) if isinstance(data, dict) else []
            out.append({"name": r["Name"], "provider": r["ProviderCode"], "fields": fields})
        return out

    async def list_connections(self, providers: list[str], limit: int = 100) -> list[dict[str, Any]]:
        """The tenant's connections of these systems (connector ProviderCode) for a connected-system tool: id, name, system and whether it is
        signed in. No configuration and no token is read."""
        try:
            rows = await self._pool.fetch(
                'SELECT "Id", "Name", "ProviderCode", "OAuthStatus" FROM dbo."connector" WHERE "IsDeleted" = false AND upper("ProviderCode") = ANY($1::text[]) '
                'ORDER BY lower("Name") LIMIT $2', [p.upper() for p in providers], limit)
        except Exception:  # noqa: BLE001 - never leak the driver's message
            logger.warning("tool_connection_list_failed")
            return []
        return [{"id": str(r["Id"]), "name": r["Name"], "system": str(r["ProviderCode"]).upper(),
                 "connected": str(r["OAuthStatus"] or "").lower() == "connected"} for r in rows]

    async def exists(self, connector: str, field: str) -> bool:  # noqa: A002
        try:
            return bool(await self._raw(connector, field))
        except SecretUnavailable:
            return False


# ----------------------------------------------------------------------------------------------------------------------------- policy
@dataclass(frozen=True)
class HttpPolicy:
    """Tenant and platform switches for web-service tools. Defaults are the safe ones."""

    allow_insecure_http: bool = False  # tenant admin: http:// allowed (never to a deny-listed address)
    live_test_enabled: bool = False  # tenant admin: the Test button may call the real endpoint
    deny_extra: Optional[str] = None  # operator additions to the platform deny-list (see netguard.parse_deny)
    total_calls: int = TOTAL_HTTP_CALLS_PER_RUN


@dataclass
class Lineage:
    """Where a run sits in a chain of agent-as-tool calls. The root run has depth 0 and a one-element chain (its own slug)."""

    depth: int = 0
    chain: tuple[str, ...] = ()
    cap: Optional[int] = None  # the smallest max_depth of the agent tools along the chain
    parent_run_id: Optional[str] = None


@dataclass
class ToolServices:
    transport: Any = None  # tools.http.Transport
    resolver: Optional[Resolver] = None
    secrets: Optional[SecretStore] = None
    policy_loader: Optional[Callable[[], Awaitable[HttpPolicy]]] = None
    runner: Any = None  # AgentRunner (for agent tools)
    run_id: Optional[str] = None
    correlation_id: Optional[str] = None
    tenant_id: Optional[str] = None
    usage: dict[str, int] = field(default_factory=dict)  # the run's own counters; a child run's tokens are added here
    budget_for_child: Optional[Callable[[], Mapping[str, int]]] = None  # raises ToolError when the budget is used up; else the child's caps
    lineage: Lineage = field(default_factory=Lineage)
    calls: Counter = field(default_factory=Counter)  # per tool name, this run
    # find_record on a master read from a connected system (``RecordSource.connector_id``): see ``agent_builder/connected.py``.
    connector_records: Optional[Callable[..., Awaitable[dict[str, Any]]]] = None
    _policy: Optional[HttpPolicy] = None

    async def policy(self) -> HttpPolicy:
        if self._policy is None:
            try:
                self._policy = await self.policy_loader() if self.policy_loader else HttpPolicy()
            except Exception:  # noqa: BLE001 - when the settings cannot be read, the safe defaults apply
                logger.warning("http_policy_load_failed")
                self._policy = HttpPolicy()
        return self._policy
