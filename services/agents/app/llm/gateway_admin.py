"""Staff controls and monitoring for the AI gateway: recent decisions, and settings that change without a redeploy.

These routes are internal: the API calls them (after its own platform-staff check) with X-Gateway-Key, and nginx never
proxies /internal/ to the internet. The key comes from GATEWAY_ADMIN_KEY; unset or shorter than 24 characters means every
route answers 404, so they cannot end up open by mistake.

Decisions are kept in memory (the last MAX_DECISIONS since this process started) and carry no prompt, no answer and no
key. Settings changes are saved in Redis (key gateway:settings) and applied on top of the environment settings.
"""
from __future__ import annotations

import hmac
import json
import logging
import time
from collections import deque
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.config import Settings, get_overrides, get_settings, set_overrides

logger = logging.getLogger("orchestrator.gateway_admin")

MAX_DECISIONS = 1000
MIN_KEY_LENGTH = 24
REDIS_KEY = "gateway:settings"

_decisions: deque[dict[str, Any]] = deque(maxlen=MAX_DECISIONS)


def remember(record: dict[str, Any]) -> None:
    """Called once per model call. Never raises."""
    try:
        _decisions.append({"ts": time.time(), **record})
    except Exception:
        pass


def reset_decisions() -> None:
    _decisions.clear()


# --- what staff may change ----------------------------------------------------------------------------------------

def _enum(*values: str) -> dict:
    return {"type": "enum", "values": list(values)}


EDITABLE: dict[str, dict[str, Any]] = {
    "burgr_private_models": {"group": "Our own models", "label": "Our own models", **_enum("off", "allow", "only"),
                             "help": "off: cloud models only. allow: Burgr may pick our boxes. only: stay on our boxes."},
    "burgr_private_only_tenants": {"group": "Our own models", "label": "Tenants kept on our hardware", "type": "text",
                                   "help": "Comma-separated tenant ids that always stay on our own models."},
    "burgr_content_mode": {"group": "What Burgr may read", "label": "Default", **_enum("full", "system_only", "none"),
                           "help": "full: all messages. system_only: system prompt only. none: never call Burgr."},
    "burgr_no_content_tenants": {"group": "What Burgr may read", "label": "Tenants Burgr never reads", "type": "text",
                                 "help": "Comma-separated tenant ids that always get none (for example Canada-only customers)."},
    "burgr_exclude": {"group": "Routing", "label": "Models Burgr must not choose", "type": "text",
                      "help": "Comma-separated model names."},
    "burgr_retirement_buffer_days": {"group": "Routing", "label": "Avoid models retiring within (days)", "type": "int", "min": 0, "max": 180},
    "burgr_timeout_seconds": {"group": "Routing", "label": "Wait for Burgr (seconds)", "type": "float", "min": 0.2, "max": 5.0,
                              "help": "After 3 failures in a row Burgr is skipped for 30 seconds."},
    "llm_attempts_per_model": {"group": "Fallback", "label": "Tries per model", "type": "int", "min": 1, "max": 5,
                               "help": "Temporary errors (429, 5xx, timeout) are retried this many times."},
    "llm_models_to_try": {"group": "Fallback", "label": "Models to try", "type": "int", "min": 1, "max": 8},
    "llm_backoff_seconds": {"group": "Fallback", "label": "First wait (seconds)", "type": "float", "min": 0.0, "max": 5.0},
    "llm_backoff_cap_seconds": {"group": "Fallback", "label": "Longest wait (seconds)", "type": "float", "min": 0.0, "max": 30.0},
    "burgr_pin_enabled": {"group": "Pinning", "label": "Reuse pins from Burgr", "type": "bool",
                          "help": "Burgr hands out no pins while the prompt screen is on."},
    "llm_answer_check_mode": {"group": "Smart retry", "label": "When a check fails", **_enum("off", "shadow", "enforce"),
                              "help": "shadow: record only. enforce: retry, then move to the next model. Applies to calls that ask for checks."},
    "burgr_report_quality": {"group": "Smart retry", "label": "Report results to Burgr (no text)", "type": "bool",
                             "help": "Needs Settings > Smart retry switched on in Burgr first."},
}
GOALS = ("balanced", "cost", "quality", "speed", "custom")


