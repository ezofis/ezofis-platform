"""Web-service and agent tool routes (Phase 4, package P4-6 b and c; contract: contracts/agent-builder/tools-api.md).

Same trust model and shape as the formula tool routes (``formula_api.py``): every tool is saved INSIDE the agent version (``http_tools`` and
``agent_tools`` of the definition), so it is versioned, diffed, rolled back and gated by the evaluation. Under
``/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft`` (reading and testing need ``edit``, saving and deleting ``edit``, the tenant
switches ``manage``):

    PUT    .../tools/http/{name}      create or replace one web-service tool   (ETag required; body {tool, required?, etag?, note?})
    DELETE .../tools/http/{name}      delete one                               (ETag in If-Match or ?etag=)
    POST   .../tools/http/test        validate + preview the request; ``live: true`` calls the REAL endpoint when the tenant's administrator allowed it
    PUT    .../tools/agent/{name}     create or replace one agent tool
    DELETE .../tools/agent/{name}
    POST   .../tools/agent/test       validate + preview the mapped inputs; ``run: true`` really asks the other agent (it uses model tokens)
    PUT    .../tools/connected/{name} create or replace one connected-system tool (QuickBooks: find a purchase order; ``connector_tools``)
    DELETE .../tools/connected/{name}
    POST   .../tools/connected/test   validate; with ``value`` look one record up through the connection (read only, no model tokens)
    GET    .../tools/settings         the tenant's switches for web-service tools
    PUT    .../tools/settings         change them (``manage``): allow_insecure_http, live_test_enabled

A save validates the shape (definition models), then the tenant's data (secret exists, other agent published, no cycle), answers 422
``invalid`` with path-qualified issues and stores nothing when something is wrong.
"""
from __future__ import annotations

import copy
import json
import logging
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, ValidationError

from app.agent_builder.api import _body, get_actor, get_repo
from app.agent_builder.api_common import ENDPOINT_ROUTES, Actor
from app.agent_builder.definition.connectors import (
    DEFAULT_AGENT_DEPTH,
    HTTP_METHODS,
    MAX_AGENT_CALLS_PER_RUN,
    MAX_AGENT_DEPTH,
    MAX_AGENT_TOOLS,
    MAX_ALLOWED_HOSTS,
    MAX_CALLS_PER_RUN,
    MAX_CONNECTOR_TOOLS,
    MAX_HTTP_TOOLS,
    MAX_RESPONSE_BYTES,
    MAX_TIMEOUT_S,
    CONNECTED_SYSTEMS,
    CONNECTOR_ACTIONS,
    AgentTool,
    ConnectorTool,
    HttpTool,
)
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-tools"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES.update({
    "http_tool_put": "draft_write", "http_tool_delete": "draft_write", "http_tool_test": "draft_read",
    "agent_tool_put": "draft_write", "agent_tool_delete": "draft_write", "agent_tool_test": "draft_read",
    "tool_settings_get": "draft_read", "tool_settings_put": "draft_settings_write",
    "connected_tool_put": "draft_write", "connected_tool_delete": "draft_write", "connected_tool_test": "draft_read",
})
SETTING_INSECURE = "http_allow_insecure"
SETTING_LIVE_TEST = "http_live_test"

# kind -> (definition key, save section, model, noun for the audit note)
KINDS = {"http": ("http_tools", "http_tools", HttpTool, "web-service tool"), "agent": ("agent_tools", "agent_tools", AgentTool, "agent tool"),
         "connected": ("connector_tools", "connector_tools", ConnectorTool, "connected-system tool")}
# What the connected-system tester shows of a record: the fields a PO match reads, never the whole record.
TEST_FIELDS = ("PO Number", "Supplier", "Vendor Name", "Vendor Code", "Tax ID", "Address", "Email", "PO Date", "PO Amount", "Currency", "PO Status",
               "Status")


class ToolPutBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    required: Optional[bool] = None
    note: Optional[str] = None
    etag: Optional[str] = None


class HttpTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    inputs: Optional[dict[str, Any]] = None
    live: bool = False


class AgentTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    inputs: Optional[dict[str, Any]] = None
    run: bool = False


class ConnectedTestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: dict[str, Any]
    value: Optional[str] = None


class SettingsBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    allow_insecure_http: Optional[bool] = None
    live_test_enabled: Optional[bool] = None


