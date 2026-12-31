"""Validation, model resolution and test-connection for tenant BYO models."""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import socket
import time
from dataclasses import replace
from typing import Any, Awaitable, Callable, Optional
from urllib.parse import urlsplit

from app.agent_builder.byo import entra
from app.agent_builder.byo.repo import ByoModelRepository, ByoModelSecret
from app.agent_builder.runner.model import (
    ModelConfig, ModelError, ModelRequest, ModelResolutionError, ResolvedModel, redact,
)

logger = logging.getLogger("orchestrator.agent_builder.byo")

PROVIDERS = ("azure-openai", "openai-compatible")
API_STYLES = ("chat", "responses")
EFFORTS = ("none", "low", "medium", "high")
_DEPLOY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/\-]{0,127}$")
_VERSION_RE = re.compile(r"^[0-9A-Za-z.\-]{0,40}$")


class ByoValidationError(ValueError):
    pass


def _blocked_ip(ip: ipaddress._BaseAddress) -> bool:
    return bool(ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified)


def validate_endpoint(url: str, *, allow_private: bool = False) -> str:
    """https URL without credentials; literal private/loopback/link-local hosts (cloud metadata included) are refused unless
    allowed by configuration. DNS names are checked again at test time (``check_resolved_host``)."""
    u = (url or "").strip()
    parts = urlsplit(u)
    if parts.scheme not in ("https", "http") or not parts.hostname:
        raise ByoValidationError("endpoint must be a full URL such as https://my-resource.openai.azure.com")
    if parts.scheme == "http" and not allow_private:
        raise ByoValidationError("endpoint must use https")
    if parts.username or parts.password:
        raise ByoValidationError("endpoint must not contain credentials")
    if parts.query or parts.fragment:
        raise ByoValidationError("endpoint must not contain a query string or fragment")
    host = parts.hostname.lower()
    if not allow_private:
        if host in ("localhost",) or host.endswith((".localhost", ".local", ".internal")):
            raise ByoValidationError("endpoint host is not allowed")
        try:
            ip = ipaddress.ip_address(host)
        except ValueError:
            ip = None  # a DNS name
        if ip is not None and _blocked_ip(ip):
            raise ByoValidationError("endpoint must not point at a private or loopback address")
    return u.rstrip("/")


async def check_resolved_host(url: str, *, allow_private: bool = False) -> None:
    """Refuse a name that resolves to a private address (SSRF guard for test-connection)."""
    if allow_private:
        return
    host = urlsplit(url).hostname or ""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except OSError:
        raise ByoValidationError("endpoint host does not resolve") from None
    for info in infos:
        if _blocked_ip(ipaddress.ip_address(info[4][0])):
            raise ByoValidationError("endpoint resolves to a private or loopback address")


def validate_fields(f: dict[str, Any], *, allow_private: bool, partial: bool = False) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "label" in f or not partial:
        label = str(f.get("label") or "").strip()
        if not 1 <= len(label) <= 80:
            raise ByoValidationError("label is required (1-80 characters)")
        out["label"] = label
    if "provider" in f or not partial:
        if f.get("provider") not in PROVIDERS:
            raise ByoValidationError(f"provider must be one of {', '.join(PROVIDERS)}")
        out["provider"] = f["provider"]
    if "endpoint" in f or not partial:
        out["endpoint"] = validate_endpoint(str(f.get("endpoint") or ""), allow_private=allow_private)
    if "deployment" in f or not partial:
        dep = str(f.get("deployment") or "").strip()
        if not _DEPLOY_RE.match(dep):
            raise ByoValidationError("deployment/model name is required (letters, digits, . _ : / -)")
        out["deployment"] = dep
    if "api_version" in f:
        v = str(f.get("api_version") or "").strip()
        if not _VERSION_RE.match(v):
            raise ByoValidationError("api_version has invalid characters")
        out["api_version"] = v
    if "api_style" in f:
        if f["api_style"] not in API_STYLES:
            raise ByoValidationError("api_style must be chat or responses")
        out["api_style"] = f["api_style"]
    if "reasoning_effort" in f:
        eff = f["reasoning_effort"] or None
        if eff is not None and eff not in EFFORTS:
            raise ByoValidationError("reasoning_effort must be none, low, medium or high")
        out["reasoning_effort"] = eff
    if "is_reasoning_model" in f:
        v = f["is_reasoning_model"]
        if v is not None and not isinstance(v, bool):
            raise ByoValidationError("is_reasoning_model must be true, false or null")
        out["is_reasoning_model"] = v
    if "enabled" in f:
        out["enabled"] = bool(f["enabled"])
    return out


def validate_api_key(key: Optional[str]) -> Optional[str]:
    if key is None:
        return None
    k = str(key).strip()
    if not 8 <= len(k) <= 512 or re.search(r"\s", k):
        raise ByoValidationError("api_key must be 8-512 characters without spaces")
    return k


