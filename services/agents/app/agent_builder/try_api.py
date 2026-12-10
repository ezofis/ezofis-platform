"""Try it: an interactive test of an agent (Agents module A1a; contract: contracts/agent-builder/evaluation-api.md, section Try it).

One call runs the agent once on what the person typed (and sample files they uploaded) and answers in plain language: the output, which checks
passed or failed, the steps taken. The run is a test run: no workflow, no ticket, only the run record is written. ``target`` says which version:
the open draft (default) or the published one; the server returns ``ran`` with the sentence the screen shows. Token, time, model and run id are in
one ``admin`` key that the .NET API removes for everyone but a Tenant Admin or staff.

A turn runs as a background task. A quick one is answered by the call that started it; a slower one is answered with ``status: running`` and
the screen reads the session until it ends (large documents take minutes, longer than the API waits for a reply).
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import replace
from datetime import date
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.agent_builder import chat, step_sentences
from app.agent_builder.api import RunBody, _body, _prepare_run_inputs, build_runner, get_actor, get_repo
from app.agent_builder.api_common import DEFAULT_ROUTE_ACTIONS, ENDPOINT_ROUTES, Actor
from app.agent_builder.definition import definition_from_dict
from app.agent_builder.eval_api import _agent_or_404, _clean_expected, _clean_notes, _fail, _log, _tags, case_view, store_for
from app.agent_builder.evaluation.scoring import decision_value, with_routed_decision
from app.agent_builder.files import current_run_files
from app.agent_builder.run_panel_api import _clean_inputs, _clean_name
from app.agent_builder.try_sessions import MAX_TURNS, TTL_S, Turn, TrySession, conversation, sessions_for
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-try"], dependencies=[Depends(require_key)])

# Trying an agent costs a model run, like a test run: it needs ``create``. Saving the case needs ``edit``.
DEFAULT_ROUTE_ACTIONS.update({"try_run": ["create"]})
ENDPOINT_ROUTES.update({"tryapi_start": "try_run", "tryapi_turn": "try_run", "tryapi_get": "try_run", "tryapi_end": "try_run", "tryapi_save_case": "eval_write"})

DEFAULT_SET = "Saved from Try it"
RUN_SOURCE = {"kind": "test", "node": "try"}
WAIT_S = 20.0             # how long a call waits for the answer; must stay under the API's wait for this service (30 s)
MAX_RUN_S = 900.0         # a turn running longer than this is stopped
MAX_RUNNING = 3           # turns running at once per tenant


class TryBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: Optional[str] = Field(default=None, max_length=20000)
    fields: Optional[dict[str, Any]] = None
    files: Optional[list[dict[str, Any]]] = None
    target: str = "draft"
    form: Optional[list[dict[str, Any]]] = Field(default=None, max_length=200)  # chat agents: the form to fill


class TurnBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: Optional[str] = Field(default=None, max_length=20000)
    fields: Optional[dict[str, Any]] = None
    files: Optional[list[dict[str, Any]]] = None


class SaveBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    test_set: str = DEFAULT_SET
    turn: Optional[int] = None
    expected: Any = None
    important: Optional[bool] = None
    notes: Optional[str] = None


def _given(message: Optional[str], fields: Optional[dict[str, Any]], files: Optional[list[dict[str, Any]]]) -> dict[str, Any]:
    given: dict[str, Any] = {}
    if message and message.strip():
        given["message"] = message
    if fields:
        given["fields"] = fields
    if files:
        given["files"] = files
    if not given:
        raise HTTPException(status_code=422, detail={"error": "invalid", "detail": "Type a message, fill in a field or add a file to try the agent."})
    return given


async def _target_version(store: Any, agent: dict[str, Any], target: str) -> dict[str, Any]:
    if target not in ("draft", "published"):
        raise HTTPException(status_code=422, detail={"error": "invalid", "detail": "target must be draft or published"})
    versions = await store.list_versions(str(agent["id"]))
    if target == "published":
        live = str(agent.get("current_version_id") or "")
        v = next((v for v in versions if str(v["id"]) == live), None)
        if v is None:
            raise _fail(409, "no_published_version", "This agent has not been published yet. Try the draft instead.")
        return v
    head = versions[0] if versions else None
    if head is None or head["state"] != "draft":
        raise _fail(409, "no_draft", "There are no unpublished changes to try. Try the published version instead.")
    return head


def ran_view(target: str, v: dict[str, Any]) -> dict[str, Any]:
    n = v["number"]
    label = (f"Running your draft (version {n}), not live yet." if target == "draft"
             else f"Running the published version ({n}), live. This is a test: no ticket is created.")
    return {"target": target, "version": {"id": str(v["id"]), "number": n, "state": v["state"]}, "label": label}


def _chat_form(raw: Optional[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """The form a chat test fills, checked before anything runs."""
    try:
        form = chat.parse_form(raw)
    except ValueError:
        raise _fail(422, "invalid", "The form could not be read.") from None
    if not form:
        raise _fail(422, "invalid", "Choose a form for this chat agent to fill.")
    return [f.model_dump(exclude_none=True) for f in form]


def checks_from_steps(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The checks of the final attempt, one line each. Earlier attempts (before a repair) are not shown."""
    last = next((s for s in reversed(steps) if s.get("kind") == "validator"), None)
    if last is None:
        return []
    resp = last.get("response") if isinstance(last.get("response"), dict) else {}
    issues = [i for i in (resp.get("issues") or []) if isinstance(i, dict)]
    if not issues:
        return [{"text": "All checks passed.", "ok": resp.get("accepted") is not False, "severity": "error"}]
    out = []
    for i in issues:
        warn = i.get("severity") == "warn"
        out.append({"text": step_sentences._issue_text(i), "ok": False, "severity": "warning" if warn else "error"})  # noqa: SLF001
    return out


