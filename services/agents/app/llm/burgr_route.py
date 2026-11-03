"""Ask Burgr which catalog model should be tried first.

Burgr never receives provider keys and never calls the model. On any
failure the caller keeps the catalog order.
"""
from __future__ import annotations

import hashlib
import logging
import random
import re
import time
from contextvars import ContextVar
from typing import Any, Optional

import httpx

from app.config import get_settings

logger = logging.getLogger("orchestrator.burgr")

GOALS = ("balanced", "cost", "quality", "speed", "custom")
GOAL_LABELS = {
    "balanced": "Balanced",
    "cost": "Cheapest",
    "quality": "Best quality",
    "speed": "Fastest",
    "custom": "Custom",
}

# Let the prompt check warn, and still call a model. Never block.
_prompt_check = True

_mix: dict[str, Any] = {
    "quality": 60,
    "cost": 30,
    "speed": 10,
    "max_cost": None,
    "max_latency_ms": None,
    "min_context": None,
    "min_score": None,
}

# While a fallback group is running, chat_completion must not ask Burgr again.
suppress_routing: ContextVar[bool] = ContextVar("burgr_suppress", default=False)
# Override dicts this request is allowed to call (catalog primary + fallbacks).
request_candidates: ContextVar[list[dict[str, Any]]] = ContextVar("burgr_candidates", default=[])

# Burgr's ranked answer (its choice, then its fallbacks), as override dicts we can call, for the failover order.
_CALL_FIELDS = {"model", "api_base", "api_key", "api_version", "extra_body", "private_key"}
ranked_candidates: ContextVar[list[dict[str, Any]]] = ContextVar("burgr_ranked", default=[])

# Circuit breaker (Burgr's guide, "When Burgr is unreachable"): after 3 failures in a row stop asking for 30 seconds,
# so an outage adds no delay to requests. Burgr is only advice; the catalog order is always a valid answer.
BREAKER_FAILURES = 3
BREAKER_OPEN_SECONDS = 30.0
_breaker: dict[str, float] = {"fails": 0.0, "open_until": 0.0}


def breaker_is_open(now: Optional[float] = None) -> bool:
    return (time.time() if now is None else now) < _breaker["open_until"]


def _breaker_failure(now: Optional[float] = None) -> None:
    _breaker["fails"] += 1
    if _breaker["fails"] >= BREAKER_FAILURES:
        _breaker["fails"] = 0.0
        _breaker["open_until"] = (time.time() if now is None else now) + BREAKER_OPEN_SECONDS


def _breaker_success() -> None:
    _breaker["fails"] = 0.0


def reset_breaker() -> None:
    _breaker["fails"] = 0.0
    _breaker["open_until"] = 0.0

# --- Pinning (Burgr guide, "Pinning a model for repeated tasks") -----------------------------------------------------
# A task that settled on one model can be pinned in Burgr's console. Burgr then sends `workload.pin` with its answers;
# we keep it for its time to live and skip the lookup, except for the share of calls Burgr asks us to re-check.
_pins: dict[str, dict[str, Any]] = {}


def fingerprint(messages: list[Any], tools: Optional[list[Any]] = None) -> Optional[str]:
    """Which task, and which step of it. The same hash Burgr's helper computes: system prompt (lower-cased, digits
    turned into #, spaces collapsed), the tool names, and whether the last message is a tool result. Only the hash is used."""
    system = " ".join(
        m["content"] for m in messages
        if isinstance(m, dict) and m.get("role") == "system" and isinstance(m.get("content"), str)
    )
    if not system.strip():
        return None
    norm = re.sub(r"[ \t\r\n\f\v]+", " ", re.sub(r"[0-9]", "#", system.lower())).strip()[:2000]
    names = ",".join(sorted(((t.get("function") or {}).get("name") or t.get("name") or "") for t in (tools or []) if isinstance(t, dict)))
    last = messages[-1] if messages else None
    step = "|step=tool" if isinstance(last, dict) and last.get("role") == "tool" else ""
    return hashlib.sha256((norm + "|" + names + step).encode()).hexdigest()[:16]


