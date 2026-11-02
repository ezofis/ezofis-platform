"""The agents' API calls and the shared service-route contract must agree, in both directions.

The contract (contracts/service-routes.json) is what the API allows a service token to call. If the agents start
calling a route that is not listed, this fails here in CI, not in production after enforcement is on. If the
agents stop calling a route, its contract entry is stale and should be removed (least privilege).

The check reads the agents' source with `ast`: string constants that look like API paths, and f-strings built on
the API base (`f"{self._base()}/workflows/{id}"`). A call built any other way would not be seen; the API's Log mode
(warnings for out-of-scope calls) is the runtime backstop for that.
"""
from __future__ import annotations

import ast
import json
import os
import re
from pathlib import Path

import pytest

AGENTS = Path(__file__).resolve().parents[1]
CONTRACT = Path(__file__).resolve().parents[3] / "contracts" / "service-routes.json"
SOURCES = [
    AGENTS / "app" / "integrations" / "ezofis_client.py",
    AGENTS / "app" / "tools" / "file_fetcher.py",
    AGENTS / "app" / "tools" / "progress_reporter.py",
]
# Anonymous endpoints used before a token exists (the deprecated login path). Not covered by service tokens.
NOT_SERVICE_ROUTES = ("/auth/",)
_PATH = re.compile(r"^/[A-Za-z][A-Za-z0-9_\-/{}.]*$")
_BASE_NAMES = ("self._base()", "base")


def _document():
    if not CONTRACT.exists():
        if os.environ.get("CI"):
            pytest.fail(f"{CONTRACT} is missing in CI")
        pytest.skip("contracts/service-routes.json not found (only the agents folder is present)")
    return json.loads(CONTRACT.read_text())


def _contract():
    """Every route the agents are known to call: service-token routes plus user-only ones (run as the user)."""
    doc = _document()
    return list(doc["routes"]) + list(doc.get("user_only_routes", []))


def _segments(path: str) -> list[str]:
    return [s for s in path.strip("/").split("/")]


def _allowed(contract_routes, method_agnostic_path: str) -> bool:
    parts = _segments(method_agnostic_path)
    for route in contract_routes:
        want = route["path"].split("/")
        if len(want) == len(parts) and all(
            w == "{id}" and p != "" or w.lower() == p.lower() for w, p in zip(want, parts)
        ):
            return True
    return False


def _docstring_nodes(tree: ast.AST) -> set[int]:
    skip: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if body and isinstance(body[0], ast.Expr) and isinstance(getattr(body[0], "value", None), ast.Constant):
                skip.add(id(body[0].value))
    return skip


def extract_api_paths(source: str) -> set[str]:
    """Path templates for the API, with every {expression} turned into {id}."""
    tree = ast.parse(source)
    docstrings = _docstring_nodes(tree)
    found: set[str] = set()
    # The text pieces inside an f-string are not routes on their own; the f-string as a whole is.
    fstring_parts = {
        id(part) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for part in ast.walk(node)
        if part is not node and isinstance(part, ast.Constant)
    }

    def add(template: str) -> None:
        template = template.split("?", 1)[0].rstrip("/")
        if template and _PATH.match(template) and template != "/" and not template.startswith(NOT_SERVICE_ROUTES):
            found.add(template)

    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings | fstring_parts:
            add(node.value)
        elif isinstance(node, ast.JoinedStr):
            parts: list[str] = []
            for i, value in enumerate(node.values):
                if isinstance(value, ast.Constant):
                    parts.append(str(value.value))
                elif i == 0 and ast.unparse(value.value) in _BASE_NAMES:
                    continue                      # the API base prefix, e.g. f"{self._base()}/workflows/..."
                else:
                    parts.append("{id}")
            add("".join(parts))
    return found


def test_the_extractor_finds_the_calls_it_should():
    """Guard the guard: if the extractor stops seeing the agents' calls, the checks below prove nothing."""
    seen: set[str] = set()
    for source in SOURCES:
        seen |= extract_api_paths(source.read_text())
    lowered = {p.lower() for p in seen}

    assert len(seen) >= 30, f"only {len(seen)} routes found"
    for expected in (
        "/workflows/{id}/instances/{id}/ap-agent/progress",   # f-string with calls like quote(...) inside
        "/uploadandindex/files/by-path",
        "/billing/credits/update",
        "/masters/po",
        "/users",
    ):
        assert expected in lowered, f"{expected} not extracted"
    assert not any(p.startswith("/auth/") for p in seen)


