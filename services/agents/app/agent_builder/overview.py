"""Agents list with last run and review rate (Agents module, slice A0; contract: contracts/agent-builder/lifecycle-api.md).

    GET /internal/agent-builder/tenants/{tenant}/agent-overview?filter=all|live|draft|needs_attention|archived&q=

One row per agent (a workflow's own copy is reached through its workflow, so it is left out, as in the agent picker). Everything the list shows is
computed here, from the run store, so the web only draws it: status label, whether changes wait in an open draft, the newest run, and the
**review rate**: of the runs of the last 30 days that are not tests and have finished, the share that ended with a person's review step
(the run ended in the ``review`` state, or its outcome sends it to a person). No cost, token or model figure is ever returned.
"""
from __future__ import annotations

import logging
import re
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException

from app.agent_builder.api import _iso, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor
from app.agent_builder.catalog_api import KIND_ICONS
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-lifecycle"], dependencies=[Depends(require_key)])
ENDPOINT_ROUTES["agent_overview"] = "agent_overview"
DEFAULT_ROUTE_ACTIONS.setdefault("agent_overview", ["view"])

WINDOW_DAYS = 30
ATTENTION_THRESHOLD = 0.3
REVIEW_RATE_BASIS = "review_step"
FILTERS = ("all", "live", "draft", "needs_attention", "archived")
Q_MAX = 100

# Runs that are not tests and have finished, per agent: how many in the window, how many ended in a person's review, the newest start.
_RUN_STATS_SQL = (
    "SELECT v.agent_id AS agent_id, "
    "count(*) FILTER (WHERE r.started_at >= now() - make_interval(days => $2)) AS runs, "
    "count(*) FILTER (WHERE r.started_at >= now() - make_interval(days => $2) "
    "AND (r.status = 'review' OR lower(coalesce(r.outcome, '')) LIKE '%review%')) AS reviewed "
    "FROM agents.run r JOIN agents.agent_version v ON v.id = r.agent_version_id "
    "WHERE r.tenant_id = $1 AND r.status IN ('succeeded', 'review', 'failed') AND coalesce(r.input_refs->'source'->>'kind', '') <> 'test' "
    "GROUP BY v.agent_id"
)
_LAST_RUN_SQL = (
    "SELECT DISTINCT ON (v.agent_id) v.agent_id AS agent_id, r.started_at AS started_at, r.outcome AS outcome "
    "FROM agents.run r JOIN agents.agent_version v ON v.id = r.agent_version_id "
    "WHERE r.tenant_id = $1 AND coalesce(r.input_refs->'source'->>'kind', '') <> 'test' "
    "ORDER BY v.agent_id, r.started_at DESC, r.id DESC"
)
_VERSIONS_SQL = (
    "SELECT v.agent_id AS agent_id, max(v.number) FILTER (WHERE v.state = 'draft') AS draft_number, "
    "max(v.number) FILTER (WHERE v.state = 'published') AS published_number "
    "FROM agents.agent_version v JOIN agents.agent a ON a.id = v.agent_id WHERE a.tenant_id = $1 GROUP BY v.agent_id"
)


async def fetch_overview_data(repo: Any) -> dict[str, dict[str, dict[str, Any]]]:
    """Per-agent run and version figures, three small queries for the whole tenant (never one per agent)."""
    pool, tenant = repo._pool, repo.tenant_id  # noqa: SLF001 - same package, same tenant binding
    stats = {str(r["agent_id"]): dict(r) for r in await pool.fetch(_RUN_STATS_SQL, tenant, WINDOW_DAYS)}
    last = {str(r["agent_id"]): dict(r) for r in await pool.fetch(_LAST_RUN_SQL, tenant)}
    versions = {str(r["agent_id"]): dict(r) for r in await pool.fetch(_VERSIONS_SQL, tenant)}
    return {"stats": stats, "last": last, "versions": versions}


def status_label(agent: dict[str, Any], *, draft_number: Optional[int], published_number: Optional[int]) -> str:
    if agent.get("status") == "archived":
        return "archived"
    if agent.get("current_version_id") or published_number:
        return "live_changes_waiting" if draft_number else "live"
    return "draft"