# ------------------------------------------------------------------------------------------------------------------------- helpers
async def _head(repo: Any, slug: str) -> tuple[dict[str, Any], dict[str, Any]]:
    from app.agent_builder.checks_api import _head as head

    return await head(repo, slug)


def _issues(exc: ValidationError) -> list[dict[str, str]]:
    from app.agent_builder.formula_tester import parse_issues

    return parse_issues(exc)


def _view(tool: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {**tool, "required": tool["name"] in required}


def _etag_ok(head: dict[str, Any], expected: str) -> None:
    from app.agent_builder.formula_api import _etag_ok as ok

    ok(head, expected)


async def tenant_settings(repo: Any) -> dict[str, Any]:
    from app.agent_builder.store.draft_repo import DraftRepository

    d = DraftRepository(repo)
    return {"allow_insecure_http": bool(await d.get_setting(SETTING_INSECURE)), "live_test_enabled": bool(await d.get_setting(SETTING_LIVE_TEST))}


def tool_services(request: Request, repo: Any) -> Any:
    """Services for the testers (the same pieces a run uses). ``app.state.agent_builder_tool_services_factory(request, repo)`` replaces them (tests)."""
    override = getattr(request.app.state, "agent_builder_tool_services_factory", None)
    if override is not None:
        return override(request, repo)
    from app.agent_builder.runner.engine import _default_transport, _load_policy, _secret_store_for
    from app.agent_builder.tools.services import ToolServices

    records = None
    if getattr(request.app.state, "ezofis_client", None) is not None:
        from app.agent_builder.connected import ezofis_connector_records

        records = ezofis_connector_records(request.app.state.ezofis_client)
    return ToolServices(transport=_default_transport(), secrets=_secret_store_for(repo), policy_loader=lambda: _load_policy(repo), tenant_id=getattr(repo, "tenant_id", None),
                        connector_records=records)


async def registry_extras(request: Request, repo: Any, agent: dict[str, Any], d: Any) -> dict[str, Any]:
    """What ``GET .../draft/tools`` adds for the two kinds: the tools, and the editor's pickers (connectors, other agents, limits, switches)."""
    raw = d.to_dict()
    services = tool_services(request, repo)
    store = getattr(services, "secrets", None)
    connectors: list[dict[str, Any]] = []
    if store is not None and hasattr(store, "list_connectors"):
        connectors = await store.list_connectors()
    try:
        from app.agent_builder.store.workflow_copy_repo import copy_agent_ids_of

        copies = await copy_agent_ids_of(repo)
        agents = [{"slug": a["slug"], "name": a.get("name") or a["slug"], "published": bool(a.get("current_version_id"))}
                  for a in await repo.list_agents()
                  if a["slug"] != d.agent and a.get("status", "active") != "archived" and str(a["id"]) not in copies]
    except Exception:  # noqa: BLE001 - a picker hint; never fail the view for it
        logger.warning("tool_agents_help_failed")
        agents = []
    connections: list[dict[str, Any]] = []
    if store is not None and hasattr(store, "list_connections"):
        try:
            connections = await store.list_connections(sorted(CONNECTED_SYSTEMS))
        except Exception:  # noqa: BLE001 - a picker hint; never fail the view for it (saving checks the connection again)
            logger.warning("tool_connections_help_failed")
    return {
        "http": [_view(t, d.required_tools) for t in raw.get("http_tools") or []],
        "agent": [_view(t, d.required_tools) for t in raw.get("agent_tools") or []],
        "connected": raw.get("connector_tools") or [],
        "settings": await tenant_settings(repo),
        "editor_connectors": {"methods": list(HTTP_METHODS), "auth_types": ["bearer", "header", "query"], "connectors": connectors, "agents": agents,
                              "systems": connected_systems(), "connections": connections,
                              "masters": [{"name": r.name, "description": r.description} for r in d.records or []],
                              "limits": {"http_tools": MAX_HTTP_TOOLS, "agent_tools": MAX_AGENT_TOOLS, "connector_tools": MAX_CONNECTOR_TOOLS,
                                         "allowed_hosts": MAX_ALLOWED_HOSTS, "timeout_s": MAX_TIMEOUT_S,
                                         "response_bytes": MAX_RESPONSE_BYTES, "http_calls_per_run": MAX_CALLS_PER_RUN, "agent_depth": MAX_AGENT_DEPTH,
                                         "agent_depth_default": DEFAULT_AGENT_DEPTH, "agent_calls_per_run": MAX_AGENT_CALLS_PER_RUN}},
    }


def connected_systems() -> list[dict[str, Any]]:
    """The systems a connected-system tool can read and what each can do, for the editor's cards."""
    return [{"code": code, "name": name, "actions": [{"action": a, "label": CONNECTOR_ACTIONS[a].label, "entity": CONNECTOR_ACTIONS[a].entity,
                                                       "key_fields": list(CONNECTOR_ACTIONS[a].key_fields),
                                                       "masters": list(CONNECTOR_ACTIONS[a].masters)} for a in sorted(actions)]}
            for code, (name, actions) in sorted(CONNECTED_SYSTEMS.items())]


async def _put(kind: str, name: str, request: Request, actor: Actor, repo: Any, tenant_id: str, slug: str) -> dict[str, Any]:
    from app.agent_builder.draft_api import _etag_from, _issue, _note, _refuse, build_candidate, commit_candidate

    key, section, model, noun = KINDS[kind]
    body = await _body(request, ToolPutBody)
    expected = _etag_from(request, body.etag)
    note = _note(body.note)
    agent, head = await _head(repo, slug)
    _etag_ok(head, expected)
    try:
        model.model_validate(body.tool)
    except ValidationError as exc:  # shape first, with the tool's own paths (the whole-definition check below reports the same under another prefix)
        raise _refuse(422, "invalid", issues=_issues(exc)[:30]) from None
    if kind == "connected":
        # Saving only: a definition saved before this check still loads (the editor then asks to pick a master that fits).
        spec = CONNECTOR_ACTIONS.get(str(body.tool.get("action") or ""))
        master = str(body.tool.get("master") or "")
        if spec is not None and not spec.fits(master):
            raise _refuse(422, "invalid", issues=[_issue(
                "tool.master", f"'{spec.label}' can only fill {' or '.join(spec.masters)}, not {master!r}")])
    new_name = body.tool.get("name") if isinstance(body.tool.get("name"), str) else name
    tools = copy.deepcopy(head["definition"].get(key) or [])
    idx = next((i for i, t in enumerate(tools) if t.get("name") == name), None)
    if new_name != name and any(t.get("name") == new_name for t in tools):
        raise _refuse(422, "invalid", issues=[_issue("tool.name", f"there is already a {noun} named {new_name!r}")])
    if idx is None:
        tools.append(body.tool)
    else:
        tools[idx] = body.tool
    raw = copy.deepcopy(head["definition"])
    required = [new_name if r == name and new_name != name else r for r in raw.get("required_tools", [])]
    if body.required is not None:
        required = [r for r in required if r != new_name] + ([new_name] if body.required else [])
    if kind != "connected":  # a connected-system tool is not a function of the model: it cannot be required
        raw["required_tools"] = required
    candidate = build_candidate(raw, section, tools)
    out = await commit_candidate(repo, agent, candidate, section=section, expected=expected, note=note, actor=actor, tenant_id=tenant_id, slug=slug,
                                 default_note=f"{'Added' if idx is None else 'Edited'} {noun} {new_name}", secrets=getattr(tool_services(request, repo), "secrets", None))
    out["tool"] = next((t for t in candidate.get(key) or [] if t["name"] == new_name), None)
    return out


async def _delete(kind: str, name: str, request: Request, etag: Optional[str], actor: Actor, repo: Any, tenant_id: str, slug: str) -> dict[str, Any]:
    from app.agent_builder.draft_api import _etag_from, build_candidate, commit_candidate

    key, section, _model, noun = KINDS[kind]
    expected = _etag_from(request, etag)
    agent, head = await _head(repo, slug)
    _etag_ok(head, expected)
    tools = copy.deepcopy(head["definition"].get(key) or [])
    if not any(t.get("name") == name for t in tools):
        raise HTTPException(status_code=404, detail="Tool not found.")
    candidate = build_candidate(head["definition"], section, [t for t in tools if t.get("name") != name])
    return await commit_candidate(repo, agent, candidate, section=section, expected=expected, note=None, actor=actor, tenant_id=tenant_id, slug=slug,
                                  default_note=f"Deleted {noun} {name}")


# ------------------------------------------------------------------------------------------------------------------------- routes
@router.put("/tenants/{tenant_id}/agents/{slug}/draft/tools/http/{name}")
async def http_tool_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _put("http", name, request, actor, repo, tenant_id, slug)


@router.delete("/tenants/{tenant_id}/agents/{slug}/draft/tools/http/{name}")
async def http_tool_delete(tenant_id: str, slug: str, name: str, request: Request, etag: Optional[str] = Query(None), actor: Actor = Depends(get_actor),
                           repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _delete("http", name, request, etag, actor, repo, tenant_id, slug)


@router.put("/tenants/{tenant_id}/agents/{slug}/draft/tools/agent/{name}")
async def agent_tool_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _put("agent", name, request, actor, repo, tenant_id, slug)


@router.delete("/tenants/{tenant_id}/agents/{slug}/draft/tools/agent/{name}")
async def agent_tool_delete(tenant_id: str, slug: str, name: str, request: Request, etag: Optional[str] = Query(None), actor: Actor = Depends(get_actor),
                            repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _delete("agent", name, request, etag, actor, repo, tenant_id, slug)


async def _candidate_with(head: dict[str, Any], key: str, tool: dict[str, Any]) -> tuple[Any, list[dict[str, str]]]:
    """The head definition with ``tool`` put in (replacing a tool of the same name), loaded: -> (definition or None, issues)."""
    from app.agent_builder.definition import DefinitionError, definition_from_dict

    raw = copy.deepcopy({k: v for k, v in head["definition"].items() if k != "version"})
    tools = [t for t in raw.get(key) or [] if t.get("name") != tool.get("name")]
    raw[key] = [*tools, tool]
    try:
        return definition_from_dict(raw), []
    except DefinitionError as exc:
        return None, [{"path": i.path, "message": i.message[:400]} for i in exc.issues[:30]]


def preview_http(tool: HttpTool, inputs: dict[str, Any]) -> dict[str, Any]:
    """The request this tool would make for these inputs, with no secret and no network: method, address, headers, body, where the secret goes."""
    from app.agent_builder.tools.custom import _input_values
    from app.agent_builder.tools.http import build_target, render_json, render_text
    from app.agent_builder.tools.base import ToolError

    try:
        values = _input_values(tool, inputs)
        t = build_target(tool, values)
        out: dict[str, Any] = {"method": tool.method, "url": f"{t.scheme}://{t.host}{'' if t.port in (80, 443) else ':' + str(t.port)}{t.path_query}",
                               "headers": {k: render_text(v, values, encode=False) for k, v in tool.headers.items()},
                               "body": render_json(tool.body, values) if tool.body is not None else None}
    except ToolError as exc:
        return {"error": str(exc)}
    if tool.auth is not None:
        a = tool.auth
        out["secret"] = {"connector": a.secret.connector, "field": a.secret.field,
                         "sent_as": "Authorization: Bearer ..." if a.type == "bearer" else (f"header {a.name}" if a.type == "header" else f"query parameter {a.name}")}
    return out


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/tools/http/test")
async def http_tool_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Always 200 for a bad tool or bad inputs. Without ``inputs`` it only validates. With ``inputs`` it shows the request that would be made.
    With ``live: true`` it calls the REAL endpoint, only when the tenant's administrator switched live testing on; there is no offline answer to give
    for a web service, so the button is the only way to see a real result."""
    from app.agent_builder.tools.connector_checks import check_connector_tools
    from app.agent_builder.tools.http import call_http

    body = await _body(request, HttpTestBody)
    agent, head = await _head(repo, slug)
    try:
        tool = HttpTool.model_validate(body.tool)
    except ValidationError as exc:
        issues = _issues(exc)
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    d, issues = await _candidate_with(head, "http_tools", tool.model_dump(mode="json", exclude_none=True))
    if d is not None:
        issues = [{"path": i.path, "message": i.message} for i in await check_connector_tools(repo, d, getattr(tool_services(request, repo), "secrets", None))
                  if i.path.startswith(f"http_tools[{tool.name}]")]
    if issues:
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    settings = await tenant_settings(repo)
    out: dict[str, Any] = {"valid": True, "ran": False, "issues": [], "live_test_enabled": settings["live_test_enabled"]}
    if body.inputs is None:
        return out
    out["preview"] = preview_http(tool, body.inputs)
    if "error" in out["preview"]:
        return {**out, "ok": False, "error": out["preview"]["error"]}
    if not body.live:
        return out
    if not settings["live_test_enabled"]:
        return {**out, "ok": False, "blocked": "live_test_disabled",
                "error": "Live testing is switched off for this account. An administrator can allow it in the tool settings; until then you can check the request above."}
    svc = tool_services(request, repo)
    call = await call_http(tool, body.inputs, svc, count=False)
    return {**out, "ran": True, "ok": call.ok, "result": call.result, "error": call.error, "status": call.status, "ms": call.ms,
            "explanation": [f"Called {tool.display_label()}: " + (f"answered with status {call.status}" if call.status else "no answer") + (f" ({call.error})" if call.error else "")]}


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/tools/agent/test")
async def agent_tool_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Always 200 for a bad tool or bad inputs. Shows what the other agent would receive; ``run: true`` really asks it (through the same code a run
    uses), which takes model tokens."""
    from app.agent_builder.api import build_runner
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.tools.agent import build_agent_tool, child_inputs
    from app.agent_builder.tools.base import ToolContext, ToolError, ToolRegistry
    from app.agent_builder.tools.connector_checks import check_connector_tools
    from app.agent_builder.tools.custom import _input_values
    from app.agent_builder.tools.services import Lineage, ToolServices

    body = await _body(request, AgentTestBody)
    agent, head = await _head(repo, slug)
    try:
        tool = AgentTool.model_validate(body.tool)
    except ValidationError as exc:
        issues = _issues(exc)
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    d, issues = await _candidate_with(head, "agent_tools", tool.model_dump(mode="json", exclude_none=True))
    if d is not None:
        issues = [{"path": i.path, "message": i.message} for i in await check_connector_tools(repo, d) if i.path.startswith(f"agent_tools[{tool.name}]") or i.path == "agent_tools"]
    if issues:
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    if body.inputs is None:
        return {"valid": True, "ran": False, "issues": []}
    try:
        preview = {"agent": tool.agent, "inputs": child_inputs(tool, _input_values(tool, body.inputs), {})}
    except ToolError as exc:
        return {"valid": True, "ran": False, "ok": False, "issues": [], "error": str(exc)}
    out: dict[str, Any] = {"valid": True, "ran": False, "issues": [], "preview": preview}
    if not body.run:
        return out
    parent = definition_from_dict(head["definition"])
    services = ToolServices(runner=build_runner(request, repo), lineage=Lineage(0, (parent.agent,)), tenant_id=getattr(repo, "tenant_id", None),
                            usage={"in": 0, "out": 0, "cached": 0})
    ctx = ToolContext(repo=repo, agent_id=str(agent["id"]), definition=parent, inputs={}, services=services)
    res = await ToolRegistry([build_agent_tool(tool)]).execute(tool.name, json.dumps(body.inputs, default=str), ctx)
    child = next((e["response"] for e in ctx.events if (e.get("request") or {}).get("event") == "agent_tool"), {})
    return {**out, "ran": True, "ok": res.ok, "result": res.content.get("result") if res.ok else None, "error": None if res.ok else res.error, "ms": res.ms,
            "tokens": {"in": services.usage["in"], "out": services.usage["out"]}, "child_status": child.get("child_status"),
            "explanation": [f"Asked the {tool.display_label()} agent: " + ("it answered" if res.ok else "it could not answer")]}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/tools/settings")
async def tool_settings_get(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    await _head(repo, slug)
    return await tenant_settings(repo)


@router.put("/tenants/{tenant_id}/agents/{slug}/draft/tools/settings")
async def tool_settings_put(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Tenant administrator switches for web-service tools: allow plain http, allow the Test button to call the real endpoint. Needs ``manage``."""
    from app.agent_builder.store.draft_repo import DraftRepository

    body = await _body(request, SettingsBody)
    agent, _head_row = await _head(repo, slug)
    d = DraftRepository(repo)
    for key, val in ((SETTING_INSECURE, body.allow_insecure_http), (SETTING_LIVE_TEST, body.live_test_enabled)):
        if val is not None:
            await d.set_setting(str(agent["id"]), key, bool(val), actor=actor.id, actor_role=actor.role)
    logger.info("agent_tool_settings_set", extra={"tenant_id": tenant_id, "agent": slug, "actor": actor.id, "actor_role": actor.role,
                                                  "allow_insecure_http": body.allow_insecure_http, "live_test_enabled": body.live_test_enabled})
    return await tenant_settings(repo)


# ------------------------------------------------------------------------------------------------------------- connected-system tools
@router.put("/tenants/{tenant_id}/agents/{slug}/draft/tools/connected/{name}")
async def connected_tool_put(tenant_id: str, slug: str, name: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _put("connected", name, request, actor, repo, tenant_id, slug)


@router.delete("/tenants/{tenant_id}/agents/{slug}/draft/tools/connected/{name}")
async def connected_tool_delete(tenant_id: str, slug: str, name: str, request: Request, etag: Optional[str] = Query(None), actor: Actor = Depends(get_actor),
                                repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await _delete("connected", name, request, etag, actor, repo, tenant_id, slug)


def _test_record(record: Any) -> dict[str, Any]:
    """What the tester shows of a found record: the header fields a PO match reads, and how many lines it has."""
    if not isinstance(record, dict):
        return {}
    out = {k: record[k] for k in TEST_FIELDS if k in record}
    lines = record.get("PO Line Item")
    if isinstance(lines, list):
        out["lines"] = len(lines)
    return out


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/tools/connected/test")
async def connected_tool_test(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Always 200 for a bad tool. Without ``value`` it only validates (the shape, the master, the connection). With ``value`` (a PO number) it looks that
    record up through the connection, exactly as a run's ``find_record`` does: read only, nothing is changed in the connected system, no model tokens."""
    import time

    from app.agent_builder.tools.connector_checks import check_connected_tools

    body = await _body(request, ConnectedTestBody)
    agent, head = await _head(repo, slug)
    try:
        tool = ConnectorTool.model_validate(body.tool)
    except ValidationError as exc:
        issues = _issues(exc)
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    d, issues = await _candidate_with(head, "connector_tools", tool.model_dump(mode="json", exclude_none=True))
    services = tool_services(request, repo)
    if d is not None:
        issues = [{"path": i.path, "message": i.message} for i in await check_connected_tools(d, getattr(services, "secrets", None))]
    if not issues and not tool.connection_id:
        issues = [{"path": f"connector_tools[{tool.name}].connection_id", "message": f"choose the {tool.system_name} connection to read from"}]
    if issues:
        return {"valid": False, "ran": False, "ok": False, "issues": issues, "error": "The tool is not valid yet: " + "; ".join(i["message"] for i in issues[:3])}
    value = (body.value or "").strip()
    if not value:
        return {"valid": True, "ran": False, "issues": []}
    if len(value) > 200:
        return {"valid": True, "ran": False, "ok": False, "issues": [], "error": "The value is too long (at most 200 characters)."}
    lookup = getattr(services, "connector_records", None)
    key = tool.spec.key_fields[0]
    if lookup is None:
        return {"valid": True, "ran": False, "ok": False, "issues": [], "error": f"{tool.system_name} cannot be reached from here."}
    started = time.perf_counter()
    try:
        answer = await lookup(tenant_id=str(getattr(repo, "tenant_id", tenant_id)), connector_id=tool.connection_id, entity=tool.spec.entity,
                              key_field=key, value=value, limit=1)
    except Exception:  # noqa: BLE001 - the person gets a plain reason; the transport's message can carry addresses
        logger.warning("connected_tool_test_failed", extra={"system": tool.system})
        answer = None
    ms = int((time.perf_counter() - started) * 1000)
    if not isinstance(answer, dict):
        return {"valid": True, "ran": True, "ok": False, "issues": [], "ms": ms, "error": f"{tool.system_name} did not answer. Try again later."}
    if answer.get("error"):
        return {"valid": True, "ran": True, "ok": False, "issues": [], "ms": ms, "error": str(answer["error"])[:300]}
    records = [r for r in answer.get("records") or [] if isinstance(r, dict)]
    found = bool(records)
    return {"valid": True, "ran": True, "ok": True, "issues": [], "ms": ms, "found": found, "record": _test_record(records[0]) if found else None,
            "explanation": [f"Asked {tool.system_name} for {key} {value}: " + ("found it" if found else "not found")]}
