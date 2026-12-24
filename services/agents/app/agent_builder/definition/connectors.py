"""Web-service tools and agent-as-tool (Phase 4, package P4-6 b and c): the definition shapes (pure: no network, no database).

Both kinds are DATA stored inside the agent version (``http_tools`` and ``agent_tools``), like formula tools: versioned, diffed, rolled
back and gated by the evaluation. Neither can hold code: a web-service tool is a method, a URL template, an allow-list, a header and body
template with the declared inputs as the ONLY substitutions, a reference to a saved secret BY NAME, and a result mapping; an agent tool is
the slug of another published agent plus an input mapping.

Security rules that need no network are enforced here (host syntax, allow-list shape, forbidden headers, where placeholders may sit, caps).
The rules that need DNS (private / loopback / link-local / metadata addresses, rebinding) live in ``tools/netguard.py`` and run on every call.
"""
from __future__ import annotations

import re
import uuid
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.agent_builder.definition.formula import (
    IDENT_RE,
    RESERVED_NAMES,
    TOOL_NAME_RE,
    FormulaInput,
)

MAX_HTTP_TOOLS = 10
MAX_AGENT_TOOLS = 10
MAX_ALLOWED_HOSTS = 10
MAX_HEADERS = 10
MAX_RESULT_FIELDS = 12
MAX_URL_CHARS = 1000
MAX_BODY_CHARS = 8000
HTTP_METHODS = ("GET", "POST", "PUT", "PATCH")
# Hard ceilings: a definition may ask for less, never more.
MAX_TIMEOUT_S = 25.0
DEFAULT_TIMEOUT_S = 10.0
MAX_RESPONSE_BYTES = 1_000_000
DEFAULT_RESPONSE_BYTES = 100_000
MAX_CALLS_PER_RUN = 20
DEFAULT_CALLS_PER_RUN = 5
MAX_AGENT_DEPTH = 3  # platform ceiling for nested agent calls (root run = depth 0)
DEFAULT_AGENT_DEPTH = 2
MAX_AGENT_CALLS_PER_RUN = 10

PLACEHOLDER_RE = re.compile(r"\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}")
HEADER_NAME_RE = re.compile(r"^[A-Za-z][A-Za-z0-9-]{0,48}$")
# Headers a definition may not set: they carry credentials (use ``auth``), route the request, or let a request smuggle another one.
FORBIDDEN_HEADERS = frozenset({
    "authorization", "proxy-authorization", "cookie", "set-cookie", "host", "content-length", "transfer-encoding", "connection", "upgrade", "te",
    "trailer", "expect", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "x-original-url", "x-rewrite-url",
})
HOST_LABEL_RE = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
_DENY_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet", ".svc", ".cluster.local", ".test", ".invalid", ".example")
_DENY_HOSTS = frozenset({"localhost", "metadata", "metadata.google.internal", "instance-data", "kubernetes", "kubernetes.default"})


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ----------------------------------------------------------------------------------------------------------------------------- hosts
def host_problem(host: str, *, wildcard: bool = False) -> Optional[str]:
    """Why a host cannot be on an allow-list (plain language), or ``None``. Only DNS names: an IP address in ANY notation (``10.0.0.1``,
    ``2130706433``, ``0x7f.1``, ``[::1]``) is refused, as are single-label and internal-looking names. (What a name RESOLVES to is checked on
    every call by ``tools/netguard.py``; this is the part that needs no network.)"""
    h = host.strip().lower().rstrip(".")
    if not h:
        return "the host is empty"
    if wildcard and h.startswith("*."):
        h = h[2:]
        if h.count(".") < 1:
            return "a wildcard needs a full domain after '*.' (for example *.example.org), not a bare top-level domain"
    elif "*" in h:
        return "a wildcard is only allowed at the start, as '*.example.org'"
    if any(c in h for c in ":/@?#[]{} \t\r\n\\"):
        return "give only the host name (no scheme, port, path, user name or brackets)"
    labels = h.split(".")
    if len(labels) < 2:
        return "the host must be a full domain name such as api.example.org"
    if not all(HOST_LABEL_RE.match(x) for x in labels):
        return "the host may only contain letters, digits, '-' and '.' (international names: use the 'xn--' form)"
    if labels[-1].isdigit() or all(x.isdigit() or re.fullmatch(r"0x[0-9a-f]+", x) for x in labels):
        return "an IP address is not allowed; use the service's domain name"
    if h in _DENY_HOSTS or any(h.endswith(s) for s in _DENY_SUFFIXES):
        return "internal and local names are not allowed"
    return None


