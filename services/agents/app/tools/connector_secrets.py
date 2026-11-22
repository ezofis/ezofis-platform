"""Reads connector secrets the API stores encrypted: ``enc:v1:`` + base64(nonce[12] | tag[16] | ciphertext), AES-256-GCM.

The key is ``CONNECTOR_SECRETS_KEY`` (base64, 32 bytes) — the same value as ``ConnectorSecrets__Key`` on the API.
Old keys can follow after commas (``current,previous1,previous2``) and are used for reading only.
A value without the prefix is plain text from before encryption and is returned as it is.
Never log a value, a key, or a decrypted result.
"""
from __future__ import annotations

import base64
import binascii
import os
from typing import Any, Optional

ENC_PREFIX = "enc:v1:"


class ConnectorSecretError(Exception):
    """A saved secret cannot be read. The message is safe to show: it names no value and no key."""


def parse_keys(spec: Optional[str]) -> list[bytes]:
    """``"key1,key2"`` (base64, current first) -> 32-byte keys. An entry that is not a valid key is skipped."""
    keys: list[bytes] = []
    for raw in (spec or "").split(","):
        raw = raw.strip()
        if not raw:
            continue
        try:
            key = base64.b64decode(raw, validate=True)
        except (binascii.Error, ValueError):
            continue
        if len(key) == 32:
            keys.append(key)
    return keys


def keys_from_env() -> list[bytes]:
    return parse_keys(os.environ.get("CONNECTOR_SECRETS_KEY"))


def is_protected(value: Any) -> bool:
    return isinstance(value, str) and value.startswith(ENC_PREFIX)


def unprotect(stored: Any, keys: Optional[list[bytes]] = None) -> Any:
    """Decrypts one value. Not a string, or no prefix: returned unchanged."""
    if not is_protected(stored):
        return stored
    keys = keys_from_env() if keys is None else keys
    if not keys:
        raise ConnectorSecretError(
            "A saved connector secret is encrypted but CONNECTOR_SECRETS_KEY is not set on this service."
        )
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    try:
        payload = base64.b64decode(stored[len(ENC_PREFIX):])
    except (binascii.Error, ValueError):
        raise ConnectorSecretError("A saved connector secret is not readable.") from None
    if len(payload) < 28:
        raise ConnectorSecretError("A saved connector secret is not readable.")
    nonce, tag, cipher = payload[:12], payload[12:28], payload[28:]
    for key in keys:
        try:
            return AESGCM(key).decrypt(nonce, cipher + tag, None).decode("utf-8")
        except (InvalidTag, ValueError):
            continue
    raise ConnectorSecretError("A saved connector secret could not be decrypted with CONNECTOR_SECRETS_KEY.")


def unprotect_tree(value: Any, keys: Optional[list[bytes]] = None) -> Any:
    """Decrypts every ``enc:v1:`` string inside a parsed ConfigJson (dicts and lists are walked)."""
    keys = keys_from_env() if keys is None else keys
    if isinstance(value, dict):
        return {k: unprotect_tree(v, keys) for k, v in value.items()}
    if isinstance(value, list):
        return [unprotect_tree(v, keys) for v in value]
    return unprotect(value, keys)