def _coerce(name: str, value: Any) -> Any:
    spec = EDITABLE[name]
    kind = spec["type"]
    if kind == "enum":
        text = str(value or "").strip().lower()
        if text not in spec["values"]:
            raise ValueError(f"{name}: must be one of {', '.join(spec['values'])}")
        return text
    if kind == "text":
        return ",".join(x.strip() for x in str(value or "").replace(";", ",").split(",") if x.strip())[:2000]
    if kind == "bool":
        if isinstance(value, bool):
            return value
        raise ValueError(f"{name}: must be true or false")
    number = int(value) if kind == "int" else float(value)
    if isinstance(value, bool) or not (spec["min"] <= number <= spec["max"]):
        raise ValueError(f"{name}: must be between {spec['min']} and {spec['max']}")
    return number


def validate(values: dict[str, Any]) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    for name, value in (values or {}).items():
        if name not in EDITABLE:
            raise ValueError(f"{name}: not a setting staff can change here")
        try:
            clean[name] = _coerce(name, value)
        except (TypeError, ValueError) as exc:
            raise ValueError(str(exc) if str(exc).startswith(name) else f"{name}: invalid value") from exc
    return clean


# --- persistence -------------------------------------------------------------------------------------------------

def apply(settings_values: dict[str, Any], routing: Optional[dict[str, Any]] = None) -> None:
    from app.llm import burgr_route

    set_overrides(settings_values)
    if routing:
        if routing.get("goal"):
            burgr_route.set_goal(routing["goal"])
        if routing.get("prompt_check") is not None:
            burgr_route.set_prompt_check(bool(routing["prompt_check"]))


async def load_saved(redis_client: Any) -> None:
    """At start-up: apply what staff saved earlier. A Redis problem leaves the environment settings in force."""
    from app.llm import gateway_tenants

    await gateway_tenants.load_saved_policy(redis_client)
    try:
        raw = await redis_client.get(REDIS_KEY)
        if not raw:
            return
        data = json.loads(raw)
        apply(validate(data.get("settings") or {}), data.get("routing") or {})
        logger.info("gateway_settings_loaded", extra={"names": sorted((data.get("settings") or {}).keys())})
    except Exception as exc:
        logger.warning("gateway_settings_load_failed", extra={"error_type": type(exc).__name__})


async def _save(redis_client: Any, settings_values: dict, routing: dict) -> None:
    await redis_client.set(REDIS_KEY, json.dumps({"settings": settings_values, "routing": routing}))


# --- routes ------------------------------------------------------------------------------------------------------

router = APIRouter(prefix="/internal/gateway", tags=["gateway-admin"])


def require_key(request: Request) -> None:
    configured = (get_settings().gateway_admin_key or "").strip()
    if len(configured) < MIN_KEY_LENGTH:
        raise HTTPException(status_code=404, detail="Not Found")
    sent = (request.headers.get("x-gateway-key") or "").strip()
    if not hmac.compare_digest(sent.encode(), configured.encode()):
        raise HTTPException(status_code=401, detail="Unauthorized")


