"""Authenticated encryption for tenant BYO provider API keys (AES-256-GCM via ``cryptography``).

* Master keys come from settings (``BYO_MODEL_MASTER_KEYS`` = ``kid:base64key,...``; 32 bytes each). The repo has no other
  encryption of its own, so this is the one mechanism; the planned encryption of ``catalog_models.api_key`` should reuse it.
* Output = ``nonce(12) || ciphertext || tag(16)``; the id of the master key that sealed it is stored next to it (``kid``), so a
  new key can be introduced and old rows re-encrypted lazily (rotation).
* The associated data binds the ciphertext to ``tenant_id`` and the row ``id``: a blob copied to another tenant or row fails to
  decrypt (``SecretDecryptError``).
* Fails closed: no/invalid master key means ``SecretKeyUnavailable`` on both seal and open. Nothing here ever logs, repr's or
  returns plaintext in an exception message.
"""
from __future__ import annotations

import base64
import binascii
import os
from dataclasses import dataclass, field
from typing import Mapping, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

NONCE_LEN = 12
KEY_LEN = 32


class SecretError(RuntimeError):
    """Base class. Messages never contain key material or plaintext."""


class SecretKeyUnavailable(SecretError):
    """No usable master key (unset, malformed, or the sealing key id is not configured)."""


class SecretDecryptError(SecretError):
    """Wrong key, tampered data, or bound to a different tenant/row."""


def _aad(tenant_id: str, row_id: str) -> bytes:
    return f"ezofis.byo.v1|{tenant_id}|{row_id}".encode("utf-8")


def parse_master_keys(spec: Optional[str]) -> dict[str, bytes]:
    """``"v1:<b64>,v2:<b64>"`` -> ``{"v1": bytes, "v2": bytes}``. Raises ``SecretKeyUnavailable`` for any malformed entry
    (the error names the key id and the problem, never the value)."""
    keys: dict[str, bytes] = {}
    for raw in (spec or "").split(","):
        item = raw.strip()
        if not item:
            continue
        kid, sep, b64 = item.partition(":")
        kid = kid.strip()
        if not sep or not kid or not b64.strip():
            raise SecretKeyUnavailable("BYO_MODEL_MASTER_KEYS entries must look like kid:base64key")
        try:
            key = base64.b64decode(b64.strip(), validate=True)
        except (binascii.Error, ValueError):
            raise SecretKeyUnavailable(f"master key {kid!r} is not valid base64") from None
        if len(key) != KEY_LEN:
            raise SecretKeyUnavailable(f"master key {kid!r} must be exactly {KEY_LEN} bytes")
        if kid in keys:
            raise SecretKeyUnavailable(f"master key id {kid!r} is listed twice")
        keys[kid] = key
    return keys


@dataclass
class SecretBox:
    keys: Mapping[str, bytes] = field(default_factory=dict, repr=False)
    active_kid: Optional[str] = None

    def __repr__(self) -> str:
        return f"SecretBox(key_ids={list(self.keys)!r}, active={self.active_kid!r})"

    @classmethod
    def from_settings(cls, settings) -> "SecretBox":
        keys = parse_master_keys(getattr(settings, "byo_model_master_keys", None))
        active = (getattr(settings, "byo_model_active_key_id", None) or "").strip() or (list(keys)[-1] if keys else None)
        if active and active not in keys:
            raise SecretKeyUnavailable(f"BYO_MODEL_ACTIVE_KEY_ID {active!r} is not among the configured master keys")
        return cls(keys, active)

    @property
    def available(self) -> bool:
        return bool(self.keys) and self.active_kid in self.keys

    def seal(self, plaintext: str, *, tenant_id: str, row_id: str) -> tuple[bytes, str]:
        """Returns ``(blob, kid)``."""
        if not self.available:
            raise SecretKeyUnavailable("no master key is configured (BYO_MODEL_MASTER_KEYS); BYO key storage is off")
        kid = self.active_kid  # type: ignore[assignment]
        nonce = os.urandom(NONCE_LEN)
        ct = AESGCM(self.keys[kid]).encrypt(nonce, plaintext.encode("utf-8"), _aad(tenant_id, row_id))
        return nonce + ct, kid

    def open(self, blob: bytes, kid: str, *, tenant_id: str, row_id: str) -> str:
        key = self.keys.get(kid or "")
        if key is None:
            raise SecretKeyUnavailable(f"master key {kid!r} that sealed this value is not configured")
        data = bytes(blob or b"")
        if len(data) < NONCE_LEN + 16:
            raise SecretDecryptError("stored key is corrupt")
        try:
            return AESGCM(key).decrypt(data[:NONCE_LEN], data[NONCE_LEN:], _aad(tenant_id, row_id)).decode("utf-8")
        except (InvalidTag, UnicodeDecodeError):
            raise SecretDecryptError("stored key could not be decrypted (wrong master key, tampered, or moved between rows)") from None


def last4(secret: str) -> str:
    """Display hint only; for keys shorter than 12 characters nothing is revealed."""
    s = secret or ""
    return s[-4:] if len(s) >= 12 else ""
