"""Short-lived "Try it" sessions (Agents module A1a; contract: contracts/agent-builder/evaluation-api.md, section Try it).

A session keeps the turns of one interactive test so a follow-up can hand the agent the earlier turns. It lives in the memory of this process only:
30 minutes since the last turn, at most 20 turns, at most 200 sessions. A restart (or another instance) answers ``session_expired``, which the
screen shows as "This test session ended". A session belongs to the person who started it, for one agent and one version. A turn runs as a task of this process; while it runs the session
does not expire.
"""
from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

TTL_S = 30 * 60
MAX_TURNS = 20
MAX_SESSIONS = 200


@dataclass
class Turn:
    inputs: dict[str, Any]          # what the person gave: message, fields, files
    output: Optional[dict[str, Any]]
    status: str
    answered: Optional[str] = None  # what it decided, for a test case saved from this turn


@dataclass
class TrySession:
    id: str
    tenant_id: str
    actor: str
    slug: str
    target: str
    version_id: str
    touched: float
    turns: list[Turn] = field(default_factory=list)
    task: Optional[Any] = None      # the turn being run (asyncio.Task), or the last one
    answer: Optional[dict[str, Any]] = None  # the answer of the last finished turn
    ran: Optional[dict[str, Any]] = None
    form: Optional[list[dict[str, Any]]] = None  # chat agents: the form this test fills
    run_id: Optional[str] = None    # the run of the turn being worked on, once it exists (for its steps so far)

    @property
    def running(self) -> bool:
        return self.task is not None and not self.task.done()


class TrySessions:
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self._clock = clock
        self._items: dict[str, TrySession] = {}

    def _sweep(self) -> None:
        now = self._clock()
        for k in [k for k, s in self._items.items() if now - s.touched > TTL_S and not s.running]:
            del self._items[k]

    def now(self) -> float:
        return self._clock()

    def running_count(self, tenant_id: str) -> int:
        return sum(1 for s in self._items.values() if s.tenant_id == tenant_id and s.running)

    def full(self) -> bool:
        self._sweep()
        return len(self._items) >= MAX_SESSIONS

    def start(self, tenant_id: str, actor: str, slug: str, target: str, version_id: str) -> TrySession:
        s = TrySession(str(uuid.uuid4()), tenant_id, actor, slug, target, version_id, self._clock())
        self._items[s.id] = s
        return s

    def get(self, session_id: str, tenant_id: str, actor: str, slug: str) -> Optional[TrySession]:
        self._sweep()
        s = self._items.get(session_id)
        if s is None or (s.tenant_id, s.actor, s.slug) != (tenant_id, actor, slug):
            return None
        s.touched = self._clock()
        return s

    def end(self, session_id: str) -> None:
        s = self._items.pop(session_id, None)
        if s is not None and s.running:
            s.task.cancel()


def sessions_for(app_state: Any) -> TrySessions:
    s = getattr(app_state, "agent_builder_try_sessions", None)
    if s is None:
        s = TrySessions()
        app_state.agent_builder_try_sessions = s
    return s


def conversation(session: TrySession) -> list[dict[str, Any]]:
    """The earlier turns as the agent receives them in ``inputs.conversation``."""
    return [{"message": (t.inputs.get("message") or ""), "answer": t.output} for t in session.turns if t.status != "failed"]
