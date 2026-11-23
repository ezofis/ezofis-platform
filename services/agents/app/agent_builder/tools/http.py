"""Web-service tools at run time (Phase 4, P4-6b; definition: ``definition/connectors.py``; network rules: ``tools/netguard.py``).

A web-service tool becomes an ordinary ``Tool``: the model sees its name, description and typed inputs; the handler builds ONE request
from the stored template and the declared inputs, makes it through the injected ``Transport`` and maps the JSON answer to the typed result.

What is guaranteed (each point has a test with a fake transport and a fake resolver, none touches the network):

* only the declared inputs are substituted, only into the path, query, header values and body of the template; the scheme, host and port are
  fixed text from the definition; a placeholder in the host is refused at save;
* the host must be on the tool's allow-list AND must resolve only to ordinary public addresses (``netguard``); the connection goes to the
  address that was checked (no second DNS answer is ever used), https only unless the tenant's administrator allowed http;
* a redirect is followed (at most 3 times) only to another allowed host, re-checked from scratch; credentials are not sent to a different host;
* time, size and call caps: the tool's timeout (max 25 s) covers the whole call including redirects, the response is read up to the cap and
  refused beyond it, at most ``max_calls`` per run for the tool and 30 for all web-service tools;
* the secret is read by name at call time, placed as declared (bearer, one header, one query parameter) and registered with the redactor, which
  strips it (also in URL-encoded and base64 form) from the result, the trace and every error message; it is never in a prompt or a stored value.
"""
from __future__ import annotations

import asyncio
import json
import re
import time
from dataclasses import dataclass, field
from typing import Any, Optional, Protocol
from urllib.parse import quote, urljoin

from app.agent_builder.definition.connectors import HttpTool, host_allowed, host_of, host_problem, split_url
from app.agent_builder.tools.base import Tool, ToolContext, ToolError
from app.agent_builder.tools.custom import _input_values, parameters_of
from app.agent_builder.tools.netguard import NetworkRefused, Resolver, SystemResolver, check_destination
from app.agent_builder.tools.services import Redactor, SecretUnavailable, ToolServices

MAX_REDIRECTS = 3
MAX_REQUEST_BYTES = 64_000
MAX_RESULT_CHARS = 4000
ERROR_SNIPPET_CHARS = 200
USER_AGENT = "EZOFIS-Agent/1"
_PLACEHOLDER = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
_FULL = re.compile(r"^\s*\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}\s*$")
_REDIRECTS = (301, 302, 303, 307, 308)


# ----------------------------------------------------------------------------------------------------------------------- transport
@dataclass
class HttpRequest:
    method: str
    scheme: str
    host: str  # the name from the definition (certificate and Host header)
    port: int
    ip: str  # the address the guard checked: the ONLY address to connect to
    path_query: str
    headers: dict[str, str] = field(default_factory=dict)
    body: Optional[bytes] = None
    timeout_s: float = 10.0
    max_bytes: int = 100_000


@dataclass
class HttpResponse:
    status: int
    headers: dict[str, str] = field(default_factory=dict)  # lower-case names
    body: bytes = b""
    truncated: bool = False  # more than ``max_bytes`` was sent: ``body`` holds the first ``max_bytes``


class Transport(Protocol):
    async def send(self, request: HttpRequest) -> HttpResponse: ...


class HttpxTransport:
    """The real transport: connects to ``request.ip`` (never re-resolves), verifies the certificate against ``request.host``, no proxy from the
    environment, no automatic redirects, the body is read in chunks and stops at the cap. ``inner`` lets a test supply an httpx transport."""

    def __init__(self, inner: Any = None):
        self._inner = inner

    async def send(self, request: HttpRequest) -> HttpResponse:
        import httpx

        ip = f"[{request.ip}]" if ":" in request.ip else request.ip
        default = 443 if request.scheme == "https" else 80
        headers = {**request.headers, "Host": request.host if request.port == default else f"{request.host}:{request.port}"}
        timeout = httpx.Timeout(request.timeout_s)
        async with httpx.AsyncClient(transport=self._inner, trust_env=False, follow_redirects=False, verify=True, timeout=timeout) as client:
            req = client.build_request(request.method, f"{request.scheme}://{ip}:{request.port}{request.path_query}", headers=headers,
                                       content=request.body, extensions={"sni_hostname": request.host})
            resp = await client.send(req, stream=True)
            try:
                chunks: list[bytes] = []
                size = 0
                truncated = False
                async for chunk in resp.aiter_bytes():
                    size += len(chunk)
                    if size > request.max_bytes:
                        chunks.append(chunk[: max(0, request.max_bytes - (size - len(chunk)))])
                        truncated = True
                        break
                    chunks.append(chunk)
            finally:
                await resp.aclose()
            return HttpResponse(resp.status_code, {k.lower(): v for k, v in resp.headers.items()}, b"".join(chunks), truncated)