def _held_pin(fp: Optional[str]) -> Optional[dict[str, Any]]:
    return _pins.get(fp) if fp else None


def _store_pin(fp: Optional[str], data: dict[str, Any], *, screened: bool) -> None:
    """Keep the pin Burgr handed out. An unpinned answer drops it, but a screened request says nothing about the pin."""
    if not fp:
        return
    pin = (data.get("workload") or {}).get("pin") if isinstance(data, dict) else None
    if isinstance(pin, dict) and pin.get("chosen"):
        _pins[fp] = {"pin": pin, "until": time.time() + float(pin.get("ttl_s") or 0)}
    elif not screened:
        _pins.pop(fp, None)


def reset_pins() -> None:
    _pins.clear()


def route_prompt(messages: list[Any], mode: str) -> Optional[str]:
    """The text Burgr may read for this request, or None to skip asking it.

    "full": every message, as before. "system_only": the system prompt only (None if there is none).
    Anything else, including "none": nothing.
    """
    if mode == "full":
        text = "\n".join(str(item.get("content") or "") for item in messages if isinstance(item, dict)).strip()
    elif mode == "system_only":
        text = "\n".join(
            str(item.get("content") or "")
            for item in messages
            if isinstance(item, dict) and item.get("role") == "system"
        ).strip()
    else:
        return None
    return text or None


_goal: Optional[str] = None
_last: dict[str, Any] = {}
# One entry per routing decision in the current request.
_call_log: ContextVar[Optional[list[dict[str, Any]]]] = ContextVar("burgr_call_log", default=None)


def goal_label(goal: str) -> str:
    return GOAL_LABELS.get(goal, GOAL_LABELS["balanced"])


def get_goal() -> str:
    if _goal in GOALS:
        return _goal
    configured = (get_settings().burgr_goal or "balanced").strip().lower()
    return configured if configured in GOALS else "balanced"


def set_goal(goal: str) -> str:
    global _goal
    cleaned = (goal or "").strip().lower()
    if cleaned not in GOALS:
        raise ValueError("goal must be balanced, cost, quality, speed, or custom")
    _goal = cleaned
    return _goal


def prompt_check_enabled() -> bool:
    return _prompt_check


def set_prompt_check(enabled: Optional[bool]) -> bool:
    global _prompt_check
    if enabled is not None:
        _prompt_check = bool(enabled)
    return _prompt_check


def get_mix() -> dict[str, Any]:
    return dict(_mix)


def set_mix(mix: dict[str, Any]) -> dict[str, Any]:
    """Weights are percents. Empty limits mean Burgr applies no hard cutoff."""
    quality = int(mix.get("quality") if mix.get("quality") is not None else _mix["quality"])
    cost = int(mix.get("cost") if mix.get("cost") is not None else _mix["cost"])
    speed = int(mix.get("speed") if mix.get("speed") is not None else _mix["speed"])
    if quality < 0 or cost < 0 or speed < 0:
        raise ValueError("quality, cost, and speed weights must be 0 or higher")
    _mix["quality"] = quality
    _mix["cost"] = cost
    _mix["speed"] = speed
    for key in ("max_cost", "max_latency_ms", "min_context", "min_score"):
        raw = mix.get(key) if key in mix else _mix[key]
        if raw is None or raw == "":
            _mix[key] = None
            continue
        _mix[key] = float(raw)
    return get_mix()


def last_decision() -> dict[str, Any]:
    """This request's latest routing decision (per request, so concurrent requests never see each other's)."""
    calls = _call_log.get()
    if calls:
        return dict(calls[-1])
    return dict(_last)


def enabled() -> bool:
    return bool((get_settings().burgr_api_key or "").strip())


def _bare(model: str) -> str:
    text = (model or "").strip().lower()
    if "/" in text:
        text = text.split("/", 1)[1]
    return text


