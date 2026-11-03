"""Per-request facts the AI gateway needs: which tenant, which kind of work, and how much Burgr may read.

Set once per request (the chat handler), read wherever a model is called. A ContextVar, so concurrent requests
never see each other's values.

How much of a request Burgr may read (Burgr's guide: it receives the prompt or messages and does not keep them, but
it is still a third party reading customer text, so this is a per-customer decision, plan section 23.5):
  * "full"        everything, as before
  * "system_only" the system prompt only: enough to judge the kind of task, not the customer's document
  * "none"        never call Burgr; the catalog order is used
`BURGR_NO_CONTENT_TENANTS` lists tenants that always get "none" (for example the Canada-only group S).
An unrecognised mode means "none": a typo must never send more data.
"""
from __future__ import annotations

import re
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any, Optional

VALID_MODES = ("full", "system_only", "none")


@dataclass(frozen=True)
class GatewayContext:
    tenant_id: Optional[str] = None
    intent: Optional[str] = None


_current: ContextVar[Optional[GatewayContext]] = ContextVar("agents_gateway_context", default=None)


def bind(*, tenant_id: Optional[str], intent: Optional[str]) -> GatewayContext:
    ctx = GatewayContext(tenant_id=(tenant_id or "").strip() or None, intent=(intent or "").strip() or None)
    _current.set(ctx)
    return ctx


def current() -> Optional[GatewayContext]:
    return _current.get()


def clear() -> None:
    _current.set(None)


def _tenant_set(value: str) -> set[str]:
    return {item.strip().lower() for item in re.split(r"[,\s;]+", value or "") if item.strip()}


def content_mode(settings: Any = None) -> str:
    """How much of this request Burgr may read: "full", "system_only" or "none"."""
    if settings is None:
        from app.config import get_settings

        settings = get_settings()
    ctx = _current.get()
    if ctx and ctx.tenant_id and ctx.tenant_id.lower() in _tenant_set(getattr(settings, "burgr_no_content_tenants", "")):
        return "none"
    from app.llm import tenant_policy

    mode = (
        tenant_policy.override(ctx.tenant_id if ctx else None, "burgr_content_mode", None)
        or getattr(settings, "burgr_content_mode", "full")
        or "full"
    )
    mode = str(mode).strip().lower()
    return mode if mode in VALID_MODES else "none"