def to_resolved(m: ByoModelSecret) -> ResolvedModel:
    """Concrete model config for the runner. No fallbacks on purpose: the tenant's data must not move to a platform model."""
    prefix = "azure/" if m.provider == "azure-openai" else "openai/"
    cfg = ModelConfig(
        model=f"{prefix}{m.deployment}", api_base=m.endpoint, api_version=m.api_version, api_key=m.api_key, preset=None,
        api_style=m.api_style, reasoning_effort=m.reasoning_effort, is_reasoning_model=m.is_reasoning_model,
    )
    return ResolvedModel(label=f"tenant_byo:{m.deployment}", primary=cfg, fallbacks=[])


async def resolve_model(m: ByoModelSecret) -> ResolvedModel:
    """``to_resolved``, with an Entra ID credential exchanged for a short-lived token."""
    resolved = to_resolved(m)
    if not entra.is_entra(m.api_key):
        return resolved
    entra.check(m.provider, m.endpoint, m.api_key)
    cfg = replace(resolved.primary, api_key=await entra.token(m.api_key), key_is_token=True)
    return replace(resolved, primary=cfg)


ByoProvider = Callable[[str], Awaitable[Optional[ResolvedModel]]]


def make_byo_provider(pool_for_tenant: Callable[[str], Awaitable[Any]], box: Any) -> ByoProvider:
    """``async (tenant_id) -> ResolvedModel | None`` for ``TenantDefaultResolver(byo_provider=...)``.

    None = the tenant has no default BYO model. A default that cannot be decrypted raises ``ModelResolutionError`` (fail
    closed, no silent switch to a platform model, which would send the tenant's data to a provider it did not choose)."""
    from app.agent_builder.byo.crypto import SecretError

    async def provider(tenant_id: str) -> Optional[ResolvedModel]:
        pool = await pool_for_tenant(tenant_id)
        try:
            m = await ByoModelRepository(pool, tenant_id, box).get_default_for_resolution()
        except SecretError as exc:
            raise ModelResolutionError(f"the tenant's default model key cannot be used: {exc}") from None
        if m is None:
            return None
        if not m.api_key:
            raise ModelResolutionError("the tenant's default model has no API key")
        try:
            return await resolve_model(m)
        except entra.EntraError as exc:
            raise ModelResolutionError(f"the tenant's default model cannot sign in: {exc}") from None

    return provider


async def test_connection(
    repo: ByoModelRepository, model_id: str, *, allow_private: bool = False, timeout_s: float = 15.0,
    client_factory: Optional[Callable[[ResolvedModel], Any]] = None,
) -> dict[str, Any]:
    """One tiny call with a short timeout. Returns ``{ok, error, latency_ms}``; the error text never contains the key."""
    m = await repo.get_for_resolution(model_id)  # may raise SecretError -> the caller maps it to a safe message
    secrets = [m.api_key]
    t0 = time.monotonic()
    try:
        await check_resolved_host(m.endpoint, allow_private=allow_private)
        if not m.api_key:
            raise ByoValidationError("no API key stored for this model")
        resolved = await resolve_model(m)
        secrets.append(resolved.primary.api_key)
        caps = resolved.capabilities
        if client_factory is None:
            from app.agent_builder.runner.openai_client import OpenAIChatClient

            client = OpenAIChatClient(resolved, attempts_per_model=1)
        else:
            client = client_factory(resolved)
        await asyncio.wait_for(
            client.complete(ModelRequest(messages=[{"role": "user", "content": "Reply with the single word OK."}], max_tokens=256 if caps.reasoning else 32, timeout_s=timeout_s)),
            timeout=timeout_s + 2,
        )
        ok, err = True, None
    except asyncio.TimeoutError:
        ok, err = False, f"timed out after {int(timeout_s)} s"
    except (ByoValidationError, entra.EntraError) as exc:
        ok, err = False, str(exc)
    except ModelError as exc:
        ok, err = False, redact(f"{exc.kind}: {exc}", secrets)[:300]
    except Exception as exc:  # noqa: BLE001 - SDK errors can echo request details: redact, keep the type
        ok, err = False, redact(f"{type(exc).__name__}: {exc}", secrets)[:300]
    ms = int((time.monotonic() - t0) * 1000)
    try:
        await repo.record_test(m.id, ok)
    except Exception:  # noqa: BLE001
        logger.warning("byo_test_record_failed", extra={"model_id": m.id})
    logger.info("byo_model_tested", extra={"tenant_id": repo.tenant_id, "model_id": m.id, "ok": ok})
    caps = to_resolved(m).capabilities
    return {"ok": ok, "error": err, "latency_ms": ms, "reasoning_model": caps.reasoning,
            "reasoning_source": "explicit" if m.is_reasoning_model is not None else "guessed_from_name"}
