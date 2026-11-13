"""Tenant BYO model rows (``agents.tenant_model``). Keys are sealed with ``SecretBox`` before they reach SQL.

Public views never contain the key: only ``has_key`` and ``key_hint`` (last 4 characters, only for keys of 12+ characters).
``get_for_resolution`` is the single place that decrypts, and it returns the plaintext only inside a ``ByoModelSecret``
whose repr hides it.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from app.agent_builder.byo.crypto import SecretBox, last4

# Everything except api_key_enc. Never SELECT * from this table in application code.
_PUBLIC_COLS = (
    "id, tenant_id, label, provider, endpoint, api_version, deployment, api_style, reasoning_effort, is_reasoning_model, "
    "(api_key_enc IS NOT NULL) AS has_key, api_key_last4, is_default, enabled, last_test_at, last_test_ok, "
    "created_by, created_at, updated_by, updated_at"
)


class ByoNotFound(LookupError):
    pass


class ByoConflict(RuntimeError):
    """Duplicate label, or a state rule (default needs an enabled model with a key)."""


@dataclass
class ByoModelSecret:
    id: str
    tenant_id: str
    label: str
    provider: str
    endpoint: str
    api_version: str
    deployment: str
    api_style: str
    reasoning_effort: Optional[str]
    api_key: str = field(repr=False)
    is_reasoning_model: Optional[bool] = None

    def __repr__(self) -> str:
        return f"ByoModelSecret(id={self.id!r}, label={self.label!r}, provider={self.provider!r}, deployment={self.deployment!r})"


def public_view(rec: Any) -> dict[str, Any]:
    d = dict(rec)
    d["id"] = str(d["id"])
    last = d.pop("api_key_last4", None)
    d["key_hint"] = ("••••" + last) if d.get("has_key") and last else None
    for k in ("last_test_at", "created_at", "updated_at"):
        if d.get(k) is not None:
            d[k] = d[k].isoformat()
    return d


class ByoModelRepository:
    def __init__(self, pool: Any, tenant_id: str, box: SecretBox):
        if not tenant_id or not str(tenant_id).strip():
            raise ValueError("tenant_id is required")
        self._pool = pool
        self.tenant_id = str(tenant_id).strip()
        self._box = box

    # ------------------------------------------------------------------ reads
    async def list(self) -> list[dict[str, Any]]:
        recs = await self._pool.fetch(
            f"SELECT {_PUBLIC_COLS} FROM agents.tenant_model WHERE tenant_id = $1 ORDER BY is_default DESC, label", self.tenant_id
        )
        return [public_view(r) for r in recs]

    async def get(self, model_id: str) -> dict[str, Any]:
        rec = await self._pool.fetchrow(
            f"SELECT {_PUBLIC_COLS} FROM agents.tenant_model WHERE id = $1::uuid AND tenant_id = $2", _uuid(model_id), self.tenant_id
        )
        if rec is None:
            raise ByoNotFound(model_id)
        return public_view(rec)

    async def _secret(self, where: str, *args: Any) -> Optional[ByoModelSecret]:
        rec = await self._pool.fetchrow(
            "SELECT id, tenant_id, label, provider, endpoint, api_version, deployment, api_style, reasoning_effort, is_reasoning_model, "
            f"api_key_enc, api_key_kid FROM agents.tenant_model WHERE tenant_id = $1 AND {where}",
            self.tenant_id, *args,
        )
        if rec is None:
            return None
        key = ""
        if rec["api_key_enc"] is not None:
            key = self._box.open(rec["api_key_enc"], rec["api_key_kid"], tenant_id=self.tenant_id, row_id=str(rec["id"]))
        return ByoModelSecret(
            id=str(rec["id"]), tenant_id=self.tenant_id, label=rec["label"], provider=rec["provider"], endpoint=rec["endpoint"],
            api_version=rec["api_version"], deployment=rec["deployment"], api_style=rec["api_style"],
            reasoning_effort=rec["reasoning_effort"], api_key=key, is_reasoning_model=rec["is_reasoning_model"],
        )

    async def get_for_resolution(self, model_id: str) -> Optional[ByoModelSecret]:
        """Decrypts. Raises SecretKeyUnavailable / SecretDecryptError (never returns a half-built secret)."""
        m = await self._secret("id = $2::uuid", _uuid(model_id))
        if m is None:
            raise ByoNotFound(model_id)
        return m

    async def get_default_for_resolution(self) -> Optional[ByoModelSecret]:
        """The tenant's default BYO model (enabled), decrypted; None when no default is set."""
        return await self._secret("is_default AND enabled")

    # ----------------------------------------------------------------- writes
    async def create(self, *, actor: Optional[str], api_key: Optional[str], **f: Any) -> dict[str, Any]:
        mid = str(uuid.uuid4())
        blob = kid = hint = None
        if api_key:
            blob, kid = self._box.seal(api_key, tenant_id=self.tenant_id, row_id=mid)  # fails closed before any SQL
            hint = last4(api_key)
        try:
            await self._pool.execute(
                "INSERT INTO agents.tenant_model (id, tenant_id, label, provider, endpoint, api_version, deployment, api_style, "
                "reasoning_effort, api_key_enc, api_key_kid, api_key_last4, enabled, created_by, updated_by, is_reasoning_model) "
                "VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15)",
                mid, self.tenant_id, f["label"], f["provider"], f["endpoint"], f.get("api_version") or "", f["deployment"],
                f.get("api_style") or "chat", f.get("reasoning_effort"), blob, kid, hint, f.get("enabled", True), actor, f.get("is_reasoning_model"),
            )
        except Exception as exc:  # noqa: BLE001
            if type(exc).__name__ == "UniqueViolationError":
                raise ByoConflict(f"a model labelled {f['label']!r} already exists") from None
            raise
        return await self.get(mid)

    async def update(self, model_id: str, *, actor: Optional[str], api_key: Optional[str] = None, clear_key: bool = False, **f: Any) -> dict[str, Any]:
        """Partial update. ``api_key`` (when given) replaces the stored key; ``clear_key`` removes it. Other fields only change
        when present in ``f``. Nothing here echoes a key."""
        cur = await self.get(model_id)
        sets, args = [], []

        def add(col: str, val: Any) -> None:
            args.append(val)
            sets.append(f"{col} = ${len(args) + 2}")

        for col in ("label", "provider", "endpoint", "api_version", "deployment", "api_style", "reasoning_effort", "is_reasoning_model", "enabled"):
            if col in f:
                add(col, f[col])
        if api_key:
            blob, kid = self._box.seal(api_key, tenant_id=self.tenant_id, row_id=cur["id"])
            add("api_key_enc", blob)
            add("api_key_kid", kid)
            add("api_key_last4", last4(api_key))
            add("last_test_ok", None)
            add("last_test_at", None)
        elif clear_key:
            add("api_key_enc", None)
            add("api_key_kid", None)
            add("api_key_last4", None)
            add("is_default", False)  # a model without a key cannot be the default
        if f.get("enabled") is False:
            add("is_default", False)
        if not sets:
            return cur
        add("updated_by", actor)
        sets.append("updated_at = now()")
        try:
            await self._pool.execute(
                f"UPDATE agents.tenant_model SET {', '.join(sets)} WHERE id = $1::uuid AND tenant_id = $2",
                _uuid(model_id), self.tenant_id, *args,
            )
        except Exception as exc:  # noqa: BLE001
            if type(exc).__name__ == "UniqueViolationError":
                raise ByoConflict(f"a model labelled {f.get('label')!r} already exists") from None
            raise
        return await self.get(model_id)

    async def delete(self, model_id: str) -> None:
        res = await self._pool.execute("DELETE FROM agents.tenant_model WHERE id = $1::uuid AND tenant_id = $2", _uuid(model_id), self.tenant_id)
        if not str(res).endswith(" 1"):
            raise ByoNotFound(model_id)

    async def set_default(self, model_id: str, *, actor: Optional[str]) -> dict[str, Any]:
        cur = await self.get(model_id)
        if not cur["enabled"]:
            raise ByoConflict("a disabled model cannot be the default")
        if not cur["has_key"]:
            raise ByoConflict("a model without an API key cannot be the default")
        async with self._pool.acquire() as conn:
            async with conn.transaction():
                await conn.execute("UPDATE agents.tenant_model SET is_default = FALSE, updated_by = $2, updated_at = now() WHERE tenant_id = $1 AND is_default AND id <> $3::uuid", self.tenant_id, actor, cur["id"])
                await conn.execute("UPDATE agents.tenant_model SET is_default = TRUE, updated_by = $3, updated_at = now() WHERE id = $1::uuid AND tenant_id = $2", cur["id"], self.tenant_id, actor)
        return await self.get(model_id)

    async def clear_default(self, *, actor: Optional[str]) -> None:
        await self._pool.execute("UPDATE agents.tenant_model SET is_default = FALSE, updated_by = $2, updated_at = now() WHERE tenant_id = $1 AND is_default", self.tenant_id, actor)

    async def record_test(self, model_id: str, ok: bool) -> None:
        await self._pool.execute("UPDATE agents.tenant_model SET last_test_ok = $3, last_test_at = now() WHERE id = $1::uuid AND tenant_id = $2", _uuid(model_id), self.tenant_id, ok)

    # --------------------------------------------------------------- rotation
    async def reencrypt_all(self) -> dict[str, int]:
        """Re-seal every key under the ACTIVE master key (after introducing a new one). Idempotent; returns counts."""
        done = skipped = 0
        recs = await self._pool.fetch("SELECT id, api_key_enc, api_key_kid FROM agents.tenant_model WHERE tenant_id = $1 AND api_key_enc IS NOT NULL", self.tenant_id)
        for r in recs:
            if r["api_key_kid"] == self._box.active_kid:
                skipped += 1
                continue
            plain = self._box.open(r["api_key_enc"], r["api_key_kid"], tenant_id=self.tenant_id, row_id=str(r["id"]))
            blob, kid = self._box.seal(plain, tenant_id=self.tenant_id, row_id=str(r["id"]))
            await self._pool.execute("UPDATE agents.tenant_model SET api_key_enc = $3, api_key_kid = $4 WHERE id = $1::uuid AND tenant_id = $2", str(r["id"]), self.tenant_id, blob, kid)
            done += 1
        return {"reencrypted": done, "already_current": skipped}


def _uuid(value: str) -> str:
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise ByoNotFound(str(value)) from None