def split_url(template: str) -> tuple[str, str, str]:
    """``(scheme, authority, rest)`` of a URL template; raises ``ValueError`` (plain message) when it is not ``http(s)://host[:port]/...``."""
    m = re.match(r"^(https?)://([^/?#]*)(.*)$", template.strip(), re.IGNORECASE | re.DOTALL)
    if not m:
        raise ValueError("the address must start with https:// (or http:// when your administrator allows it)")
    return m.group(1).lower(), m.group(2), m.group(3)


def host_of(authority: str) -> tuple[str, Optional[int]]:
    """``(host, port)`` of the authority part. User-info (``user@host``) is refused: credentials go through ``auth``."""
    if "@" in authority:
        raise ValueError("the address must not contain a user name or password; use a saved secret")
    if "{" in authority or "}" in authority:
        raise ValueError("the host and port of the address must be written out; only the path and the query may contain {{input}} placeholders")
    host, sep, port = authority.rpartition(":") if authority.count(":") == 1 else (authority, "", "")
    if sep and not port.isdigit():
        raise ValueError("the port must be a number")
    return host.lower().rstrip("."), (int(port) if sep else None)


def host_allowed(host: str, allowed: list[str]) -> bool:
    h = host.strip().lower().rstrip(".")
    for a in allowed:
        a = a.strip().lower().rstrip(".")
        if a.startswith("*."):
            if h.endswith(a[1:]) and h != a[2:]:
                return True
        elif h == a:
            return True
    return False


# ----------------------------------------------------------------------------------------------------------------------- web service
class SecretRef(_Strict):
    """A saved secret, BY NAME: the connector (as named in the tenant's connector settings) and the field of its configuration that holds the
    secret. The value is read at call time, used once, and never stored in the definition, the prompt, the trace or an error message."""

    connector: str = Field(min_length=1, max_length=120)
    field: str = Field(min_length=1, max_length=60, pattern=r"^[A-Za-z][A-Za-z0-9_.-]*$")


class HttpAuth(_Strict):
    type: Literal["bearer", "header", "query"]
    secret: SecretRef
    name: Optional[str] = Field(None, max_length=48)  # header or query-parameter name (header / query types)

    @model_validator(mode="after")
    def _name(self) -> "HttpAuth":
        if self.type == "bearer":
            if self.name:
                raise ValueError("a bearer secret has no name: it is sent as 'Authorization: Bearer <secret>'")
        else:
            if not self.name or not HEADER_NAME_RE.match(self.name):
                raise ValueError(f"give the {'header' if self.type == 'header' else 'query parameter'} name that carries the secret (letters, digits, '-')")
            if self.type == "header" and self.name.lower() in FORBIDDEN_HEADERS:
                raise ValueError(f"the header {self.name!r} cannot carry a secret here; use 'bearer' for Authorization")
        return self