def _compact(value: str) -> str:
    return "".join(ch for ch in _bare(value) if ch.isalnum())


def match_candidate(chosen_model: str, candidates: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    want = _bare(chosen_model)
    want_compact = _compact(chosen_model)
    if not want and not want_compact:
        return None
    for candidate in candidates:
        for field in ("model", "slug", "label"):
            text = str(candidate.get(field) or "")
            if want and _bare(text) == want:
                return candidate
            if want_compact and _compact(text) == want_compact:
                return candidate
    return None


def _merge_catalog(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Request chain first, then every keyed catalog model (gpt-5.4-nano included)."""
    from app.llm.model_presets import keyed_preset_overrides

    merged: list[dict[str, Any]] = []
    seen: set[str] = set()
    for candidate in list(candidates) + keyed_preset_overrides():
        if not isinstance(candidate, dict):
            continue
        key = _bare(str(candidate.get("model") or "")) or _compact(str(candidate.get("slug") or ""))
        if not key or key in seen:
            continue
        seen.add(key)
        merged.append(candidate)
    return merged


def _log() -> list[dict[str, Any]]:
    current = _call_log.get()
    if current is None:
        current = []
        _call_log.set(current)
    return current


def _remember(payload: dict[str, Any]) -> None:
    global _last
    _last = payload
    _log().append(dict(payload))


def note_model_used(model: str) -> None:
    """Record the catalog model that was actually called after routing."""
    used = (model or "").strip()
    if not used:
        return
    calls = _log()
    if calls and not calls[-1].get("model_used"):
        calls[-1]["model_used"] = used
        _last["model_used"] = used
        return
    entry = {"model_used": used, "goal": get_goal(), "goal_label": goal_label(get_goal())}
    _remember(entry)


def routing_snapshot() -> Optional[dict[str, Any]]:
    """What Burgr returned, and which catalog model this request actually called."""
    calls = [dict(item) for item in (_call_log.get() or []) if isinstance(item, dict)]
    if not calls:
        return None
    last = calls[-1]
    burgr_model = next((item.get("burgr_model") for item in reversed(calls) if item.get("burgr_model")), None)
    model_used = next((item.get("model_used") for item in reversed(calls) if item.get("model_used")), None)
    applied = bool(next((item.get("applied") for item in reversed(calls) if "applied" in item), False))
    if not burgr_model and last.get("status") == "catalog":
        note = "Burgr did not return a model. The catalog model was called."
    elif applied and (last.get("goal") or get_goal()) == "cost":
        note = "Burgr priced your catalog models. This goal called the one with the lowest price."
    elif applied and (last.get("goal") or get_goal()) == "speed":
        note = "Burgr ranked your catalog models by speed. This goal called its fastest pick."
    elif applied and (last.get("goal") or get_goal()) == "quality":
        note = "Burgr scored your catalog models. This goal called the one with the highest score."
    elif applied and (last.get("goal") or get_goal()) == "custom":
        note = "Custom mix used Burgr's score, price, and speed numbers on your catalog."
    elif applied:
        note = "Burgr's balanced pick from your catalog was called."
    elif burgr_model and model_used:
        note = "Burgr returned a model that is not in this tenant's catalog, so the catalog model was called."
    elif burgr_model:
        note = "Burgr returned a model. The catalog call did not finish."
    else:
        note = "The catalog model was called."
    return {
        "goal": last.get("goal") or get_goal(),
        "goal_label": last.get("goal_label") or goal_label(get_goal()),
        "burgr_model": burgr_model,
        "burgr_use_case": last.get("use_case") or None,
        "model_used": model_used,
        "burgr_model_used": applied,
        "tools_sent": bool(next((item.get("tools_sent") for item in reversed(calls) if "tools_sent" in item), False)),
        "prompt_check": next((item.get("prompt_check") for item in reversed(calls) if "prompt_check" in item), None),
        "prompt_warnings": next((item.get("prompt_warnings") for item in reversed(calls) if item.get("prompt_warnings")), []) or [],
        "note": note,
        "mix": get_mix() if (last.get("goal") or get_goal()) == "custom" else None,
        "retires": next((item.get("retires") for item in reversed(calls) if item.get("retires")), None),
        "days_left": next((item.get("days_left") for item in reversed(calls) if item.get("days_left") is not None), None),
        "retirement_warnings": next((item.get("retirement_warnings") for item in reversed(calls) if item.get("retirement_warnings")), []) or [],
        "calls": calls,
    }


# Our button names -> the names Burgr's API accepts (https://burgr.ai/#/docs, "Preferences").
# Burgr ignores values it does not know, so a wrong name does not fail: it silently becomes the default goal.
_API_GOAL = {"balanced": "balanced", "cost": "cost", "quality": "quality", "speed": "fastest", "custom": "custom"}


def build_preferences(
    goal: str,
    mix: dict[str, Any],
    names: list[str],
    *,
    prompt_check: bool,
    providers: Optional[list[str]] = None,
    private: str = "off",
    exclude: Optional[list[str]] = None,
    retirement_buffer_days: int = 0,
) -> dict[str, Any]:
    """The `preferences` object for POST /v1/route, using the field names in Burgr's documentation.

    Custom weights and limits belong under `criteria` (quality_weight, cost_weight, speed_weight, min_score,
    max_cost_per_request, max_latency_ms, min_context_tokens). Top-level fields with other names are ignored.
    """
    api_goal = _API_GOAL.get(goal, "balanced")
    preferences: dict[str, Any] = {
        "goal": api_goal,
        # providers keeps the decision on Azure / OpenAI-compatible hosts the catalog already calls.
        "providers": list(providers) if providers else ["azure", "openai"],
        "models": list(names),
    }
    if api_goal == "custom":
        criteria: dict[str, Any] = {
            "quality_weight": mix["quality"],
            "cost_weight": mix["cost"],
            "speed_weight": mix["speed"],
        }
        for ours, theirs in (
            ("max_cost", "max_cost_per_request"),
            ("max_latency_ms", "max_latency_ms"),
            ("min_context", "min_context_tokens"),
            ("min_score", "min_score"),
        ):
            if mix.get(ours) is not None:
                criteria[theirs] = mix[ours]
        preferences["criteria"] = criteria
    if private == "only":
        # Keep the request on our own models. Burgr then ranks only those (and drops them if tools are sent).
        preferences["private_only"] = True
        preferences.pop("providers", None)
        preferences.pop("models", None)
    elif private == "allow":
        preferences["include_private"] = True
    if exclude:
        preferences["exclude"] = list(exclude)
    if retirement_buffer_days and retirement_buffer_days > 0:
        preferences["retirement_buffer_days"] = int(retirement_buffer_days)
    if prompt_check:
        # Let the request through. Burgr records findings; it does not block.
        preferences["compliance"] = True
    return preferences


async def pick_candidate(
    messages: list[dict[str, str]],
    candidates: list[dict[str, Any]],
    tools: Optional[list[Any]] = None,
) -> Optional[dict[str, Any]]:
    """Return the catalog override Burgr chose, or None to keep catalog order."""
    from app.llm import gateway_context, private_models

    settings = get_settings()
    key = (settings.burgr_api_key or "").strip()
    usable = _merge_catalog(candidates)
    goal = get_goal()
    if not key or not usable:
        return None

    ctx = gateway_context.current()
    private = private_models.mode(settings, ctx.tenant_id if ctx else None)
    mode = gateway_context.content_mode(settings)
    from app.llm import tenant_policy

    tenant_id = ctx.tenant_id if ctx else None
    screened = bool(tenant_policy.override(tenant_id, "prompt_check", prompt_check_enabled()))   # a pinned call is not screened, so a screened request always asks
    pin_on = bool(tenant_policy.override(tenant_id, "burgr_pin_enabled", settings.burgr_pin_enabled))
    fp = fingerprint(messages, tools) if pin_on else None
    held = _held_pin(fp) if not screened else None
    catalog_model = _bare(str(usable[0].get("model") or ""))

    data: Optional[dict[str, Any]] = None
    status_if_unused = "catalog"
    pinned = False
    if held and time.time() < held["until"] and random.random() >= float(held["pin"].get("recheck") or 0):
        data = {"chosen": held["pin"]["chosen"], "fallback": held["pin"].get("fallback") or []}
        pinned = True
    else:
        prompt = route_prompt(messages, mode)
        if not prompt:
            # Policy says Burgr may not read this request (or there is nothing it may read): keep the catalog order.
            _remember({
                "goal": goal, "goal_label": goal_label(goal), "status": "skipped_by_policy", "content_mode": mode,
                "burgr_model": None, "applied": False, "catalog_model": catalog_model,
            })
            return None
        if breaker_is_open():
            if held:        # an old pin is a better guess than the default (Burgr guide, "When Burgr is unreachable")
                data = {"chosen": held["pin"]["chosen"], "fallback": held["pin"].get("fallback") or []}
                pinned = True
            else:
                _remember({
                    "goal": goal, "goal_label": goal_label(goal), "status": "breaker_open", "content_mode": mode,
                    "burgr_model": None, "applied": False, "catalog_model": catalog_model,
                })
                return None
        else:
            names = []
            for candidate in usable:
                bare = _bare(str(candidate.get("model") or "")) or _compact(str(candidate.get("slug") or ""))
                if bare and bare not in names:
                    names.append(bare)
            # Ask Burgr to choose inside this catalog. providers keeps the decision on Azure / OpenAI-compatible
            # hosts the catalog already calls; our own models join only when the policy allows (private mode).
            preferences = build_preferences(
                goal, get_mix(), names, prompt_check=screened, private=private,
                exclude=[x.strip() for x in (settings.burgr_exclude or "").split(",") if x.strip()],
                retirement_buffer_days=int(settings.burgr_retirement_buffer_days or 0),
            )
            body = {"prompt": prompt, "preferences": preferences}
            if tools:
                body["tools"] = tools
            url = (settings.burgr_api_base or "https://burgr.ai").rstrip("/") + "/v1/route"
            try:
                async with httpx.AsyncClient(timeout=float(settings.burgr_timeout_seconds or 1.5)) as client:
                    response = await client.post(
                        url,
                        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                        json=body,
                    )
                    response.raise_for_status()
                    data = response.json()
                _breaker_success()
                _store_pin(fp, data, screened=screened)
            except Exception as exc:
                _breaker_failure()
                status = getattr(getattr(exc, "response", None), "status_code", None)
                logger.warning(
                    "burgr_route_failed",
                    extra={"error_type": type(exc).__name__, "status_code": status, "url": url},
                )
                if held:
                    data = {"chosen": held["pin"]["chosen"], "fallback": held["pin"].get("fallback") or []}
                    pinned = True
                else:
                    _remember({
                        "goal": goal,
                        "goal_label": goal_label(goal),
                        "status": "catalog",
                        "burgr_model": None,
                        "applied": False,
                        "catalog_model": catalog_model,
                    })
                    return None

    use_case = ""
    if isinstance(data, dict):
        use_case = str(data.get("use_case_label") or data.get("use_case") or "")
    ranked = _ranked_catalog_options(data if isinstance(data, dict) else {}, usable)
    # Keep Burgr's ranking so the gateway can fail over in Burgr's order (its `chosen`, then its `fallback` list).
    ranked_candidates.set([{k: v for k, v in row.items() if k in _CALL_FIELDS} for row in ranked])
    matched = _option_for_goal(ranked, goal)
    top_name = ""
    if ranked:
        top_name = str(ranked[0].get("burgr_name") or "")
    workload = (data or {}).get("workload") if isinstance(data, dict) else None
    base = {
        "goal": goal,
        "goal_label": goal_label(goal),
        "burgr_model": (matched or {}).get("burgr_name") or top_name or None,
        "use_case": use_case,
        "applied": matched is not None,
        "catalog_model": _bare(str((matched or usable[0]).get("model") or "")),
        "tools_sent": bool(tools),
        "content_mode": mode,
        "private_mode": private,
        "pinned": pinned,
        "workload": (workload or {}).get("id") if isinstance(workload, dict) else None,
        "why": [str(reason)[:200] for reason in ((data or {}).get("why") or [])[:5]] if isinstance(data, dict) else [],
        "prompt_check": "allow" if screened else "off",
        "prompt_warnings": _prompt_warnings(data if isinstance(data, dict) else {}),
        "retires": (matched or {}).get("retires"),
        "days_left": (matched or {}).get("days_left"),
        "retirement_warnings": (matched or {}).get("retirement_warnings") or [],
    }
    if matched is None:
        base["status"] = status_if_unused
        _remember(base)
        return None
    base["status"] = "pinned" if pinned else "routed"
    _remember(base)
    return matched


async def preview_route(messages: list[dict[str, str]], *, tenant_id: Optional[str]) -> dict[str, Any]:
    """Ask Burgr which model it would pick for `messages` for this tenant, without calling any model.

    A dry run for the staff console. It uses the same preferences the real calls use (goal, our models according to this
    tenant's policy, exclusions, retirement buffer) but ignores pins, the breaker and the content mode, because the
    caller passes a fixed sample with no customer data. Never returns a key or an address.
    """
    from app.llm import gateway_context, private_models

    settings = get_settings()
    key = (settings.burgr_api_key or "").strip()
    if not key:
        return {"status": "no_key", "message": "Burgr is not configured (no API key)."}
    private = private_models.mode(settings, tenant_id)
    usable = _merge_catalog([])
    if not usable and private != "only":
        return {"status": "no_models", "message": "No catalog model has an API key, so there is nothing for Burgr to choose from."}
    names: list[str] = []
    for candidate in usable:
        bare = _bare(str(candidate.get("model") or "")) or _compact(str(candidate.get("slug") or ""))
        if bare and bare not in names:
            names.append(bare)
    goal = get_goal()
    preferences = build_preferences(
        goal, get_mix(), names, prompt_check=False, private=private,
        exclude=[x.strip() for x in (settings.burgr_exclude or "").split(",") if x.strip()],
        retirement_buffer_days=int(settings.burgr_retirement_buffer_days or 0),
    )
    prompt = "\n".join(str(m.get("content") or "") for m in messages if isinstance(m, dict)).strip()
    url = (settings.burgr_api_base or "https://burgr.ai").rstrip("/") + "/v1/route"
    try:
        async with httpx.AsyncClient(timeout=max(3.0, float(settings.burgr_timeout_seconds or 1.5))) as client:
            response = await client.post(
                url, headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={"prompt": prompt, "preferences": preferences},
            )
            response.raise_for_status()
            data = response.json()
    except Exception as exc:
        return {"status": "burgr_unavailable", "message": "Burgr did not answer.", "error_type": type(exc).__name__}

    previous = gateway_context.current()
    gateway_context.bind(tenant_id=tenant_id, intent=None)      # so our own models are allowed or not by this tenant's policy
    try:
        ranked = _ranked_catalog_options(data if isinstance(data, dict) else {}, usable)
    finally:
        if previous is None:
            gateway_context.clear()
        else:
            gateway_context.bind(tenant_id=previous.tenant_id, intent=previous.intent)

    rows = []
    for index, row in enumerate(ranked):
        rows.append({
            "role": "chosen" if index == 0 else "fallback",
            "name": row.get("burgr_name"),
            "model": _bare(str(row.get("model") or "")),
            "slug": row.get("slug"),
            "label": row.get("label"),
            "own_model": bool(row.get("private_key")),
            "score": row.get("burgr_score"),
            "estimated_cost": row.get("burgr_cost"),
            "retires": row.get("retires"),
            "days_left": row.get("days_left"),
            "warnings": row.get("retirement_warnings") or [],
        })
    offered = [data.get("chosen")] + list(data.get("fallback") or []) if isinstance(data, dict) else []
    mapped = {r["name"] for r in rows}
    unmapped = [str(o.get("name") or o.get("model")) for o in offered if isinstance(o, dict) and str(o.get("name") or o.get("model")) not in mapped][:5]
    return {
        "status": "ok",
        "goal": goal_label(goal),
        "private_mode": private,
        "use_case": str((data or {}).get("use_case_label") or (data or {}).get("use_case") or "") if isinstance(data, dict) else "",
        "why": [str(r)[:200] for r in ((data or {}).get("why") or [])[:6]] if isinstance(data, dict) else [],
        "ranking": rows,
        "not_callable": unmapped,
    }


def _prompt_warnings(data: dict[str, Any]) -> list[dict[str, Any]]:
    """Short findings from Burgr's let-through prompt check. No prompt text."""
    compliance = data.get("compliance") if isinstance(data.get("compliance"), dict) else {}
    checks = compliance.get("checks") if isinstance(compliance.get("checks"), list) else []
    by_id = {str(item.get("id")): item for item in checks if isinstance(item, dict)}
    warnings: list[dict[str, Any]] = []
    for severity, ids in (("flag", compliance.get("flagged") or []), ("warn", compliance.get("warned") or [])):
        if not isinstance(ids, list):
            continue
        for check_id in ids:
            item = by_id.get(str(check_id), {})
            evidence = item.get("evidence") if isinstance(item.get("evidence"), list) else []
            warnings.append({
                "severity": severity,
                "id": str(check_id),
                "title": str(item.get("title") or check_id),
                "action": str(item.get("action") or ""),
                "evidence": [str(piece) for piece in evidence[:3]],
            })
    return warnings


def _ranked_catalog_options(data: dict[str, Any], usable: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Burgr's chosen model, then its fallbacks, kept only when we can call them."""
    rows: list[dict[str, Any]] = []
    seen: set[str] = set()
    offered = [data.get("chosen")]
    offered.extend(data.get("fallback") or [])
    for item in offered:
        if not isinstance(item, dict):
            continue
        name = str(item.get("model") or item.get("name") or "")
        if str(item.get("provider") or "") == "private":
            # One of our own models (Burgr key private/<slug>): the address book says where to call it. Only when this
            # request may use them at all (a pin or an answer from before the setting changed must not slip through).
            from app.llm import gateway_context, private_models

            ctx = gateway_context.current()
            if private_models.mode(get_settings(), ctx.tenant_id if ctx else None) == "off":
                continue
            matched = private_models.resolve(item, get_settings())
            if matched is None:
                continue
            key = str(matched["private_key"])
        else:
            matched = match_candidate(name, usable)
            if matched is None:
                continue
            key = _bare(str(matched.get("model") or ""))
        if not key or key in seen:
            continue
        seen.add(key)
        row = {k: v for k, v in matched.items() if k in _CALL_FIELDS}
        row["slug"] = matched.get("slug")
        row["label"] = matched.get("label")
        row["burgr_name"] = str(item.get("name") or name)
        row["retires"] = item.get("retires") or None
        row["days_left"] = item.get("days_left")
        warnings = item.get("warnings")
        if isinstance(warnings, list):
            row["retirement_warnings"] = [str(entry) for entry in warnings if entry][:5]
        elif warnings:
            row["retirement_warnings"] = [str(warnings)]
        else:
            row["retirement_warnings"] = []
        try:
            row["burgr_score"] = float(item.get("score") or 0)
        except (TypeError, ValueError):
            row["burgr_score"] = 0.0
        try:
            row["burgr_cost"] = float(item.get("est_cost") or 0)
        except (TypeError, ValueError):
            row["burgr_cost"] = 0.0
        context = item.get("context") or item.get("context_window")
        try:
            row["burgr_context"] = float(context) if context is not None else None
        except (TypeError, ValueError):
            row["burgr_context"] = None
        latency = item.get("latency_ms") or item.get("expected_latency_ms")
        try:
            row["burgr_latency_ms"] = float(latency) if latency is not None else None
        except (TypeError, ValueError):
            row["burgr_latency_ms"] = None
        rows.append(row)
    return rows


def _option_for_goal(rows: list[dict[str, Any]], goal: str) -> Optional[dict[str, Any]]:
    """Use Burgr's own score and price. The button picks which of those numbers wins."""
    if not rows:
        return None
    if goal == "quality":
        return max(rows, key=lambda row: (row.get("burgr_score") or 0, -(row.get("burgr_cost") or 0)))
    if goal == "cost":
        return min(rows, key=lambda row: (row.get("burgr_cost") or 0, -(row.get("burgr_score") or 0)))
    if goal == "custom":
        # Burgr already ranked by our weights (sent under `criteria`); keep its order, within our limits.
        allowed = _within_mix(rows, get_mix())
        return allowed[0] if allowed else None
    # balanced and speed ("fastest"): Burgr's own ranking is the answer. Latency is not in the numbers it returns,
    # so re-sorting here by cost (as this code once did for speed) would throw the decision away.
    return rows[0]


def _within_mix(rows: list[dict[str, Any]], mix: dict[str, Any]) -> list[dict[str, Any]]:
    kept: list[dict[str, Any]] = []
    for row in rows:
        if mix.get("max_cost") is not None and (row.get("burgr_cost") or 0) > float(mix["max_cost"]):
            continue
        if mix.get("min_score") is not None and (row.get("burgr_score") or 0) < float(mix["min_score"]):
            continue
        if mix.get("min_context") is not None and row.get("burgr_context") is not None:
            if float(row["burgr_context"]) < float(mix["min_context"]):
                continue
        if mix.get("max_latency_ms") is not None and row.get("burgr_latency_ms") is not None:
            if float(row["burgr_latency_ms"]) > float(mix["max_latency_ms"]):
                continue
        kept.append(row)
    return kept


def _mix_value(row: dict[str, Any]) -> float:
    """Higher is better. Weights are the catalog sliders; numbers are Burgr's."""
    mix = get_mix()
    return (
        float(mix.get("quality") or 0) * float(row.get("burgr_score") or 0)
        - float(mix.get("cost") or 0) * float(row.get("burgr_cost") or 0) * 1000
        - float(mix.get("speed") or 0) * float(row.get("burgr_latency_ms") or row.get("burgr_cost") or 0)
    )


def public_status() -> dict[str, Any]:
    goal = get_goal()
    return {
        "enabled": enabled(),
        "goal": goal,
        "goal_label": goal_label(goal),
        "goals": [{"id": item, "label": GOAL_LABELS[item]} for item in GOALS],
        "mix": get_mix(),
        "prompt_check": prompt_check_enabled(),
        "timeout_seconds": float(get_settings().burgr_timeout_seconds or 1.5),
        "content_mode": get_settings().burgr_content_mode,
        "breaker_open": breaker_is_open(),
        "last": last_decision(),
    }


def suggest_with_tools_sync(
    messages: list[dict[str, str]],
    candidates: list[dict[str, Any]],
    tools: Optional[list[Any]] = None,
) -> Optional[dict[str, Any]]:
    """Same routing decision as pick_candidate, for sync tool loops (FTL)."""
    import asyncio

    return asyncio.run(pick_candidate(messages, candidates, tools=tools))


def apply_routed_config(config: dict[str, Any], routed: Optional[dict[str, Any]]) -> dict[str, Any]:
    if not routed or not routed.get("model"):
        return config
    merged = dict(config)
    merged["model"] = routed.get("model") or merged.get("model")
    if routed.get("api_base"):
        merged["api_base"] = routed["api_base"]
    if routed.get("api_key"):
        merged["api_key"] = routed["api_key"]
    if "api_version" in routed:
        merged["api_version"] = routed.get("api_version") or ""
    return merged
