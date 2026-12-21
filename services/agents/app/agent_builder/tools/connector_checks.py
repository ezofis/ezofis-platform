"""Save and publish checks for web-service and agent tools (Phase 4, P4-6 b and c): the checks that need the tenant's data.

The SHAPE of both kinds (host allow-list present, typed inputs and result, no placeholder in the host, no forbidden header, caps) is checked by the
definition models (``definition/connectors.py``) before this runs. Here, against the tenant:

* web service: the saved secret the tool names exists (connector and field), checked by name only, the value is never read here;
* agent tool: the other agent exists in THIS tenant and has a published version; asking it would not go round in a circle (the published agents it
  asks, and theirs, never lead back to this agent); and the chain is not deeper than the platform ceiling.
"""
from __future__ import annotations

from typing import Any, Optional

from app.agent_builder.definition.connectors import MAX_AGENT_DEPTH

MAX_WALK = 60


async def _published_children(repo: Any, slug: str) -> Optional[list[str]]:
    """Slugs of the enabled agent tools of ``slug``'s published version; ``None`` when there is no such agent or it is not published."""
    from app.agent_builder.definition import definition_from_dict

    agent = await repo.find_agent_by_slug(slug)
    if agent is None or not agent.get("current_version_id"):
        return None
    version = await repo.get_version(agent["current_version_id"])
    d = definition_from_dict(version["definition"])
    return [t.agent for t in (d.agent_tools or []) if t.enabled]


async def chain_depth(repo: Any, root: str, first: list[str]) -> tuple[Optional[list[str]], int]:
    """-> (a cycle back to ``root`` as a list of slugs, or None; the longest chain of agent-asks-agent below ``root``, counted in levels)."""
    seen = 0
    best = 0
    stack: list[tuple[list[str], list[str]]] = [([root], first)]
    while stack:
        path, kids = stack.pop()
        best = max(best, len(path) - 1 + (1 if kids else 0))
        for k in kids:
            seen += 1
            if seen > MAX_WALK:
                return None, best
            if k == root or k in path:
                return [*path, k], best
            sub = await _published_children(repo, k)
            if sub is None:
                continue
            stack.append(([*path, k], sub))
    return None, best


async def check_connected_tools(definition: Any, connections: Any) -> list[Any]:
    """Connected-system tools (``connector_tools``) at save: the chosen connection is one of the tenant's, of the tool's system. Only at save and in
    the tester, never at publish, so a copy released to another tenant can still be published before that tenant picks its own connection.
    ``connections`` lists them (``ConnectorSecretStore.list_connections``); without one (unit tests) nothing is checked here."""
    from app.agent_builder.definition.loader import DefinitionIssue

    tools = [t for t in (definition.connector_tools or []) if t.connection_id]
    if not tools or connections is None or not hasattr(connections, "list_connections"):
        return []
    try:
        known = {c["id"].lower(): c for c in await connections.list_connections(sorted({t.system for t in tools}))}
    except Exception:  # noqa: BLE001 - a list that cannot be read is reported, not guessed
        return [DefinitionIssue("connector_tools", "the account's connections could not be read; try again")]
    out: list[Any] = []
    for t in tools:
        c = known.get(t.connection_id.lower())
        if c is None:
            out.append(DefinitionIssue(f"connector_tools[{t.name}].connection_id",
                                       f"there is no {t.system_name} connection with this id in this account; choose one of the account's connections"))
    return out


async def check_connector_tools(repo: Any, definition: Any, secrets: Any = None) -> list[Any]:
    from app.agent_builder.definition.loader import DefinitionIssue

    http = [t for t in (definition.http_tools or []) if t.enabled]
    agents = [t for t in (definition.agent_tools or []) if t.enabled]
    if not http and not agents:
        return []
    out: list[Any] = []
    if http:
        if secrets is None:
            from app.agent_builder.runner.engine import _secret_store_for

            secrets = _secret_store_for(repo)
        for t in http:
            if t.auth is not None and secrets is not None:
                ref = t.auth.secret
                try:
                    found = await secrets.exists(ref.connector, ref.field)
                except Exception:  # noqa: BLE001 - a store that cannot answer is reported, not guessed
                    found = False
                if not found:
                    out.append(DefinitionIssue(f"http_tools[{t.name}].auth.secret",
                                               f"there is no saved value {ref.field!r} in a connector named {ref.connector!r}; save it in the connector settings first"))
    first: list[str] = []
    for t in agents:
        children = await _published_children(repo, t.agent)
        if children is None:
            exists = await repo.find_agent_by_slug(t.agent)
            out.append(DefinitionIssue(f"agent_tools[{t.name}].agent", f"there is no agent {t.agent!r} in this account" if exists is None
                                       else f"the agent {t.agent!r} is not published yet; publish it first"))
        else:
            first.append(t.agent)
    if first:
        cycle, depth = await chain_depth(repo, definition.agent, first)
        if cycle:
            out.append(DefinitionIssue("agent_tools", "agents would ask each other in a circle: " + " -> ".join(cycle)))
        elif depth > MAX_AGENT_DEPTH:
            out.append(DefinitionIssue("agent_tools", f"agents asking agents would go {depth} levels deep; the limit is {MAX_AGENT_DEPTH}"))
    return out