class HttpResultField(_Strict):
    """One field of the typed result: where to find it in the JSON response (``rates.EUR``, ``items.0.id``) and what type it must be."""

    name: str
    type: Literal["string", "number", "integer", "boolean"] = "string"
    path: str = Field(min_length=1, max_length=200)
    required: bool = True
    description: str = Field("", max_length=300)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not IDENT_RE.match(v) or v in RESERVED_NAMES:
            raise ValueError("a result name is lowercase letters, digits and '_' (starting with a letter), not a reserved word")
        return v

    @field_validator("path")
    @classmethod
    def _path(cls, v: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*", v):
            raise ValueError("a path is names or list positions joined by dots, for example rates.EUR or items.0.id")
        return v


def _toolname(v: str, others: frozenset[str]) -> str:
    from app.agent_builder.definition.schema import BUILTIN_TOOLS

    if not TOOL_NAME_RE.match(v):
        raise ValueError("a tool name is 2 to 40 characters: lowercase letters, digits and '_', starting with a letter")
    if v in BUILTIN_TOOLS or v in others:
        raise ValueError(f"{v!r} is the name of a built-in tool; choose another")
    return v


def placeholders(text: str) -> set[str]:
    return set(PLACEHOLDER_RE.findall(text))


def body_placeholders(body: Any) -> set[str]:
    if isinstance(body, str):
        return placeholders(body)
    if isinstance(body, list):
        return set().union(*(body_placeholders(x) for x in body)) if body else set()
    if isinstance(body, dict):
        out: set[str] = set()
        for k, v in body.items():
            out |= placeholders(str(k)) | body_placeholders(v)
        return out
    return set()


class HttpTool(_Strict):
    """A tool that calls ONE web service. The model supplies the declared inputs; everything else (host, method, headers, secret) is fixed here."""

    name: str
    description: str = Field(min_length=1, max_length=600)
    enabled: bool = True
    label: str = Field("", max_length=60)  # what the run record calls it in plain language ("exchange-rate service")
    inputs: list[FormulaInput] = Field(default_factory=list, max_length=12)
    method: Literal["GET", "POST", "PUT", "PATCH"] = "GET"
    url: str = Field(min_length=8, max_length=MAX_URL_CHARS)
    allowed_hosts: list[str] = Field(min_length=1, max_length=MAX_ALLOWED_HOSTS)
    headers: dict[str, str] = Field(default_factory=dict)
    body: Optional[Union[dict[str, Any], list[Any], str]] = None  # JSON template; strings may hold {{input}} placeholders
    auth: Optional[HttpAuth] = None
    timeout_s: float = Field(DEFAULT_TIMEOUT_S, ge=1, le=MAX_TIMEOUT_S)
    max_response_bytes: int = Field(DEFAULT_RESPONSE_BYTES, ge=1024, le=MAX_RESPONSE_BYTES)
    max_calls: int = Field(DEFAULT_CALLS_PER_RUN, ge=1, le=MAX_CALLS_PER_RUN)  # per run
    result: list[HttpResultField] = Field(min_length=1, max_length=MAX_RESULT_FIELDS)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _toolname(v, frozenset())

    @field_validator("allowed_hosts")
    @classmethod
    def _hosts(cls, v: list[str]) -> list[str]:
        out: list[str] = []
        for h in v:
            p = host_problem(h, wildcard=True)
            if p:
                raise ValueError(f"allowed host {h!r}: {p}")
            h = h.strip().lower().rstrip(".")
            if h not in out:
                out.append(h)
        return out

    @field_validator("headers")
    @classmethod
    def _headers(cls, v: dict[str, str]) -> dict[str, str]:
        if len(v) > MAX_HEADERS:
            raise ValueError(f"at most {MAX_HEADERS} headers")
        for k, val in v.items():
            if not HEADER_NAME_RE.match(k):
                raise ValueError(f"header name {k!r}: letters, digits and '-' only")
            if k.lower() in FORBIDDEN_HEADERS:
                raise ValueError(f"the header {k!r} cannot be set here" + ("; use the secret setting for credentials" if k.lower() in ("authorization", "cookie") else ""))
            if not isinstance(val, str) or len(val) > 300 or any(c in val for c in "\r\n\x00"):
                raise ValueError(f"header {k!r}: a short single-line text")
        return v

    @model_validator(mode="after")
    def _shape(self) -> "HttpTool":
        problems: list[str] = []
        if any(c in self.url for c in " \t\r\n\x00") or not self.url.isascii():
            problems.append("url: no spaces, line breaks or non-ASCII characters (write international host names in their 'xn--' form and encode other characters)")
        try:
            scheme, authority, rest = split_url(self.url)
            host, port = host_of(authority)
            p = host_problem(host)
            if p:
                problems.append(f"url: {p}")
            elif not host_allowed(host, self.allowed_hosts):
                problems.append(f"url: the host {host!r} is not in allowed_hosts")
            if port is not None and port not in (80, 443, 8080, 8443):
                problems.append("url: the port must be 80, 443, 8080 or 8443")
            if scheme == "http" and port == 443 or scheme == "https" and port in (80, 8080):
                problems.append("url: the port does not match the scheme")
        except ValueError as exc:
            problems.append(f"url: {exc}")
            rest = self.url
        names = {i.name for i in self.inputs}
        if len(names) != len(self.inputs):
            problems.append("two inputs have the same name")
        used = placeholders(rest) | set().union(*(placeholders(x) for x in self.headers.values())) if self.headers else placeholders(rest)
        used |= body_placeholders(self.body)
        unknown = sorted(used - names)
        if unknown:
            problems.append(f"{', '.join('{{' + u + '}}' for u in unknown)} is not one of the tool's inputs: only declared inputs can be used in the address, headers and body")
        if self.method == "GET" and self.body is not None:
            problems.append("a GET request has no body")
        if self.body is not None and len(str(self.body)) > MAX_BODY_CHARS:
            problems.append(f"body: at most {MAX_BODY_CHARS} characters")
        seen: set[str] = set()
        for r in self.result:
            if r.name in seen:
                problems.append(f"duplicate result name {r.name!r}")
            seen.add(r.name)
        if self.auth and self.auth.type == "query" and self.auth.name and re.search(rf"[?&]{re.escape(self.auth.name)}=", rest, re.IGNORECASE):
            problems.append("auth: the address already has a parameter with the secret's name")
        if problems:
            raise ValueError("; ".join(problems))
        return self

    def display_label(self) -> str:
        return (self.label or self.name.replace("_", " ")).strip()


# --------------------------------------------------------------------------------------------------------------------- agent as tool
class AgentTool(_Strict):
    """Another PUBLISHED agent of the same tenant, offered to the model as a function. ``input_map`` says which of the child's input fields
    each value goes to (default: the same names); a value is a literal or ``{{input}}``."""

    name: str
    description: str = Field(min_length=1, max_length=600)
    enabled: bool = True
    label: str = Field("", max_length=60)
    agent: str  # slug of the agent to ask
    inputs: list[FormulaInput] = Field(default_factory=list, max_length=12)
    input_map: Optional[dict[str, str]] = None
    pass_documents: bool = False  # hand the parent's prepared documents to the child
    return_fields: Optional[list[str]] = Field(None, max_length=30)  # top-level output fields to give back; None = the whole output
    max_depth: int = Field(DEFAULT_AGENT_DEPTH, ge=1, le=MAX_AGENT_DEPTH)  # how deep a chain of agent calls may go (root run = 0)
    timeout_s: float = Field(120, ge=5, le=300)
    max_calls: int = Field(3, ge=1, le=MAX_AGENT_CALLS_PER_RUN)  # per run

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _toolname(v, frozenset())

    @field_validator("agent")
    @classmethod
    def _agent(cls, v: str) -> str:
        from app.agent_builder.definition.schema import SLUG_RE

        if not SLUG_RE.match(v):
            raise ValueError("the agent is given by its slug: lowercase letters, digits and '-'")
        return v

    @model_validator(mode="after")
    def _shape(self) -> "AgentTool":
        problems: list[str] = []
        names = {i.name for i in self.inputs}
        if len(names) != len(self.inputs):
            problems.append("two inputs have the same name")
        for k, v in (self.input_map or {}).items():
            if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*", k) or k == "documents":
                problems.append(f"input_map: {k!r} is not a valid input field of the other agent")
            bad = sorted(placeholders(v) - names)
            if bad:
                problems.append(f"input_map[{k}]: {', '.join('{{' + b + '}}' for b in bad)} is not one of the tool's inputs")
        if self.input_map is not None and len(self.input_map) > 30:
            problems.append("input_map: at most 30 fields")
        if problems:
            raise ValueError("; ".join(problems))
        return self

    def display_label(self) -> str:
        return (self.label or self.agent.replace("-", " ")).strip()


def parse_http_tool(raw: Any) -> HttpTool:
    return raw if isinstance(raw, HttpTool) else HttpTool.model_validate(raw)


def parse_agent_tool(raw: Any) -> AgentTool:
    return raw if isinstance(raw, AgentTool) else AgentTool.model_validate(raw)


# ------------------------------------------------------------------------------------------------------------- connected-system tools
# A connected-system tool lets the agent READ one kind of record from a system the tenant connected (QuickBooks first). It is not a function
# of its own for the model: it points one of the agent's masters (``records``) at the connection, so the model keeps using ``find_record``
# with the same instructions and checks, and the API answers in standard field names (``/api/connector/{id}/records/lookup``). Read only:
# nothing is ever added to or changed in the connected system.

MAX_CONNECTOR_TOOLS = 5


class ConnectorAction(BaseModel):
    """What a connected-system tool may do: the API's record entity it reads and the only fields it may be searched by."""

    model_config = ConfigDict(frozen=True)

    label: str
    entity: str
    key_fields: tuple[str, ...]
    # The masters this action can fill: "Find purchase order" reads purchase orders, so only the PO master. Empty = any master.
    masters: tuple[str, ...] = ()

    def fits(self, master: str) -> bool:
        return not self.masters or (master or "").strip().lower() in self.masters


CONNECTOR_ACTIONS: dict[str, ConnectorAction] = {
    "find_purchase_order": ConnectorAction(
        label="Find purchase order", entity="purchase_order", key_fields=("PO Number",), masters=("po_master",),
    ),
    # A vendor by its name (as printed on the invoice) or its vendor code (QuickBooks: the vendor's Id, the code a PO gives;
    # Xero: the contact's Account Number).
    "find_vendor": ConnectorAction(
        label="Find vendor", entity="vendor", key_fields=("Vendor Name", "Vendor Code"), masters=("vendor_master",),
    ),
}

# The systems (the API's connector ProviderCode) and the actions each supplies today. A system appears here only when the API has its
# record provider (services/api/.../Services/RecordSources/).
CONNECTED_SYSTEMS: dict[str, tuple[str, frozenset[str]]] = {
    "QUICKBOOKS": ("QuickBooks", frozenset({"find_purchase_order", "find_vendor"})),
    "XERO": ("Xero", frozenset({"find_purchase_order", "find_vendor"})),
}


class ConnectorTool(_Strict):
    """``name`` names the tool in the definition and the run record; ``master`` is the entry of ``records`` it fills; ``connection_id`` is the
    tenant's connection (empty until one is chosen: then the master keeps its own form or table)."""

    name: str
    label: str = Field("", max_length=60)
    enabled: bool = True
    system: str
    action: str
    master: str
    connection_id: Optional[str] = None

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _toolname(v, frozenset())

    @field_validator("system")
    @classmethod
    def _system(cls, v: str) -> str:
        code = (v or "").strip().upper()
        if code not in CONNECTED_SYSTEMS:
            raise ValueError(f"system must be one of {sorted(CONNECTED_SYSTEMS)}")
        return code

    @field_validator("connection_id")
    @classmethod
    def _connection(cls, v: Optional[str]) -> Optional[str]:
        text = (v or "").strip()
        if not text:
            return None
        try:
            return str(uuid.UUID(text))
        except ValueError:
            raise ValueError("connection_id must be the id (a GUID) of one of the tenant's connections") from None

    @model_validator(mode="after")
    def _shape(self) -> "ConnectorTool":
        name, actions = CONNECTED_SYSTEMS[self.system]
        if self.action not in actions:
            raise ValueError(f"{name} supplies only: {sorted(actions)}")
        return self

    @property
    def spec(self) -> ConnectorAction:
        return CONNECTOR_ACTIONS[self.action]

    @property
    def system_name(self) -> str:
        return CONNECTED_SYSTEMS[self.system][0]


def parse_connector_tool(raw: Any) -> ConnectorTool:
    return raw if isinstance(raw, ConnectorTool) else ConnectorTool.model_validate(raw)
