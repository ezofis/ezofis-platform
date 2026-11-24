"""Account settings of the Agents module: the default publish rules and the evaluation gate (contracts/agent-builder/settings-api.md).

Routes under ``/internal/agent-builder/tenants/{tenant}`` (same trust model, authorization and tenant-bound repository as ``api.py``; route keys
``settings_read`` / ``settings_write`` in ``api_common.DEFAULT_ROUTE_ACTIONS``):

    GET /settings    the account's rules (everyone who may view; ``can_change`` says whether the caller holds ``manage``)
    PUT /settings    change them (``manage``, audited)             body {gate_enabled?, correct_decisions?, important_cases?, min_cases?}

Storage is ``agents.tenant_setting`` (no new table): ``publishing`` (the thresholds an admin set), ``evaluation_gate`` (the existing account
gate switch, shared with ``PUT .../draft/settings``), ``agent_gate:<agent id>`` (an agent created through the module starts gated) and
``settings_log`` (the last changes, newest first).

The functions other modules use: ``load_rules`` (what ``publish.check_gate`` and the readiness slice read), ``stamp_new_agent`` (called when an
agent is created or imported through the module) and ``gate_for_agent``.
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request

from app.agent_builder.api import _body, get_actor, get_repo, server_thresholds
from app.agent_builder.api_common import Actor
from app.agent_builder.store.draft_repo import SETTING_AGENT_GATE_PREFIX, SETTING_EVALUATION_GATE, DraftRepository
from app.agent_builder.store.repo import _j
from app.config import get_settings
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-settings"], dependencies=[Depends(require_key)])

KEY_PUBLISHING = "publishing"
KEY_LOG = "settings_log"
LOG_KEEP = 100
RECENT_SHOWN = 10

# Decision 4 (Seth, 2026-11-24): the account defaults when neither an admin nor the server configuration says otherwise.
DEFAULT_CORRECT_DECISIONS = 0.9
DEFAULT_IMPORTANT_CASES = 1.0
DEFAULT_MIN_CASES = 5
MIN_CASES_LIMIT = 500

FIELDS = ("gate_enabled", "correct_decisions", "important_cases", "min_cases")
RATE_FIELDS = ("correct_decisions", "important_cases")


# ------------------------------------------------------------------------------------------------------------------------ reading
def _pool(repo: Any) -> Any:
    return getattr(repo, "_pool", None)


async def _stored(repo: Any) -> dict[str, Any]:
    """The thresholds an admin set (missing key = default)."""
    value = await DraftRepository(repo).get_setting(KEY_PUBLISHING)
    return value if isinstance(value, dict) else {}


def _defaults(server: dict[str, Any]) -> dict[str, Any]:
    """What an account without its own values gets: the server configuration where it says something, else decision 4."""
    server_overall = server.get("min_overall_match")
    server_cases = getattr(get_settings(), "agent_builder_publish_min_cases", None)
    return {
        "correct_decisions": float(server_overall) if server_overall is not None else DEFAULT_CORRECT_DECISIONS,
        "important_cases": float(server.get("min_critical_pass_rate", DEFAULT_IMPORTANT_CASES)),
        "min_cases": int(server_cases) if server_cases is not None else DEFAULT_MIN_CASES,
    }


def thresholds_view(stored: dict[str, Any], server: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """``{correct_decisions, important_cases, min_cases}`` each ``{value, source}`` (``tenant`` when an admin set it, else ``default``)."""
    d = _defaults(server)
    out: dict[str, dict[str, Any]] = {}
    for name in ("correct_decisions", "important_cases", "min_cases"):
        mine = stored.get(name)
        out[name] = {"value": mine, "source": "tenant"} if mine is not None else {"value": d[name], "source": "default"}
    return out


async def load_rules(repo: Any, server: Optional[dict[str, Any]] = None) -> Optional[dict[str, Any]]:
    """The account's publish rules in the names ``publish.py`` uses: ``{min_critical_pass_rate, min_overall_match, min_cases}``, each
    ``{value, source}``. ``None`` when the repository has no database pool (a unit-test fake): callers then keep the server thresholds."""
    if _pool(repo) is None:
        return None
    view = thresholds_view(await _stored(repo), server if server is not None else server_thresholds())

    def named(v: dict[str, Any]) -> dict[str, Any]:  # the publish gate and its reasons have always called the non-tenant source "server default"
        return {**v, "source": "server default"} if v["source"] == "default" else v

    return {"min_critical_pass_rate": named(view["important_cases"]), "min_overall_match": named(view["correct_decisions"]), "min_cases": named(view["min_cases"])}


async def tenant_gate(repo: Any) -> dict[str, Any]:
    """The account switch: ``{value: True|False|None, server_default, enabled, source}``."""
    server = bool(getattr(get_settings(), "agent_builder_save_requires_evaluation", False))
    value = await DraftRepository(repo).get_setting(SETTING_EVALUATION_GATE)
    return {"value": None if value is None else bool(value), "server_default": server,
            "enabled": server if value is None else bool(value), "source": "default" if value is None else "tenant"}


async def gate_for_agent(repo: Any, agent: dict[str, Any]) -> dict[str, Any]:
    """Whether Save keeps a draft for this agent: ``{gate, scope}`` with scope ``tenant`` (an admin set the account switch), ``agent`` (the
    agent started gated), or ``default``. An explicit account value always wins over the start mark."""
    t = await tenant_gate(repo)
    if t["value"] is not None:
        return {"gate": t["enabled"], "scope": "tenant"}
    stamp = await DraftRepository(repo).get_setting(SETTING_AGENT_GATE_PREFIX + str(agent["id"]))
    if stamp is not None:
        return {"gate": bool(stamp), "scope": "agent"}
    return {"gate": t["enabled"], "scope": "default"}


async def count_agents_without_gate(repo: Any, tenant: Optional[dict[str, Any]] = None) -> int:
    """How many agents that are not archived save straight to live."""
    t = tenant or await tenant_gate(repo)
    agents = [a for a in await repo.list_agents() if a.get("status") != "archived"]
    if t["value"] is not None:
        return 0 if t["enabled"] else len(agents)
    stamped = {r["key"] for r in await _pool(repo).fetch(
        "SELECT key FROM agents.tenant_setting WHERE tenant_id = $1 AND key LIKE $2", repo.tenant_id, SETTING_AGENT_GATE_PREFIX + "%")}
    return sum(1 for a in agents if not t["enabled"] and SETTING_AGENT_GATE_PREFIX + str(a["id"]) not in stamped)


async def stamp_new_agent(repo: Any, agent_id: str) -> bool:
    """An agent created or imported through the Agents module starts with the gate on (decision 1). Marks it only while the account has no
    explicit gate value, so an admin who switched the gate off on purpose is respected. Returns whether a mark was written."""
    t = await tenant_gate(repo)
    if t["value"] is not None:
        return False
    await DraftRepository(repo).set_setting(None, SETTING_AGENT_GATE_PREFIX + str(agent_id), True, actor="agents-module", actor_role="system")
    return True


# ---------------------------------------------------------------------------------------------------------------------------- views
async def _log(repo: Any) -> list[dict[str, Any]]:
    v = await DraftRepository(repo).get_setting(KEY_LOG)
    return v if isinstance(v, list) else []


async def settings_view(repo: Any, actor: Actor) -> dict[str, Any]:
    can_change = "manage" in actor.perms
    server = server_thresholds()
    tenant = await tenant_gate(repo)
    log = await _log(repo)
    out: dict[str, Any] = {
        "gate": {"enabled": tenant["enabled"], "source": tenant["source"], "new_agents": tenant["value"] is not False,
                 "agents_without_gate": await count_agents_without_gate(repo, tenant)},
        "thresholds": thresholds_view(await _stored(repo), server),
        "can_change": can_change,
        "updated_at": log[0]["at"] if log else None,
        "updated_by": log[0]["actor"] if log and can_change else None,
    }
    if can_change:
        out["recent_changes"] = [{"at": e["at"], "actor": e["actor"], "changes": e["changes"]} for e in log[:RECENT_SHOWN]]
    return out


def _refuse(issues: list[dict[str, str]]) -> HTTPException:
    return HTTPException(status_code=422, detail={"error": "invalid", "issues": issues})


def parse_changes(raw: Any) -> dict[str, Any]:
    """Validate a PUT body into ``{field: value|None}`` for the fields that were sent (``None`` = back to the default)."""
    if not isinstance(raw, dict):
        raise _refuse([{"path": "", "message": "Send an object, for example {\"min_cases\": 5}."}])
    issues: list[dict[str, str]] = []
    changes: dict[str, Any] = {}
    for key, value in raw.items():
        if key not in FIELDS:
            issues.append({"path": str(key)[:40], "message": "This setting does not exist."})
        elif value is None:
            changes[key] = None
        elif key == "gate_enabled":
            if isinstance(value, bool):
                changes[key] = value
            else:
                issues.append({"path": key, "message": "Use true or false."})
        elif key in RATE_FIELDS:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0.0 <= float(value) <= 1.0:
                issues.append({"path": key, "message": "Use a number between 0 and 1, for example 0.9 for 90%."})
            else:
                changes[key] = float(value)
        else:  # min_cases
            if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= MIN_CASES_LIMIT:
                issues.append({"path": key, "message": f"Use a whole number from 1 to {MIN_CASES_LIMIT}."})
            else:
                changes[key] = value
    if issues:
        raise _refuse(issues)
    if not changes:
        raise _refuse([{"path": "", "message": "Nothing to change. Send at least one setting."}])
    return changes


async def apply_changes(repo: Any, actor: Actor, changes: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Write ``changes`` and one log entry in a single transaction. Returns what actually changed: ``{field: {from, to}}``."""
    pool = _pool(repo)
    tenant_id = repo.tenant_id
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SELECT pg_advisory_xact_lock(hashtext($1))", f"agents.settings:{tenant_id}")

            async def get(key: str) -> Any:
                rec = await conn.fetchrow("SELECT value FROM agents.tenant_setting WHERE tenant_id = $1 AND key = $2", tenant_id, key)
                if rec is None:
                    return None
                v = rec["value"]
                return json.loads(v) if isinstance(v, str) else v

            async def put(key: str, value: Any) -> None:
                if value is None:
                    await conn.execute("DELETE FROM agents.tenant_setting WHERE tenant_id = $1 AND key = $2", tenant_id, key)
                else:
                    await conn.execute(
                        "INSERT INTO agents.tenant_setting (tenant_id, key, value, updated_by) VALUES ($1,$2,$3::jsonb,$4) "
                        "ON CONFLICT (tenant_id, key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()",
                        tenant_id, key, _j(value), actor.id)

            done: dict[str, dict[str, Any]] = {}
            stored = dict(await get(KEY_PUBLISHING) or {})
            for name in ("correct_decisions", "important_cases", "min_cases"):
                if name in changes and stored.get(name) != changes[name]:
                    done[name] = {"from": stored.get(name), "to": changes[name]}
                    if changes[name] is None:
                        stored.pop(name, None)
                    else:
                        stored[name] = changes[name]
            if any(n in done for n in ("correct_decisions", "important_cases", "min_cases")):
                await put(KEY_PUBLISHING, stored or None)
            if "gate_enabled" in changes:
                before = await get(SETTING_EVALUATION_GATE)
                if before != changes["gate_enabled"]:
                    done["gate_enabled"] = {"from": before, "to": changes["gate_enabled"]}
                    await put(SETTING_EVALUATION_GATE, changes["gate_enabled"])
                if changes["gate_enabled"] is not None:  # the account switch now decides for every agent
                    await conn.execute("DELETE FROM agents.tenant_setting WHERE tenant_id = $1 AND key LIKE $2", tenant_id, SETTING_AGENT_GATE_PREFIX + "%")
            if done:
                log = await get(KEY_LOG)
                entry = {"at": datetime.now(timezone.utc).isoformat(), "actor": actor.id, "role": actor.role, "changes": done}
                await put(KEY_LOG, [entry, *(log if isinstance(log, list) else [])][:LOG_KEEP])
    return done


# --------------------------------------------------------------------------------------------------------------------------- routes
@router.get("/tenants/{tenant_id}/settings")
async def settings_get(tenant_id: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    return await settings_view(repo, actor)


@router.put("/tenants/{tenant_id}/settings")
async def settings_put(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Change the account's publish rules and gate. Send only what changes; ``null`` puts a setting back to its default."""
    from pydantic import BaseModel, ConfigDict

    class Raw(BaseModel):
        model_config = ConfigDict(extra="allow")

    raw = (await _body(request, Raw)).model_dump()
    changes = parse_changes(raw)
    done = await apply_changes(repo, actor, changes)
    logger.info("agent_builder_settings_set", extra={"tenant_id": tenant_id, "actor": actor.id, "actor_role": actor.role, "changed": sorted(done)})
    return await settings_view(repo, actor)
