"""Per-conversation Chatbot state in Redis: the active document.

Stored next to the session history (app/core/context_manager.py) under
`orchestrator:session:{session_id}:chatbot_state`, with the same TTL. The TTL
is refreshed on every write, so the state lives 24h after the last message.

Only identifiers and the name are stored, never document content: content is
read fresh from the tenant DB for every question.

Failures are soft: a Redis error is logged and treated as "no state". Losing
the active document only means the bot asks which file the user means.
"""
from __future__ import annotations

import json
import logging
from typing import Any, Optional

logger = logging.getLogger("orchestrator.chatbot.session_state")

_KEY_PREFIX = "orchestrator:session"


def _key(session_id: str) -> str:
    return f"{_KEY_PREFIX}:{session_id}:chatbot_state"


def _guid(value: Any) -> str:
    return str(value or "").replace("-", "").strip().lower()


def active_document_from_hit(hit: dict[str, Any]) -> Optional[dict[str, str]]:
    """Active-document record for one search hit (dict form)."""
    if not isinstance(hit, dict):
        return None
    id_obj = hit.get("id") if isinstance(hit.get("id"), dict) else {}
    item_id = str(id_obj.get("itemId") or hit.get("entity_id") or "").strip()
    name = str(
        hit.get("ifileName") or hit.get("name") or hit.get("entity_name") or hit.get("matched_value") or ""
    ).strip()
    if not item_id and not name:
        return None
    workflow_id = id_obj.get("workflowId")
    return {
        "item_id": item_id,
        "repository_id": str(id_obj.get("repositoryId") or "").strip(),
        "name": name,
        "type": str(hit.get("type") or hit.get("entity_type") or "").strip(),
        "request_no": str(hit.get("requestNo") or id_obj.get("requestNo") or "").strip(),
        "instance_id": str(id_obj.get("instanceId") or "").strip(),
        "workflow_id": "" if workflow_id in (None, 0, "0") else str(workflow_id).strip(),
        "description": str(hit.get("description") or "")[:500],
        "matched_value": str(hit.get("matched_value") or "")[:500],
    }


def normalize_active_document(raw: Any) -> Optional[dict[str, str]]:
    """Accept an active document from the payload (snake or camel case)."""
    if not isinstance(raw, dict):
        return None
    if "id" in raw and isinstance(raw.get("id"), dict):
        return active_document_from_hit(raw)
    aliases = {
        "item_id": ("item_id", "itemId"),
        "repository_id": ("repository_id", "repositoryId"),
        "name": ("name", "ifileName", "fileName"),
        "type": ("type",),
        "request_no": ("request_no", "requestNo"),
        "instance_id": ("instance_id", "instanceId"),
        "workflow_id": ("workflow_id", "workflowId"),
    }
    out: dict[str, str] = {}
    for field, keys in aliases.items():
        value = next((raw.get(k) for k in keys if raw.get(k) not in (None, "")), "")
        out[field] = str(value).strip()
    if not out["item_id"] and not out["name"]:
        return None
    if not out["type"]:
        out["type"] = "document"
    return out


class ChatbotStateStore:
    def __init__(self, redis_client: Any, ttl_seconds: int):
        self._redis = redis_client
        self._ttl_seconds = ttl_seconds

    async def get(self, session_id: str, *, tenant_id: str) -> dict[str, Any]:
        """State for this session, or {} when missing, unreadable, or from another tenant."""
        if not session_id:
            return {}
        try:
            raw = await self._redis.get(_key(session_id))
        except Exception:
            logger.warning("chatbot_state_read_failed", extra={"session_id": session_id})
            return {}
        if not raw:
            return {}
        try:
            state = json.loads(raw)
        except (TypeError, ValueError):
            return {}
        if not isinstance(state, dict):
            return {}
        if _guid(state.get("tenant_id")) != _guid(tenant_id):
            logger.info("chatbot_state_tenant_mismatch", extra={"session_id": session_id})
            return {}
        return state

    async def save(self, session_id: str, *, tenant_id: str, state: dict[str, Any]) -> None:
        if not session_id:
            return
        record = {**state, "tenant_id": tenant_id}
        try:
            await self._redis.set(_key(session_id), json.dumps(record), ex=self._ttl_seconds)
        except Exception:
            logger.warning("chatbot_state_write_failed", extra={"session_id": session_id})

    # -- Attached file -----------------------------------------------------------
    # The file a user attached, kept briefly so a later message can use it
    # ("yes, upload it to Accounts Payable"). Separate key and a short TTL: the
    # content is large and only needed for a few minutes.

    async def save_attachment(
        self, session_id: str, *, tenant_id: str, upload_file: dict[str, Any]
    ) -> None:
        if not session_id or not upload_file.get("content_base64"):
            return
        record = {
            "tenant_id": tenant_id,
            "file_name": str(upload_file.get("file_name") or ""),
            "content_type": str(upload_file.get("content_type") or ""),
            "content_base64": str(upload_file.get("content_base64") or ""),
        }
        try:
            await self._redis.set(
                _attachment_key(session_id), json.dumps(record), ex=ATTACHMENT_TTL_SECONDS
            )
        except Exception:
            logger.warning("chatbot_attachment_write_failed", extra={"session_id": session_id})

    async def get_attachment(self, session_id: str, *, tenant_id: str) -> Optional[dict[str, str]]:
        if not session_id:
            return None
        try:
            raw = await self._redis.get(_attachment_key(session_id))
        except Exception:
            logger.warning("chatbot_attachment_read_failed", extra={"session_id": session_id})
            return None
        if not raw:
            return None
        try:
            record = json.loads(raw)
        except (TypeError, ValueError):
            return None
        if not isinstance(record, dict) or _guid(record.get("tenant_id")) != _guid(tenant_id):
            return None
        if not record.get("content_base64"):
            return None
        return {k: str(record.get(k) or "") for k in ("file_name", "content_type", "content_base64")}


ATTACHMENT_TTL_SECONDS = 30 * 60


def _attachment_key(session_id: str) -> str:
    return f"{_KEY_PREFIX}:{session_id}:chatbot_attachment"
