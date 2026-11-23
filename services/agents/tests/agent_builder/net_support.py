"""Fakes for web-service tool tests: a transport, a DNS resolver and a secret store that never touch the network or a database."""
from __future__ import annotations

import asyncio
from typing import Any, Callable, Optional, Union

from app.agent_builder.tools.http import HttpRequest, HttpResponse
from app.agent_builder.tools.services import HttpPolicy, SecretUnavailable, ToolServices

PUBLIC = "93.184.216.34"
CANARY = "".join(["canary", "-", "value", "-", "x1y2z3"])  # a dummy marker the tests look for in every output


def json_response(body: Any, status: int = 200, **headers: str) -> HttpResponse:
    import json

    return HttpResponse(status, {"content-type": "application/json", **headers}, json.dumps(body).encode())


class FakeResolver:
    """``table``: host -> list of addresses, or a list of such lists (one per lookup, the last repeats), or an Exception."""

    def __init__(self, table: Optional[dict[str, Any]] = None, default: Optional[list[str]] = None):
        self.table = table or {}
        self.default = default if default is not None else [PUBLIC]
        self.calls: list[str] = []

    async def resolve(self, host: str, port: int) -> list[str]:
        self.calls.append(host)
        r = self.table.get(host, self.default)
        if isinstance(r, Exception):
            raise r
        if r and isinstance(r[0], list):
            n = self.calls.count(host)
            return r[min(n, len(r)) - 1]
        return r


class FakeTransport:
    """Answers with ``reply`` (a response, an exception to raise, or a function of the request); records every request."""

    def __init__(self, reply: Union[HttpResponse, Exception, Callable[[HttpRequest], Any], list, None] = None):
        self.reply = reply if reply is not None else json_response({"rates": {"value": 0.92}})
        self.requests: list[HttpRequest] = []

    async def send(self, request: HttpRequest) -> HttpResponse:
        self.requests.append(request)
        r = self.reply
        if isinstance(r, list):
            r = r[min(len(self.requests), len(r)) - 1]
        if callable(r):
            r = r(request)
        if isinstance(r, Exception):
            raise r
        return r


class FakeSecrets:
    def __init__(self, values: Optional[dict[tuple[str, str], str]] = None):
        self.values = values if values is not None else {("Rates API", "apiKey"): CANARY}
        self.reads = 0

    async def get(self, connector: str, field: str) -> str:
        self.reads += 1
        if (connector, field) not in self.values:
            raise SecretUnavailable(f"there is no saved connector named {connector!r}")
        return self.values[(connector, field)]

    async def exists(self, connector: str, field: str) -> bool:
        return (connector, field) in self.values

    async def list_connectors(self, limit: int = 200) -> list[dict[str, Any]]:
        return [{"name": c, "provider": "generic", "fields": [f]} for (c, f) in self.values]


def make_services(transport: Any = None, resolver: Any = None, secrets: Any = None, policy: Optional[HttpPolicy] = None, **kw: Any) -> ToolServices:
    async def loader() -> HttpPolicy:
        return policy or HttpPolicy()

    return ToolServices(transport=transport if transport is not None else FakeTransport(), resolver=resolver or FakeResolver(),
                        secrets=secrets if secrets is not None else FakeSecrets(), policy_loader=loader, **kw)


def timeout() -> Exception:
    return asyncio.TimeoutError()