_EZOFIS_OWNERS = {"ezofis", "staff-console"}
_UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def owner_label(agent: dict[str, Any], actor_id: Optional[str] = None) -> Optional[str]:
    """Who owns the agent, as a person reads it: "EZOFIS" for agents EZOFIS installed, "You" for the caller's own, never a raw
    user id (this service stores ids, not names); another person's id gives None and the list shows a dash."""
    raw = str(agent.get("owner") or agent.get("created_by") or "").strip()
    if not raw:
        return None
    if raw.lower() in _EZOFIS_OWNERS:
        return "EZOFIS"
    if actor_id and raw.lower() == actor_id.strip().lower():
        return "You"
    if _UUID_RE.match(raw):
        return None
    return raw


def agent_row(agent: dict[str, Any], data: dict[str, dict[str, dict[str, Any]]], actor_id: Optional[str] = None) -> dict[str, Any]:
    aid = str(agent["id"])
    ver = data["versions"].get(aid, {})
    draft_number, published_number = ver.get("draft_number"), ver.get("published_number")
    runs = int((data["stats"].get(aid) or {}).get("runs") or 0)
    reviewed = int((data["stats"].get(aid) or {}).get("reviewed") or 0)
    rate = round(reviewed / runs, 4) if runs else None
    last = data["last"].get(aid)
    label = status_label(agent, draft_number=draft_number, published_number=published_number)
    return {
        "slug": agent["slug"], "name": agent["name"], "purpose": agent.get("description") or "", "status": label,
        "current_version": published_number if label in ("live", "live_changes_waiting") else None,
        "draft_version": draft_number, "changes_waiting": label == "live_changes_waiting",
        "last_run_at": _iso(last["started_at"]) if last else None, "last_run_outcome": last.get("outcome") if last else None,
        "runs_30d": runs, "review_rate": rate, "needs_attention": rate is not None and rate > ATTENTION_THRESHOLD and label != "archived",
        "owner": owner_label(agent, actor_id), "icon": KIND_ICONS.get(agent.get("kind")), "updated_at": _iso(agent.get("updated_at")),
    }


def _matches(row: dict[str, Any], flt: str) -> bool:
    if flt == "archived":
        return row["status"] == "archived"
    if row["status"] == "archived":
        return False
    return {"all": True, "live": row["status"] in ("live", "live_changes_waiting"), "draft": row["status"] == "draft",
            "needs_attention": row["needs_attention"]}[flt]


def build_overview(agents: list[dict[str, Any]], data: dict[str, dict[str, dict[str, Any]]], *, flt: str = "all", q: str = "",
                   actor_id: Optional[str] = None) -> dict[str, Any]:
    needle = q.strip().lower()
    rows = [agent_row(a, data, actor_id) for a in agents]
    if needle:
        rows = [r for r in rows if needle in r["name"].lower() or needle in r["purpose"].lower()]
    rows.sort(key=lambda r: r["updated_at"] or "", reverse=True)
    return {
        "window_days": WINDOW_DAYS, "review_rate_basis": REVIEW_RATE_BASIS, "attention_threshold": ATTENTION_THRESHOLD,
        "counts": {f: sum(1 for r in rows if _matches(r, f)) for f in FILTERS},
        "agents": [r for r in rows if _matches(r, flt)],
    }


@router.get("/tenants/{tenant_id}/agent-overview")
async def agent_overview(tenant_id: str, filter: str = "all", q: str = "", actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    if filter not in FILTERS:
        raise HTTPException(status_code=422, detail={"error": "invalid", "issues": [{"path": "filter", "message": f"one of {', '.join(FILTERS)}"}]})
    from app.agent_builder.store.workflow_copy_repo import copy_agent_ids_of

    copies = await copy_agent_ids_of(repo)
    agents = [a for a in await repo.list_agents() if str(a["id"]) not in copies]
    return build_overview(agents, await fetch_overview_data(repo), flt=filter, q=q[:Q_MAX], actor_id=actor.id)

