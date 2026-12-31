"""Encryption at rest for ``catalog_models.api_key`` (the model catalog's provider keys).

Reuses the AES-256-GCM box of the tenant BYO keys (``app.agent_builder.byo.crypto``, master keys ``BYO_MODEL_MASTER_KEYS``).
A sealed value is stored as ``enc:v1:<kid>:<base64 blob>`` in the same text column, so:

* a value without that prefix is an older plain-text key: it still works, and is sealed the next time it is saved or by
  ``encrypt_plain_keys`` (staff console, Master models);
* with no master key configured nothing is sealed (the old behaviour), and ``can_seal()`` says so, so the staff console can
  refuse to take a new key rather than store it in the clear;
* the ciphertext is bound to the model row id, so it cannot be copied to another row.

Nothing here logs, repr's or returns key material in an error message.
"""
from __future__ import annotations

import base64
import logging
from typing import Optional

from app.agent_builder.byo.crypto import SecretBox, SecretError, SecretKeyUnavailable

logger = logging.getLogger("orchestrator.catalog.key_seal")

PREFIX = "enc:v1:"
# The "tenant" half of the box's associated data: keeps catalog keys apart from tenant BYO keys.
SCOPE = "catalog-model"


def _box() -> Optional[SecretBox]:
    from app.config import get_settings

    try:
        box = SecretBox.from_settings(get_settings())
    except SecretError:
        return None
    return box if box.available else None


def can_seal() -> bool:
    return _box() is not None


def is_sealed(stored: Optional[str]) -> bool:
    return bool(stored) and str(stored).startswith(PREFIX)


def seal(plain: str, row_id: str, box: Optional[SecretBox] = None) -> str:
    """The value to store. Empty stays empty. Without a master key the key is returned as it is (legacy behaviour)."""
    if not plain:
        return ""
    if is_sealed(plain):
        return plain
    box = box or _box()
    if box is None:
        return plain
    blob, kid = box.seal(plain, tenant_id=SCOPE, row_id=str(row_id))
    return f"{PREFIX}{kid}:{base64.b64encode(blob).decode('ascii')}"


def open_key(stored: Optional[str], row_id: str, box: Optional[SecretBox] = None) -> str:
    """The usable key. A plain-text value is returned as it is; a sealed value that cannot be opened gives "" (and a log line
    without the value), so one bad row never stops the others from loading."""
    if not stored:
        return ""
    if not is_sealed(stored):
        return str(stored)
    box = box or _box()
    if box is None:
        logger.warning("A catalog key is sealed but no master key is configured (row %s).", row_id)
        return ""
    try:
        kid, _, b64 = str(stored)[len(PREFIX):].partition(":")
        return box.open(base64.b64decode(b64), kid, tenant_id=SCOPE, row_id=str(row_id))
    except (SecretError, ValueError):
        logger.warning("A catalog key could not be opened (row %s).", row_id)
        return ""


def last4(stored: Optional[str], row_id: str) -> Optional[str]:
    plain = open_key(stored, row_id)
    if not plain:
        return None
    return plain[-4:] if len(plain) >= 12 else None
