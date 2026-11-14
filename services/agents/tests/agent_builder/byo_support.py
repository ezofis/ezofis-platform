"""In-memory stand-in for ByoModelRepository (same interface, real SecretBox) so the API and resolver tests run without
PostgreSQL. The SQL itself is covered by test_byo_pg.py."""
from __future__ import annotations

import base64
import os
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from app.agent_builder.byo.crypto import SecretBox, last4
from app.agent_builder.byo.repo import ByoConflict, ByoModelSecret, ByoNotFound

GATEWAY_KEY = "g" * 32
PLAIN_KEY = "sk-live-SUPERSECRET-0123456789abcd"


def b64key() -> str:
    return base64.b64encode(os.urandom(32)).decode()


def make_box(*kids: str, active: Optional[str] = None) -> SecretBox:
    kids = kids or ("v1",)
    return SecretBox({k: os.urandom(32) for k in kids}, active or kids[-1])


class MemByoRepo:
    """One shared dict of rows across tenants (like one table); each instance is scoped to one tenant."""

    def __init__(self, tenant_id: str, box: SecretBox, rows: Optional[dict[str, dict]] = None):
        self.tenant_id, self._box = tenant_id, box
        self.rows: dict[str, dict] = rows if rows is not None else {}

    def _mine(self):
        return [r for r in self.rows.values() if r["tenant_id"] == self.tenant_id]

    def _view(self, r: dict) -> dict[str, Any]:
        d = {k: v for k, v in r.items() if k not in ("api_key_enc", "api_key_kid", "api_key_last4")}
        d["has_key"] = r["api_key_enc"] is not None
        d["key_hint"] = ("••••" + r["api_key_last4"]) if d["has_key"] and r["api_key_last4"] else None
        return d

    async def list(self):
        return [self._view(r) for r in sorted(self._mine(), key=lambda r: (not r["is_default"], r["label"]))]

    async def get(self, model_id):
        r = self.rows.get(str(model_id))
        if not r or r["tenant_id"] != self.tenant_id:
            raise ByoNotFound(model_id)
        return self._view(r)

    async def create(self, *, actor, api_key, **f):
        if any(r["label"] == f["label"] for r in self._mine()):
            raise ByoConflict("duplicate label")
        mid = str(uuid.uuid4())
        blob = kid = hint = None
        if api_key:
            blob, kid = self._box.seal(api_key, tenant_id=self.tenant_id, row_id=mid)
            hint = last4(api_key)
        self.rows[mid] = {"id": mid, "tenant_id": self.tenant_id, "api_version": "", "api_style": "chat", "reasoning_effort": None,
                          "enabled": True, "is_reasoning_model": None, **f, "api_key_enc": blob, "api_key_kid": kid, "api_key_last4": hint, "is_default": False,
                          "last_test_at": None, "last_test_ok": None, "created_by": actor, "updated_by": actor,
                          "created_at": datetime.now(timezone.utc).isoformat(), "updated_at": datetime.now(timezone.utc).isoformat()}
        return await self.get(mid)

    async def update(self, model_id, *, actor, api_key=None, clear_key=False, **f):
        await self.get(model_id)
        r = self.rows[str(model_id)]
        r.update(f)
        if api_key:
            r["api_key_enc"], r["api_key_kid"] = self._box.seal(api_key, tenant_id=self.tenant_id, row_id=r["id"])
            r["api_key_last4"] = last4(api_key)
        elif clear_key:
            r["api_key_enc"] = r["api_key_kid"] = r["api_key_last4"] = None
            r["is_default"] = False
        if f.get("enabled") is False:
            r["is_default"] = False
        r["updated_by"] = actor
        return await self.get(model_id)

    async def delete(self, model_id):
        await self.get(model_id)
        del self.rows[str(model_id)]

    async def set_default(self, model_id, *, actor):
        cur = await self.get(model_id)
        if not cur["enabled"]:
            raise ByoConflict("a disabled model cannot be the default")
        if not cur["has_key"]:
            raise ByoConflict("a model without an API key cannot be the default")
        for r in self._mine():
            r["is_default"] = r["id"] == cur["id"]
        return await self.get(model_id)

    async def clear_default(self, *, actor):
        for r in self._mine():
            r["is_default"] = False

    async def record_test(self, model_id, ok):
        self.rows[str(model_id)].update(last_test_ok=ok, last_test_at=datetime.now(timezone.utc).isoformat())

    def _secret(self, r) -> ByoModelSecret:
        key = self._box.open(r["api_key_enc"], r["api_key_kid"], tenant_id=self.tenant_id, row_id=r["id"]) if r["api_key_enc"] else ""
        return ByoModelSecret(r["id"], self.tenant_id, r["label"], r["provider"], r["endpoint"], r["api_version"], r["deployment"], r["api_style"], r["reasoning_effort"], key, r["is_reasoning_model"])

    async def get_for_resolution(self, model_id):
        await self.get(model_id)
        return self._secret(self.rows[str(model_id)])

    async def get_default_for_resolution(self):
        for r in self._mine():
            if r["is_default"] and r["enabled"]:
                return self._secret(r)
        return None