# ----------------------------------------------------------------------------------------------------------------------- templates
def _text(v: Any) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, float) and v.is_integer() and abs(v) < 1e15:
        return str(int(v))
    return str(v)


def render_text(template: str, values: dict[str, Any], *, encode: bool) -> str:
    """Substitute ``{{name}}`` with a declared input. Only names in ``values`` exist (anything else cannot get this far: save refuses it)."""

    def sub(m: "re.Match[str]") -> str:
        name = m.group(1)
        if name not in values:
            raise ToolError(f"the template uses {name!r}, which is not an input of this tool")
        t = _text(values[name])
        return quote(t, safe="") if encode else t

    return _PLACEHOLDER.sub(sub, template)


def render_json(node: Any, values: dict[str, Any]) -> Any:
    """A JSON template with ``{{name}}`` in string values: a value that is exactly one placeholder keeps the input's type (number, boolean)."""
    if isinstance(node, str):
        m = _FULL.match(node)
        if m:
            if m.group(1) not in values:
                raise ToolError(f"the template uses {m.group(1)!r}, which is not an input of this tool")
            return values[m.group(1)]
        return render_text(node, values, encode=False)
    if isinstance(node, list):
        return [render_json(x, values) for x in node]
    if isinstance(node, dict):
        return {render_text(str(k), values, encode=False): render_json(v, values) for k, v in node.items()}
    return node


def _check_path(path_query: str) -> None:
    path = path_query.split("?", 1)[0]
    if any(seg in ("..", ".", "%2e", "%2e%2e", "%2E", "%2E%2E") for seg in path.split("/")):
        raise ToolError("an input would make the address point somewhere else; the value is not allowed")


@dataclass
class Target:
    scheme: str
    host: str
    port: int
    path_query: str


def build_target(tool: HttpTool, values: dict[str, Any]) -> Target:
    scheme, authority, rest = split_url(tool.url)
    host, port = host_of(authority)
    rendered = render_text(rest, values, encode=True) or "/"
    if not rendered.startswith(("/", "?")):
        rendered = "/" + rendered
    if rendered.startswith("?"):
        rendered = "/" + rendered
    _check_path(rendered)
    return Target(scheme, host, port or (443 if scheme == "https" else 80), rendered)


# --------------------------------------------------------------------------------------------------------------------- the call
@dataclass
class HttpCall:
    ok: bool
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    status: Optional[int] = None
    host: Optional[str] = None
    path: Optional[str] = None
    method: Optional[str] = None
    bytes: int = 0
    redirects: int = 0
    ms: int = 0

    def trace(self) -> dict[str, Any]:
        return {"ok": self.ok, "method": self.method, "host": self.host, "path": self.path, "status": self.status, "bytes": self.bytes,
                "redirects": self.redirects, "error": self.error, "ms": self.ms}


def _digits(path: str, node: Any) -> Any:
    for part in path.split("."):
        if isinstance(node, list):
            if not part.isdigit() or int(part) >= len(node):
                return _MISSING
            node = node[int(part)]
        elif isinstance(node, dict):
            if part not in node:
                return _MISSING
            node = node[part]
        else:
            return _MISSING
    return node


_MISSING = object()


