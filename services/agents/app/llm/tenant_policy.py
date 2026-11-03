"""Per-customer gateway policy: what staff set for one tenant on top of the global gateway settings.

A tenant's value, when set, wins over the global setting for that tenant only (and never over the hard lists such as
BURGR_NO_CONTENT_TENANTS, which stay in force). Nothing set means the global setting applies. Saved by the staff console
(app/llm/gateway_tenants.py) and read at the moment a model is called, so a change is live at once.
"""
from __future__ import annotations

from typing import Any, Optional

EDITABLE: dict[str, dict[str, Any]] = {
    "llm_answer_check_mode": {
        "label": "Smart retry (answer checks)", "type": "enum", "values": ["off", "shadow", "enforce"],
        "help": "Only calls that ask for checks (invoice extraction today). shadow records failures; enforce retries, then moves to the next model.",
    },
    "prompt_check": {
        "label": "Governance screen", "type": "bool",
        "help": "Burgr screens each prompt (personal data, security and 13 other checks) and records findings; it never blocks. Burgr gives no pins while this is on.",
    },
    "burgr_content_mode": {
        "label": "What Burgr may read", "type": "enum", "values": ["full", "system_only", "none"],
        "help": "full: all messages. system_only: the system prompt only. none: never ask Burgr (the configured models are used).",
    },
    "burgr_private_models": {
        "label": "Our own models", "type": "enum", "values": ["off", "allow", "only"],
        "help": "off: cloud models only. allow: Burgr may pick our own boxes. only: stay on our own boxes.",
    },
    "burgr_pin_enabled": {
        "label": "Reuse pins from Burgr", "type": "bool",
        "help": "Skip the Burgr lookup for tasks pinned in Burgr's console.",
    },
}

_by_tenant: dict[str, dict[str, Any]] = {}


def _key(tenant_id: Optional[str]) -> str:
    return (tenant_id or "").strip().lower()


def set_all(data: dict[str, dict[str, Any]]) -> None:
    """Replace everything (used when the saved policy is loaded at start-up)."""
    _by_tenant.clear()
    for tenant, values in (data or {}).items():
        clean = {k: v for k, v in (values or {}).items() if k in EDITABLE and v is not None}
        if _key(tenant) and clean:
            _by_tenant[_key(tenant)] = clean


def all_policies() -> dict[str, dict[str, Any]]:
    return {t: dict(v) for t, v in _by_tenant.items()}


def get(tenant_id: Optional[str]) -> dict[str, Any]:
    return dict(_by_tenant.get(_key(tenant_id), {}))


def override(tenant_id: Optional[str], name: str, default: Any) -> Any:
    """This tenant's value for `name`, or `default` when staff set nothing for it."""
    value = _by_tenant.get(_key(tenant_id), {}).get(name)
    return default if value is None else value


def validate(values: dict[str, Any]) -> dict[str, Any]:
    """Check staff input. A value of null clears that tenant setting (the global setting applies again)."""
    clean: dict[str, Any] = {}
    for name, value in (values or {}).items():
        spec = EDITABLE.get(name)
        if spec is None:
            raise ValueError(f"{name}: not a tenant setting")
        if value is None:
            clean[name] = None
        elif spec["type"] == "bool":
            if not isinstance(value, bool):
                raise ValueError(f"{name}: must be true or false")
            clean[name] = value
        else:
            text = str(value).strip().lower()
            if text not in spec["values"]:
                raise ValueError(f"{name}: must be one of {', '.join(spec['values'])}")
            clean[name] = text
    return clean


def update(tenant_id: str, values: dict[str, Any]) -> dict[str, Any]:
    """Apply validated values (null clears one). Returns the tenant's policy afterwards."""
    key = _key(tenant_id)
    if not key:
        raise ValueError("tenant_id is required")
    current = dict(_by_tenant.get(key, {}))
    for name, value in values.items():
        if value is None:
            current.pop(name, None)
        else:
            current[name] = value
    if current:
        _by_tenant[key] = current
    else:
        _by_tenant.pop(key, None)
    return dict(current)


def reset() -> None:
    _by_tenant.clear()