def test_every_route_the_agents_call_is_in_the_contract():
    contract = _contract()
    missing: list[str] = []
    for source in SOURCES:
        for path in sorted(extract_api_paths(source.read_text())):
            if not _allowed(contract, path):
                missing.append(f"{path}   ({source.name})")

    assert not missing, (
        "The agents call API routes that service tokens are not allowed to call. Add them to "
        "contracts/service-routes.json (then run scripts/sync-contracts.sh), or stop calling them:\n  "
        + "\n  ".join(missing)
    )


def test_every_route_in_the_contract_is_still_used_by_the_agents():
    contract = _contract()
    used = set()
    for source in SOURCES:
        used |= {p.lower() for p in extract_api_paths(source.read_text())}

    stale = []
    for route in contract:
        want = route["path"].lower().split("/")
        if not any(
            len(want) == len(_segments(u)) and all(w == "{id}" or w == s for w, s in zip(want, _segments(u)))
            or len(want) == len(_segments(u)) and all(w == "{id}" or s == "{id}" or w == s for w, s in zip(want, _segments(u)))
            for u in used
        ):
            stale.append(route["path"])

    assert not stale, "Contract routes the agents no longer call (remove them, least privilege):\n  " + "\n  ".join(stale)


def test_user_only_routes_are_never_also_service_routes():
    doc = _document()
    service = {(m.upper(), r["path"].lower()) for r in doc["routes"] for m in r["methods"]}
    overlap = [
        f"{m.upper()} {r['path']}" for r in doc.get("user_only_routes", []) for m in r["methods"]
        if (m.upper(), r["path"].lower()) in service
    ]
    assert not overlap, f"user-only routes must not be granted to service tokens: {overlap}"


def test_the_matcher_agrees_with_the_api_on_edge_cases():
    contract = [{"methods": ["GET"], "path": "workflows/{id}/instances"}]
    assert _allowed(contract, "/Workflows/abc/Instances")
    assert not _allowed(contract, "/workflows//instances")        # {id} needs a segment
    assert not _allowed(contract, "/workflows/abc/instances/x")   # exact length
    assert not _allowed(contract, "/workflows/abc")

_HTTP_METHODS = {"get", "post", "put", "patch", "delete"}
_CLIENT_NAMES = {"client"}   # the httpx client variable in these files; dict.get() etc. use other names


def _calls(source: str):
    """Per function: the HTTP methods called on the client, and the API path templates mentioned."""
    tree = ast.parse(source)
    result = []
    for func in ast.walk(tree):
        if not isinstance(func, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        methods = {
            n.func.attr.upper()
            for n in ast.walk(func)
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in _HTTP_METHODS
            and isinstance(n.func.value, ast.Name) and n.func.value.id in _CLIENT_NAMES
        }
        paths = extract_api_paths(ast.unparse(func))
        if methods:
            result.append((func.name, methods, paths))
    return result


def _methods_for(contract_routes, path: str) -> set[str]:
    parts = _segments(path)
    out: set[str] = set()
    for route in contract_routes:
        want = route["path"].split("/")
        if len(want) == len(parts) and all(w == "{id}" and p != "" or w.lower() == p.lower() for w, p in zip(want, parts)):
            out |= {m.upper() for m in route["methods"]}
    return out


def test_the_agents_only_use_http_methods_the_contract_grants_somewhere():
    """A new DELETE (or any method no route allows) anywhere in the agents' API code fails here."""
    contract = _contract()
    granted = {m.upper() for r in contract for m in r["methods"]}
    used: dict[str, set[str]] = {}
    for source in SOURCES:
        for name, methods, _paths in _calls(source.read_text()):
            used[f"{source.name}:{name}"] = methods

    ungranted = {f: sorted(m - granted) for f, m in used.items() if m - granted}
    assert used, "no HTTP calls found: the extractor is broken"
    assert not ungranted, f"HTTP methods no contract route allows: {ungranted}"


def test_each_function_uses_only_methods_allowed_on_the_routes_it_names():
    """Where a function names its routes itself, each method it calls must be allowed on at least one of them."""
    contract = _contract()
    problems = []
    checked = 0
    for source in SOURCES:
        for name, methods, paths in _calls(source.read_text()):
            if not paths:
                continue     # the path is passed in from a caller (shared helpers); covered by the route check
            checked += 1
            allowed = set().union(*(_methods_for(contract, p) for p in paths))
            bad = methods - allowed
            if bad:
                problems.append(f"{source.name}:{name} calls {sorted(bad)} but its routes {sorted(paths)} allow {sorted(allowed)}")

    assert checked >= 10, f"only {checked} functions checked: the extractor is broken"
    assert not problems, "\n".join(problems)
