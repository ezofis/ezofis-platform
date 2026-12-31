"""Our own models (open weights on the tailnet) as Burgr knows them.

Burgr records what each model is and how it tested, and returns `chosen.provider == "private"` with a `key` such as
`private/ezofis-gpu-box-qwen3-5-9b`. It never stores an address or a key, so private_models.json says where each Burgr
entry lives. Keys come from Settings (.env) and are never logged or sent to Burgr.
"""
from __future__ import annotations

import json
import logging
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("orchestrator.llm")

_FILE = Path(__file__).with_name("private_models.json")
VALID_MODES = ("off", "allow", "only")


# Staff changes (catalog_own_models), loaded at start-up and after each change: {entry_key: row}. Empty means the file and settings only.
_db_rows: dict[str, dict[str, Any]] = {}


def set_db_rows(rows: list[dict[str, Any]]) -> None:
    _db_rows.clear()
    for row in rows or []:
        _db_rows[str(row["entry_key"])] = row


def db_row(key: str) -> Optional[dict[str, Any]]:
    return _db_rows.get(key)


def registry() -> dict[str, dict[str, Any]]:
    """The models Burgr may route to: the file, plus models staff added, minus the ones staff switched off."""
    out = {k: dict(v) for k, v in file_registry().items()}
    for key, row in _db_rows.items():
        if row.get("custom") and row.get("model") and row.get("api_base"):
            out.setdefault(key, {"model": row["model"], "api_base": row["api_base"]})
    return {k: v for k, v in out.items() if (_db_rows.get(k) or {}).get("enabled", True)}


@lru_cache
def file_registry() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(_FILE.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("private_models_unreadable", extra={"error_type": type(exc).__name__})
        return {}
    models = data.get("models") if isinstance(data, dict) else None
    return {str(k): v for k, v in (models or {}).items() if isinstance(v, dict) and v.get("api_base") and v.get("model")}


def resolve(item: dict[str, Any], settings: Any) -> Optional[dict[str, Any]]:
    """The call target for a Burgr `chosen`/`fallback` entry that is a private model, or None if we do not know it."""
    key = str(item.get("key") or "")
    entry = registry().get(key)
    if entry is None:
        return None
    saved = (db_row(key) or {}).get("api_key") or ""
    secret = str(saved or getattr(settings, str(entry.get("api_key_setting") or ""), None) or "").strip()
    candidate: dict[str, Any] = {
        "model": entry["model"],
        "api_base": entry["api_base"],
        # An OpenAI-compatible server that needs no key still wants a non-empty one from the client.
        "api_key": secret or "not-needed",
        "api_version": None,
        "private_key": key,
    }
    if isinstance(entry.get("extra_body"), dict):
        candidate["extra_body"] = entry["extra_body"]
    return candidate


# Qwen 3.5 servers think by default: hundreds of hidden tokens before every answer, slow enough to hit the request
# timeout and big enough to fill a 4k context. Our calls never want that.
QWEN35_THINKING_OFF: dict[str, Any] = {"chat_template_kwargs": {"enable_thinking": False}}


def default_extra_body(model: str) -> Optional[dict[str, Any]]:
    """Extra request settings for a model that has none of its own (e.g. a Catalog model at 127.0.0.1:9001/v1).

    Today only Qwen 3.5 (any size, with or without the "openai/" prefix): thinking off, as private_models.json does
    for the same boxes when Burgr picks them."""
    name = (model or "").strip().lower().rsplit("/", 1)[-1]
    if name.startswith("qwen3.5"):
        return {"chat_template_kwargs": dict(QWEN35_THINKING_OFF["chat_template_kwargs"])}  # a copy per call
    return None


def _tenants(value: str) -> set[str]:
    return {t.strip().lower() for t in (value or "").replace(";", ",").split(",") if t.strip()}


def mode(settings: Any, tenant_id: Optional[str]) -> str:
    """"off", "allow" or "only" for this request. An unrecognised setting means "off": never route to hardware by typo."""
    if tenant_id and tenant_id.lower() in _tenants(getattr(settings, "burgr_private_only_tenants", "")):
        return "only"
    from app.llm import tenant_policy

    value = tenant_policy.override(tenant_id, "burgr_private_models", None) or getattr(settings, "burgr_private_models", "off") or "off"
    value = str(value).strip().lower()
    return value if value in VALID_MODES else "off"
