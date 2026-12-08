"""Filling a request form through a chat agent (contract: contracts/agent-builder/chat-api.md).

Only the API calls these routes, as the workflow engine: it decides who may start the workflow, which agent the form names and which
fields the person may fill. The agent runs its PUBLISHED version. A turn runs as a task of this process and its answer is stored with
the conversation, so a slow turn is read back with GET.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_builder import chat
from app.agent_builder.api import RunBody, _body, _prepare_run_inputs, build_runner, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor, canon
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.eval_api import _fail, _log, store_for
from app.agent_builder.files import current_run_files
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-chat"], dependencies=[Depends(require_key)])

DEFAULT_ROUTE_ACTIONS.update({"chat_fill": ["create"]})
ENDPOINT_ROUTES.update({"chatapi_start": "chat_fill", "chatapi_turn": "chat_fill", "chatapi_get": "chat_fill"})

RUN_SOURCE = {"kind": "workflow", "node": "chat-form"}
WAIT_S = 20.0           # how long a call waits for the answer; must stay under the API's wait for this service (30 s)
MAX_RUN_S = 300.0       # a turn running longer than this is stopped
MAX_PER_DAY = 50        # conversations one person may start in a day
MAX_FAILED = 3          # failed turns a conversation survives, so a broken agent cannot be run for ever
MAX_FILES = 5


class _Given(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: Optional[str] = Field(default=None, max_length=4000)
    files: Optional[list[dict[str, Any]]] = Field(default=None, max_length=MAX_FILES)
    values: Optional[dict[str, Any]] = None  # the form as it is on screen


class StartBody(_Given):
    agent: str = Field(min_length=1, max_length=120)
    form: list[dict[str, Any]] = Field(min_length=1, max_length=200)


class TurnBody(_Given):
    edited: list[str] = Field(default_factory=list, max_length=500)  # fields the person changed: the agent's values for them are dropped


def chats_for(request: Request, repo: Any) -> Any:
    """The conversation store of this tenant (tests put their own on the app state)."""
    own = getattr(request.app.state, "agent_builder_chat_store", None)
    if own is not None:
        return own
    from app.agent_builder.store.chat_repo import ChatRepository

    return ChatRepository(repo._pool, repo.tenant_id)  # noqa: SLF001 - same tenant binding as the repository


def _given(body: _Given) -> dict[str, Any]:
    given: dict[str, Any] = {}
    if body.message and body.message.strip():
        given["message"] = body.message
    if body.files:
        if any(not isinstance(f, dict) or not f.get("blob_path") for f in body.files):
            raise _fail(422, "invalid", "A file could not be read.")
        given["files"] = body.files
    if not given:
        raise _fail(422, "invalid", "Type a message or add a file.")
    return given


def _limit(definition: Any) -> int:
    return definition.chat.max_follow_ups if definition.chat else chat.DEFAULT_FOLLOW_UPS


def _answered(row: dict[str, Any]) -> list[dict[str, Any]]:
    return [t for t in row["turns"] if t["status"] != "failed"]


def _view(conversation_id: str, status: str, turn: int, follow_ups_left: int, **chat_view: Any) -> dict[str, Any]:
    empty = {"reply": "", "values": {}, "missing": [], "matches": [], "notes": [], "checks": []}
    return {"conversation": conversation_id, "status": status, "turn": turn, **empty, **chat_view, "follow_ups_left": follow_ups_left}


async def _run_turn(request: Request, tenant_id: str, actor: Actor, repo: Any, row: dict[str, Any], version: dict[str, Any],
                    given: dict[str, Any], values: dict[str, Any], edited: set[str]) -> tuple[dict[str, Any], dict[str, Any]]:
    """The turn as stored and the answer for the screen."""
    form = chat.parse_form(row["form"])
    known = {f.id for f in form}
    values = {k: v for k, v in values.items() if k in known}
    given = {**given, "form": row["form"], "today": date.today().isoformat()}
    inputs: dict[str, Any] = dict(given)
    if values:
        inputs["values"] = values
    earlier = [{"message": t["inputs"].get("message") or "", "answer": t["output"]} for t in _answered(row)]
    if earlier:
        inputs["conversation"] = earlier
    body = RunBody(version_id=str(version["id"]), inputs=inputs, source=RUN_SOURCE)
    run_inputs, run_files, overrides, refs = await _prepare_run_inputs(request, tenant_id, body, version, actor)
    token = current_run_files.set(run_files)
    try:
        env = await build_runner(request, repo).run_version(str(version["id"]), run_inputs, workflow_id=row["workflow_id"],
                                                            correlation_id=f"chat-{row['id']}", overrides=overrides, extra_refs=refs)
    finally:
        current_run_files.reset(token)
    status = "done" if env.get("status") in ("succeeded", "review") else "failed"
    output = env.get("output") if status == "done" else None
    steps: list[dict[str, Any]] = []
    if env.get("run_id"):
        try:
            steps = await store_for(repo).list_run_steps(str(env["run_id"]))
        except Exception:  # noqa: BLE001 - the answer is still useful without its checks
            steps = []
    turn = {"inputs": {k: v for k, v in given.items() if k in ("message", "files")}, "output": output, "status": status}
    number = len(row["turns"]) + 1
    answered = len(_answered(row)) + (status == "done")
    definition = definition_from_dict(version["definition"])
    left = max(_limit(definition) - max(answered - 1, 0), 0)
    if status == "failed":
        return turn, _view(row["id"], "failed", number, left)
    kept = {k: v for k, v in ((output or {}).get("values") or {}).items() if k in known and k not in edited}
    shown = chat.turn_view(definition, form, {**(output or {}), "values": kept}, steps, max(answered, 1))
    shown["missing"] = chat.missing_fields(form, {**values, **kept})  # what the person already typed is not missing
    shown["ask"] = chat.next_ask(shown["missing"], (output or {}).get("ask"))
    shown.pop("follow_ups_left")
    return turn, _view(row["id"], "done", number, left, **shown)


async def _start_turn(request: Request, tenant_id: str, actor: Actor, repo: Any, chats: Any, row: dict[str, Any], version: dict[str, Any],
                      given: dict[str, Any], values: dict[str, Any], edited: set[str]) -> dict[str, Any]:
    """Runs a claimed turn. Answers with the result when it is quick; otherwise ``running``, and the conversation is read until it ends."""
    number = len(row["turns"]) + 1

    async def turn() -> dict[str, Any]:
        try:
            stored, answer = await asyncio.wait_for(
                _run_turn(request, tenant_id, actor, repo, row, version, given, values, edited), MAX_RUN_S)
        except Exception as exc:  # noqa: BLE001 - a refusal is raised below; anything else is a failed turn
            if getattr(exc, "status_code", None):
                await chats.release(row["id"])
                raise
            logger.warning("agent_chat_turn_failed", extra={"tenant_id": tenant_id, "conversation": row["id"], "error": type(exc).__name__})
            stored = {"inputs": {k: v for k, v in given.items() if k in ("message", "files")}, "output": None, "status": "failed"}
            answer = _view(row["id"], "failed", number, 0)
        await chats.finish(row["id"], stored, answer)
        _log("agent_chat_turn", tenant_id, actor, conversation=row["id"], turn=number, status=answer["status"])
        return answer

    task = asyncio.create_task(turn())
    running = getattr(request.app.state, "agent_builder_chat_tasks", None)
    if running is None:
        running = request.app.state.agent_builder_chat_tasks = set()
    running.add(task)  # keeps the task alive after the call has answered
    task.add_done_callback(running.discard)
    done, _ = await asyncio.wait({task}, timeout=WAIT_S)
    if done:
        return task.result()
    return _view(row["id"], "running", number, 0)


@router.post("/tenants/{tenant_id}/chat-forms/{workflow_id}/conversations", status_code=201)
async def chatapi_start(tenant_id: str, workflow_id: str, request: Request, actor: Actor = Depends(get_actor),
                        repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, StartBody)
    given = _given(body)
    try:
        form = [f.model_dump(exclude_none=True) for f in chat.parse_form(body.form)]
    except ValueError:
        raise _fail(422, "invalid", "The form could not be read.") from None
    store = store_for(repo)
    agent = await store.find_agent_by_slug(body.agent)
    live = str((agent or {}).get("current_version_id") or "")
    if agent is None or agent.get("status") == "archived" or agent.get("kind") != chat.KIND or not live:
        raise _fail(409, "agent_unavailable", "The chat assistant of this form is not available. Fill the form yourself.")
    chats = chats_for(request, repo)
    if await chats.count_today(actor.id) >= MAX_PER_DAY:
        raise _fail(429, "too_many_conversations", "You have reached today's limit for chat. Fill the form yourself.")
    version = await store.get_version(live)
    row = await chats.create(workflow_id=workflow_id, actor=actor.id, agent_id=str(agent["id"]), version_id=live, form=form)
    await chats.claim(row["id"], MAX_RUN_S)
    return {"chat": await _start_turn(request, canon(tenant_id), actor, repo, chats, row, version, given, body.values or {}, set())}


async def _conversation_or_404(chats: Any, conversation_id: str, actor: Actor) -> dict[str, Any]:
    row = await chats.get(conversation_id, actor.id)
    if row is None:
        raise _fail(404, "conversation_not_found", "This conversation ended. Start a new one.")
    return row


@router.post("/tenants/{tenant_id}/chat-forms/conversations/{conversation_id}/turns")
async def chatapi_turn(tenant_id: str, conversation_id: str, request: Request, actor: Actor = Depends(get_actor),
                       repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, TurnBody)
    given = _given(body)
    chats = chats_for(request, repo)
    row = await _conversation_or_404(chats, conversation_id, actor)
    version = await store_for(repo).get_version(row["version_id"])
    limit = _limit(definition_from_dict(version["definition"]))
    if len(_answered(row)) > limit or len(row["turns"]) - len(_answered(row)) >= MAX_FAILED:
        raise _fail(409, "follow_up_limit", "No more questions in this chat. Complete the rest in the form.")
    if not await chats.claim(row["id"], MAX_RUN_S):
        raise _fail(409, "turn_running", "The assistant is still working on your last message.")
    row = await _conversation_or_404(chats, conversation_id, actor)  # read again: a turn may have ended before the claim
    return {"chat": await _start_turn(request, canon(tenant_id), actor, repo, chats, row, version, given, body.values or {}, set(body.edited))}


@router.get("/tenants/{tenant_id}/chat-forms/conversations/{conversation_id}")
async def chatapi_get(tenant_id: str, conversation_id: str, request: Request, actor: Actor = Depends(get_actor),
                      repo: Any = Depends(get_repo)) -> dict[str, Any]:
    row = await _conversation_or_404(chats_for(request, repo), conversation_id, actor)
    number = len(row["turns"])
    since = row.get("running_since")
    if since is not None and (datetime.now(timezone.utc) - since).total_seconds() < MAX_RUN_S:
        return {"chat": _view(row["id"], "running", number + 1, 0)}
    # a turn that never finished (the service restarted) reads as failed
    return {"chat": row["answer"] if since is None and row["answer"] else _view(row["id"], "failed", number, 0)}
