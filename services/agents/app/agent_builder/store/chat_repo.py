"""Conversations of conversational forms (``agents.agent_chat_conversation``). Every query filters on the tenant and, to read or
change a conversation, on the person who started it, so another person's id behaves like "not found"."""
from __future__ import annotations

import json
import uuid
from typing import Any, Optional

_JSON = ("form", "turns", "answer")


def _row(record: Any) -> Optional[dict[str, Any]]:
    if record is None:
        return None
    out = dict(record)
    for k, v in out.items():
        if k in _JSON and isinstance(v, str):
            out[k] = json.loads(v)
        elif isinstance(v, uuid.UUID):
            out[k] = str(v)
    return out


class ChatRepository:
    def __init__(self, pool: Any, tenant_id: str):
        self._pool = pool
        self.tenant_id = tenant_id

    async def count_today(self, actor: str) -> int:
        return int(await self._pool.fetchval(
            "SELECT count(*) FROM agents.agent_chat_conversation WHERE tenant_id = $1 AND actor = $2 AND created_at > now() - interval '1 day'",
            self.tenant_id, actor))

    async def create(self, *, workflow_id: str, actor: str, agent_id: str, version_id: str, form: list[dict[str, Any]]) -> dict[str, Any]:
        return _row(await self._pool.fetchrow(  # type: ignore[return-value]
            "INSERT INTO agents.agent_chat_conversation (tenant_id, workflow_id, actor, agent_id, version_id, form) "
            "VALUES ($1, $2, $3, $4::uuid, $5::uuid, $6::jsonb) RETURNING *",
            self.tenant_id, workflow_id, actor, agent_id, version_id, json.dumps(form)))

    async def get(self, conversation_id: str, actor: str) -> Optional[dict[str, Any]]:
        try:
            uuid.UUID(conversation_id)
        except ValueError:
            return None
        return _row(await self._pool.fetchrow(
            "SELECT * FROM agents.agent_chat_conversation WHERE id = $1::uuid AND tenant_id = $2 AND actor = $3",
            conversation_id, self.tenant_id, actor))

    async def claim(self, conversation_id: str, stale_after_s: float) -> bool:
        """Marks a turn as running. False when another turn of this conversation is already running."""
        return await self._pool.fetchval(
            "UPDATE agents.agent_chat_conversation SET running_since = now(), updated_at = now() WHERE id = $1::uuid AND tenant_id = $2 "
            "AND (running_since IS NULL OR running_since < now() - make_interval(secs => $3)) RETURNING true",
            conversation_id, self.tenant_id, float(stale_after_s)) is True

    async def finish(self, conversation_id: str, turn: dict[str, Any], answer: dict[str, Any]) -> None:
        await self._pool.execute(
            "UPDATE agents.agent_chat_conversation SET turns = turns || $3::jsonb, answer = $4::jsonb, running_since = NULL, updated_at = now() "
            "WHERE id = $1::uuid AND tenant_id = $2",
            conversation_id, self.tenant_id, json.dumps([turn], default=str), json.dumps(answer, default=str))

    async def release(self, conversation_id: str) -> None:
        await self._pool.execute("UPDATE agents.agent_chat_conversation SET running_since = NULL WHERE id = $1::uuid AND tenant_id = $2",
                                 conversation_id, self.tenant_id)