def _stats(records: list[dict[str, Any]]) -> dict[str, Any]:
    total = len(records)
    if not total:
        return {"calls": 0}
    failed = [r for r in records if not r.get("ok")]
    models: dict[str, int] = {}
    for r in records:
        if r.get("model_used"):
            models[r["model_used"]] = models.get(r["model_used"], 0) + 1
    times = sorted(float(r.get("total_ms") or 0) for r in records)
    from app.llm import private_models

    own_names = {"openai/" + str(e.get("model")) for e in private_models.file_registry().values()} | {
        "openai/" + str(e.get("model")) for e in private_models.registry().values()
    }
    return {
        "calls": total,
        "failed": len(failed),
        "fell_back": sum(1 for r in records if r.get("fell_back")),
        "retried": sum(1 for r in records if (r.get("retries") or 0) > 0),
        "pinned": sum(1 for r in records if r.get("burgr_pinned")),
        "own_model_calls": sum(1 for r in records if r.get("model_used") in own_names),
        "burgr_skipped_or_down": sum(1 for r in records if r.get("burgr_status") in ("breaker_open", "skipped_by_policy", "catalog")),
        "p50_ms": times[total // 2],
        "p95_ms": times[min(total - 1, int(total * 0.95))],
        "by_model": dict(sorted(models.items(), key=lambda kv: -kv[1])),
    }


def _private_boxes(settings: Settings) -> list[dict[str, Any]]:
    from urllib.parse import urlparse

    from app.llm import private_models

    boxes = []
    for key, entry in private_models.registry().items():
        host = urlparse(str(entry.get("api_base") or ""))
        boxes.append({
            "key": key, "model": entry.get("model"), "address": f"{host.hostname}{':' + str(host.port) if host.port else ''}",
            "has_key": bool(str(getattr(settings, str(entry.get("api_key_setting") or ""), None) or "").strip()),
        })
    return boxes


@router.get("/overview", dependencies=[Depends(require_key)])
async def overview() -> dict[str, Any]:
    from app.llm import burgr_route

    settings = get_settings()
    overrides = get_overrides()
    fields = []
    for name, spec in EDITABLE.items():
        fields.append({"name": name, **spec, "value": getattr(settings, name), "overridden": name in overrides})
    status = burgr_route.public_status()
    return {
        "fields": fields,
        "routing": {"goal": burgr_route.get_goal(), "goals": list(GOALS), "prompt_check": burgr_route.prompt_check_enabled()},
        "burgr": {"configured": burgr_route.enabled(), "status": {k: status.get(k) for k in ("breaker_open", "timeout_seconds", "content_mode")}},
        "private_boxes": _private_boxes(settings),
        "answer_checks": __import__("app.llm.answer_check", fromlist=["STATS"]).STATS,
        "stats": _stats(list(_decisions)),
    }


@router.get("/decisions", dependencies=[Depends(require_key)])
async def decisions(limit: int = 100, tenant: Optional[str] = None, only_problems: bool = False) -> dict[str, Any]:
    rows = list(_decisions)
    if tenant:
        rows = [r for r in rows if (r.get("tenant_id") or "").lower() == tenant.lower()]
    if only_problems:
        rows = [r for r in rows if not r.get("ok") or r.get("fell_back") or (r.get("retries") or 0) > 0]
    limit = max(1, min(int(limit), MAX_DECISIONS))
    return {"decisions": list(reversed(rows))[:limit], "kept": len(_decisions), "capacity": MAX_DECISIONS}


class SettingsUpdate(BaseModel):
    settings: dict[str, Any] = {}
    routing: dict[str, Any] = {}


@router.put("/settings", dependencies=[Depends(require_key)])
async def update_settings(payload: SettingsUpdate, request: Request) -> dict[str, Any]:
    try:
        values = validate(payload.settings)
        routing = {}
        if payload.routing.get("goal") is not None:
            goal = str(payload.routing["goal"]).strip().lower()
            if goal not in GOALS:
                raise ValueError(f"goal: must be one of {', '.join(GOALS)}")
            routing["goal"] = goal
        if payload.routing.get("prompt_check") is not None:
            if not isinstance(payload.routing["prompt_check"], bool):
                raise ValueError("prompt_check: must be true or false")
            routing["prompt_check"] = payload.routing["prompt_check"]
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    merged = {**get_overrides(), **values}
    from app.llm import burgr_route

    saved_routing = {"goal": routing.get("goal") or burgr_route.get_goal(),
                     "prompt_check": routing.get("prompt_check", burgr_route.prompt_check_enabled())}
    apply(merged, saved_routing)
    redis_client = getattr(request.app.state, "redis_client", None)
    if redis_client is not None:
        try:
            await _save(redis_client, merged, saved_routing)
        except Exception as exc:
            logger.warning("gateway_settings_save_failed", extra={"error_type": type(exc).__name__})
            raise HTTPException(status_code=502, detail="Applied for now, but could not be saved; it will be lost on restart") from exc
    logger.info("gateway_settings_changed", extra={"names": sorted(values.keys()), "routing": sorted(routing.keys())})
    return await overview()


@router.post("/settings/reset", dependencies=[Depends(require_key)])
async def reset_settings(request: Request) -> dict[str, Any]:
    apply({})
    redis_client = getattr(request.app.state, "redis_client", None)
    if redis_client is not None:
        try:
            await redis_client.delete(REDIS_KEY)
        except Exception:
            pass
    logger.info("gateway_settings_reset")
    return await overview()