def _summary(status: str, output: Optional[dict[str, Any]], checks: list[dict[str, Any]]) -> str:
    if status == "failed":
        return "The agent could not finish this test. Nothing was changed. Try again."
    decision = decision_value(output) if isinstance(output, dict) else None
    head = "The agent sent this to a person to review." if status == "needs_review" else (f"The agent answered: {decision}." if isinstance(decision, str) else "The agent answered.")
    bad = [c for c in checks if not c["ok"] and c["severity"] == "error"]
    return head + (f" {len(bad)} check{'s' if len(bad) != 1 else ''} failed." if bad else "")


async def _run_turn(request: Request, tenant_id: str, actor: Actor, store: Any, repo: Any, session: TrySession, version: dict[str, Any],
                    given: dict[str, Any], agent: dict[str, Any]) -> dict[str, Any]:
    if session.form is not None:  # kept with the turn, so a saved test case can be run again
        given = {**given, "form": session.form, "today": date.today().isoformat()}
    inputs = dict(given)
    if session.turns:
        inputs["conversation"] = conversation(session)
    body = RunBody(version_id=str(version["id"]), inputs=inputs, source=RUN_SOURCE)
    run_inputs, run_files, overrides, refs = await _prepare_run_inputs(request, tenant_id, body, version, actor)
    token = current_run_files.set(run_files)

    def created(run: dict[str, Any], was_created: bool) -> None:
        session.run_id = str(run["id"])

    try:
        env = await build_runner(request, repo).run_version(str(version["id"]), run_inputs, correlation_id=f"try-{session.id}", overrides=overrides,
                                                            extra_refs=refs, on_run_created=created)
    finally:
        current_run_files.reset(token)
    raw = env.get("status")
    status = "done" if raw == "succeeded" else "needs_review" if raw == "review" else "failed"
    output = env.get("output") if status != "failed" else None
    steps: list[dict[str, Any]] = []
    if env.get("run_id"):
        try:
            steps = await store.list_run_steps(str(env["run_id"]))
        except Exception:  # noqa: BLE001 - the answer is still useful without its steps
            steps = []
    checks = checks_from_steps(steps)
    decided = with_routed_decision(output, version.get("definition"))
    answered = decision_value(decided) if isinstance(decided, dict) else None
    session.turns.append(Turn(inputs=given, output=output, status=status, answered=answered if isinstance(answered, str) else None))
    u = env.get("usage") or {}
    _log("agent_try_run", tenant_id, actor, agent=agent["slug"], target=session.target, agent_version=version["number"], turn=len(session.turns), status=status)
    summary = _summary(status, decided, checks)
    if "token_budget_exceeded" in str(env.get("error") or ""):
        summary = "The agent reached its reading limit before it finished. Raise the reading limit on the Overview tab, then try again."
    answer = {"session": session.id, "turn": len(session.turns), "ran": ran_view(session.target, version), "status": status,
            "summary": summary, "output": output, "checks": checks,
            "steps": [x for x in (step_sentences.sentence_for_step(s) for s in steps) if x][:40],
            "follow_up_allowed": len(session.turns) < MAX_TURNS, "expires_in_minutes": TTL_S // 60,
            "admin": {"run_id": env.get("run_id"), "tokens_in": u.get("tokens_in"), "tokens_out": u.get("tokens_out"), "ms": u.get("latency_ms"),
                      # the run envelope calls it model_ref (e.g. "tenant_default:<model>"); reading "model" left this empty on every Try it run
                      "model": env.get("model_ref"), "version": env.get("agent_version"), "limits": env.get("model_params")}}
    if session.form is not None:
        view = chat.turn_view(definition_from_dict(version["definition"]), chat.parse_form(session.form), output, steps, len(session.turns))
        shown = chat.display_names(chat.parse_form(session.form))
        view["expected"] = {"values": shown.values(view["values"])}  # what a person reads and corrects when saving a test case
        answer["chat"] = view
        answer["follow_up_allowed"] = answer["follow_up_allowed"] and view["follow_ups_left"] > 0
        answer["checks"] = [{"text": c["message"] or c["name"], "ok": c["outcome"] == "passed", "severity": "warning"}
                            for c in view["checks"] if c["outcome"] != "skipped"]
    return answer