def _coerce(name: str, typ: str, v: Any) -> Any:
    if typ == "string" and isinstance(v, (str, int, float)) and not isinstance(v, bool):
        return v if isinstance(v, str) else _text(v)
    if typ == "boolean" and isinstance(v, bool):
        return v
    if typ in ("number", "integer") and not isinstance(v, bool):
        if isinstance(v, str):
            try:
                v = float(v.strip())
            except ValueError:
                raise ToolError(f"the answer's {name!r} should be a {typ} but is not a number") from None
        if isinstance(v, (int, float)):
            if isinstance(v, float) and (v != v or v in (float("inf"), float("-inf"))):
                raise ToolError(f"the answer's {name!r} is not a finite number")
            if typ == "integer":
                if isinstance(v, float) and not v.is_integer():
                    raise ToolError(f"the answer's {name!r} should be a whole number")
                return int(v)
            return float(v) if isinstance(v, float) else v
    raise ToolError(f"the answer's {name!r} should be a {typ}")


def map_result(tool: HttpTool, doc: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for f in tool.result:
        v = _digits(f.path, doc)
        if v is _MISSING or v is None:
            if f.required:
                raise ToolError(f"the answer has no {f.path!r} (needed for {f.name!r})")
            continue
        out[f.name] = _coerce(f.name, f.type, v)
    return out


def _services(ctx: Optional[ToolContext]) -> ToolServices:
    svc = getattr(ctx, "services", None)
    if svc is None:
        raise ToolError("web-service tools are not available here")
    return svc


async def call_http(tool: HttpTool, args: dict[str, Any], svc: ToolServices, *, count: bool = True) -> HttpCall:
    """Make one web-service call. Never raises: every failure is ``HttpCall(ok=False, error=<plain, redacted message>)``."""
    t0 = time.monotonic()
    redact = Redactor()
    call = HttpCall(False, method=tool.method)

    def done(**kw: Any) -> HttpCall:
        for k, v in kw.items():
            setattr(call, k, v)
        call.ms = int((time.monotonic() - t0) * 1000)
        if call.error:
            call.error = redact.text(call.error)[:400]
        return call

    try:
        values = _input_values(tool, args)
        if count:
            if svc.calls[tool.name] >= tool.max_calls:
                return done(error=f"this tool was already called {tool.max_calls} times in this run; the limit is reached")
            policy = await svc.policy()
            if svc.calls["__http__"] >= policy.total_calls:
                return done(error=f"the limit of {policy.total_calls} web-service calls in one run is reached")
            svc.calls[tool.name] += 1
            svc.calls["__http__"] += 1
        else:
            policy = await svc.policy()
        if svc.transport is None:
            return done(error="web-service calls are not available in this environment")
        resolver: Resolver = svc.resolver or SystemResolver()

        secret: Optional[str] = None
        if tool.auth is not None:
            if svc.secrets is None:
                return done(error="the saved secret is not available in this environment")
            try:
                secret = await svc.secrets.get(tool.auth.secret.connector, tool.auth.secret.field)
            except SecretUnavailable as exc:
                return done(error=f"the secret for this tool cannot be used: {exc}")
            redact.add(secret)

        target = build_target(tool, values)
        first_host = target.host
        body_bytes: Optional[bytes] = None
        method = tool.method
        headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
        for k, v in tool.headers.items():
            headers[k] = render_text(v, values, encode=False)
            if any(c in headers[k] for c in "\r\n\x00"):
                return done(error=f"the value for header {k!r} is not allowed")
        if tool.body is not None:
            body_bytes = json.dumps(render_json(tool.body, values), ensure_ascii=False, default=str).encode("utf-8")
            if len(body_bytes) > MAX_REQUEST_BYTES:
                return done(error="the request body is too large")
            headers["Content-Type"] = "application/json"

        redirects = 0
        deadline = t0 + tool.timeout_s
        while True:
            if host_problem(target.host) or not host_allowed(target.host, tool.allowed_hosts):
                return done(error=f"the host {target.host!r} is not on this tool's allow-list", host=target.host)
            if target.scheme == "http" and not policy.allow_insecure_http:
                return done(error="only https addresses are allowed (your administrator can allow http)", host=target.host)
            if target.port not in ((443, 8443) if target.scheme == "https" else (80, 8080)):
                return done(error="this port is not allowed", host=target.host)
            try:
                dest = await check_destination(target.host, target.port, resolver, deny_extra=policy.deny_extra)
            except NetworkRefused as exc:
                return done(error=f"the call was refused: {exc}", host=target.host)
            send_headers = dict(headers)
            path_query = target.path_query
            if secret is not None and target.host == first_host:
                a = tool.auth
                if a.type == "bearer":
                    send_headers["Authorization"] = f"Bearer {secret}"
                elif a.type == "header":
                    send_headers[a.name] = secret
                else:
                    sep = "&" if "?" in path_query else "?"
                    path_query = f"{path_query}{sep}{quote(a.name, safe='')}={quote(secret, safe='')}"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return done(error=f"the service did not answer within {tool.timeout_s:g} seconds", host=target.host)
            req = HttpRequest(method, target.scheme, target.host, target.port, dest.ip, path_query, send_headers, body_bytes, remaining,
                              tool.max_response_bytes)
            call.host, call.path = target.host, target.path_query.split("?", 1)[0]
            try:
                resp = await svc.transport.send(req)
            except (TimeoutError, asyncio.TimeoutError):
                return done(error=f"the service did not answer within {tool.timeout_s:g} seconds")
            except Exception as exc:  # noqa: BLE001 - transport errors can carry the URL (and so a secret in the query): say only the class
                return done(error=f"the service could not be reached ({type(exc).__name__})")
            call.status, call.bytes = resp.status, len(resp.body)
            if resp.status in _REDIRECTS and resp.headers.get("location"):
                redirects += 1
                if redirects > MAX_REDIRECTS:
                    return done(error="the service redirected too many times", redirects=redirects)
                try:
                    nxt = urljoin(f"{target.scheme}://{target.host}:{target.port}{target.path_query}", resp.headers["location"])
                    scheme, authority, rest = split_url(nxt)
                    host, port = host_of(authority)
                except ValueError:
                    return done(error="the service redirected to an address that is not allowed", redirects=redirects)
                target = Target(scheme, host, port or (443 if scheme == "https" else 80), rest if rest.startswith("/") else "/" + rest)
                if resp.status in (301, 302, 303) and method != "GET":
                    method, body_bytes = "GET", None
                    headers.pop("Content-Type", None)
                if host != first_host:  # the allow-list decides at the top of the loop; credentials never travel to another host
                    for h in [h for h in headers if h.lower() in ("authorization",) or (tool.auth and tool.auth.type == "header" and h == tool.auth.name)]:
                        headers.pop(h, None)
                continue
            call.redirects = redirects
            break

        if resp.truncated:
            return done(error=f"the answer is larger than the {tool.max_response_bytes} byte limit")
        if not 200 <= resp.status < 300:
            snippet = redact.text(resp.body[:ERROR_SNIPPET_CHARS].decode("utf-8", "replace")).strip().replace("\n", " ")
            return done(error=f"the service answered with status {resp.status}" + (f": {snippet}" if snippet else ""))
        try:
            doc = json.loads(resp.body.decode("utf-8")) if resp.body.strip() else None
        except (ValueError, UnicodeDecodeError):
            return done(error="the service did not answer with JSON")
        try:
            result = map_result(tool, doc)
        except ToolError as exc:
            return done(error=str(exc))
        result = redact.text(result)
        if len(json.dumps(result, ensure_ascii=False, default=str)) > MAX_RESULT_CHARS:
            return done(error=f"the result is longer than {MAX_RESULT_CHARS} characters")
        return done(ok=True, result=result)
    except ToolError as exc:
        return done(error=str(exc))
    except Exception as exc:  # noqa: BLE001 - never a crash, never a message that could carry a secret
        return done(error=f"the call could not be made ({type(exc).__name__})")


def build_http_tool(ht: HttpTool) -> Tool:
    async def handler(args: dict[str, Any], ctx: ToolContext) -> dict[str, Any]:
        svc = _services(ctx)
        call = await call_http(ht, args, svc)
        ctx.events.append({"kind": "tool_call", "request": {"event": "http_tool", "tool": ht.name}, "response": call.trace()})
        if not call.ok:
            raise ToolError(f"{ht.display_label()} could not give an answer: {call.error}")
        return {"result": call.result, "status": call.status}

    return Tool(ht.name, ht.description, parameters_of(ht), handler, timeout_s=ht.timeout_s + 5.0, kind="http", label=ht.display_label())