def _running_view(session: TrySession) -> dict[str, Any]:
    return {"session": session.id, "turn": len(session.turns) + 1, "ran": session.ran, "status": "running",
            "summary": "The agent is still working on this. Large files can take a few minutes.", "output": None, "checks": [], "steps": [],
            "follow_up_allowed": False, "expires_in_minutes": TTL_S // 60}


async def _steps_so_far(store: Any, session: TrySession) -> list[str]:
    """What the running turn has done, in plain sentences. Progress only: a read that fails just shows none."""
    if not session.run_id:
        return []
    try:
        steps = await store.list_run_steps(session.run_id)
    except Exception:  # noqa: BLE001
        return []
    return [row["text"] for row in step_sentences.narrate(steps)][-40:]


def _failed_view(session: TrySession, given: dict[str, Any], summary: str) -> dict[str, Any]:
    session.turns.append(Turn(inputs=given, output=None, status="failed"))
    return {**_running_view(session), "turn": len(session.turns), "status": "failed", "summary": summary,
            "follow_up_allowed": len(session.turns) < MAX_TURNS}


async def _start_turn(request: Request, tenant_id: str, actor: Actor, store: Any, repo: Any, session: TrySession, version: dict[str, Any],
                      given: dict[str, Any], agent: dict[str, Any]) -> dict[str, Any]:
    """Runs the turn as a task. Answers with the result when it is quick; otherwise ``running``, and the session is read until it ends.
    A refusal or error within the wait is raised to the caller, as for any request."""
    sessions = sessions_for(request.app.state)
    session.ran = ran_view(session.target, version)
    session.run_id = None

    async def turn() -> dict[str, Any]:
        try:
            answer = await asyncio.wait_for(_run_turn(request, tenant_id, actor, store, repo, session, version, given, agent), MAX_RUN_S)
        except asyncio.TimeoutError:
            answer = _failed_view(session, given, "The agent took too long and was stopped. Nothing was changed.")
        session.answer, session.touched = answer, sessions.now()
        return answer

    task = asyncio.create_task(turn())
    session.task = task
    done, _ = await asyncio.wait({task}, timeout=WAIT_S)
    if done:
        return task.result()

    def finished(t: asyncio.Task) -> None:
        if t.cancelled() or t.exception() is None:
            return
        logger.warning("agent_try_run_failed", extra={"tenant_id": tenant_id, "agent": agent["slug"], "error": type(t.exception()).__name__})
        session.answer, session.touched = _failed_view(session, given, _summary("failed", None, [])), sessions.now()

    task.add_done_callback(finished)
    return _running_view(session)


def _check_capacity(sessions: Any, tenant_id: str) -> None:
    if sessions.running_count(tenant_id) >= MAX_RUNNING:
        raise HTTPException(status_code=429, detail={"error": "too_many_tries", "detail": "Other tests are still running. Wait for one to finish."},
                            headers={"Retry-After": "30"})


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/try")
async def tryapi_start(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, TryBody)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    if agent.get("status") == "archived":
        raise _fail(409, "archived", "This agent is archived.")
    given = _given(body.message, body.fields, body.files)
    version = await _target_version(store, agent, body.target)
    form = _chat_form(body.form) if version["definition"].get("kind") == chat.KIND else None
    sessions = sessions_for(request.app.state)
    if sessions.full():
        raise HTTPException(status_code=429, detail={"error": "too_many_tries", "detail": "Too many tests are open. Try again in a minute."}, headers={"Retry-After": "30"})
    _check_capacity(sessions, tenant_id)
    session = sessions.start(tenant_id, actor.id, slug, body.target, str(version["id"]))
    session.form = form
    try:
        return {"try": await _start_turn(request, tenant_id, actor, store, repo, session, version, given, agent)}
    except Exception:
        sessions.end(session.id)
        raise


def _session_or_404(request: Request, tenant_id: str, actor: Actor, slug: str, session_id: str) -> TrySession:
    s = sessions_for(request.app.state).get(session_id, tenant_id, actor.id, slug)
    if s is None:
        raise HTTPException(status_code=404, detail={"error": "session_expired", "detail": "This test session ended. Start a new one."})
    return s


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/try/{session_id}/turns")
async def tryapi_turn(tenant_id: str, slug: str, session_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, TurnBody)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    session = _session_or_404(request, tenant_id, actor, slug, session_id)
    if session.running:
        raise _fail(409, "try_running", "The agent is still working on your last message.")
    _check_capacity(sessions_for(request.app.state), tenant_id)
    if len(session.turns) >= MAX_TURNS:
        raise _fail(422, "invalid", "This test has reached its limit. Start a new one.")
    given = _given(body.message, body.fields, body.files)
    from app.agent_builder.store import NotFoundError

    try:
        version = await store.get_version(session.version_id)
    except NotFoundError:
        raise HTTPException(status_code=404, detail={"error": "session_expired", "detail": "This test session ended. Start a new one."}) from None
    if session.running:  # another call started a turn while this one was reading
        raise _fail(409, "try_running", "The agent is still working on your last message.")
    return {"try": await _start_turn(request, tenant_id, actor, store, repo, session, version, given, agent)}


@router.get("/tenants/{tenant_id}/agents/{slug}/draft/try/{session_id}")
async def tryapi_get(tenant_id: str, slug: str, session_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    store = store_for(repo)
    await _agent_or_404(store, slug)
    session = _session_or_404(request, tenant_id, actor, slug, session_id)
    if session.running:
        steps = await _steps_so_far(store, session)
        if session.running:  # it may have finished while the steps were read
            return {"try": {**_running_view(session), "steps": steps}}
    if session.answer is None:
        raise HTTPException(status_code=404, detail={"error": "session_expired", "detail": "This test session ended. Start a new one."})
    return {"try": session.answer}


@router.delete("/tenants/{tenant_id}/agents/{slug}/draft/try/{session_id}")
async def tryapi_end(tenant_id: str, slug: str, session_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    await _agent_or_404(store_for(repo), slug)
    s = sessions_for(request.app.state).get(session_id, tenant_id, actor.id, slug)
    if s is not None:
        sessions_for(request.app.state).end(session_id)
    return {"ended": True}


@router.post("/tenants/{tenant_id}/agents/{slug}/draft/try/{session_id}/save-case", status_code=201)
async def tryapi_save_case(tenant_id: str, slug: str, session_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    body = await _body(request, SaveBody)
    store = store_for(repo)
    agent = await _agent_or_404(store, slug)
    session = _session_or_404(request, tenant_id, actor, slug, session_id)
    n = body.turn if body.turn is not None else len(session.turns)
    if not 1 <= n <= len(session.turns):
        raise HTTPException(status_code=422, detail={"error": "invalid", "detail": "There is no such turn in this test."})
    turn = session.turns[n - 1]
    name = _clean_name(body.name, "name")
    set_name = _clean_name(body.test_set or DEFAULT_SET, "test_set")
    inputs = _clean_inputs(turn.inputs)
    expected = _clean_expected(body.expected)
    answered = turn.answered
    if inputs.get("form"):  # a chat case: keep the earlier turns, and expect the fields filled in this one
        if expected is not None and isinstance(expected.get("values"), dict):  # typed with field labels; stored by id
            expected = {**expected, "values": chat.display_names(chat.parse_form(inputs["form"])).values(expected["values"], back=True)}
        earlier = conversation(replace(session, turns=session.turns[:n - 1]))
        if earlier:
            inputs["conversation"] = earlier
        if expected is None and isinstance(turn.output, dict) and turn.output.get("values"):
            expected = {"values": turn.output["values"]}
    if expected is None and isinstance(answered, str):
        expected = {"decision": answered}
    elif expected is not None and not inputs.get("form") and not decision_value(expected):
        # The save form offers the agent's whole answer to correct. An agent that answers under a name of its own (``status``)
        # needs that value as the decision too, or an evaluation cannot judge the case.
        version = await store.get_version(session.version_id)
        expected = with_routed_decision(expected, version.get("definition"))
    target = await store.find_test_set(str(agent["id"]), set_name)
    created = target is None
    if target is None:
        target = await store.create_test_set(str(agent["id"]), name=set_name, description="", created_by=actor.id)
    if any(c["name"] == name for c in await store.list_test_cases(str(target["id"]))):
        raise _fail(409, "case_exists", "A test case with this name is already in the set.")
    c = await store.add_test_case(str(target["id"]), name=name, inputs=inputs, expected_accepted=expected, tags=_tags([], body.important),
                                  source="try_it", notes=_clean_notes(body.notes))
    _log("agent_try_case_saved", tenant_id, actor, agent=slug, test_set=str(target["id"]), case=str(c["id"]))
    return {"test_set": {"id": str(target["id"]), "name": target["name"], "created": created}, "case": case_view(c)}
