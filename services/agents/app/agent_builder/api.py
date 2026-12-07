"""Internal run API of the Agent Builder (WP10): run an agent version against an input, read the run record, list runs, health.

Mounted by ``app/main.py`` next to the BYO router. Same trust model as ``byo/api.py``: the .NET API calls with
``X-Gateway-Key`` and states the actor (``X-Actor-Role`` staff | tenant_admin, ``X-Actor``, ``X-Tenant-Id``); this module
enforces the tenant scope. All data is read and written through the tenant-bound ``AgentBuilderRepository``.

    POST /internal/agent-builder/tenants/{tenant}/agent-runs            run (mode "sync" waits; "async" returns 202 + run id)
    GET  /internal/agent-builder/tenants/{tenant}/agent-runs            list (newest first, keyset cursor)
    GET  /internal/agent-builder/tenants/{tenant}/agent-runs/{run_id}   run record with trace (?detail=summary|full)
    POST /internal/agent-builder/tenants/{tenant}/agent-versions/{version_id}/publish   publish a draft once its evaluation passed
    POST /internal/agent-builder/tenants/{tenant}/agents/{slug}/rollback                 re-publish an earlier version (as a new one)
    GET  /internal/agent-builder/tenants/{tenant}/health                tenant database + schema + run counts
    GET  /internal/agent-builder/health                                 subsystem health (no tenant database access)

A run that ends ``review`` or ``failed`` is still HTTP 200 (or 202): the outcome is in the body. HTTP errors are for requests
that never became a run (bad input, unknown agent, no model key storage...). Logs carry only identifiers and counts; payloads in
the trace are redacted and clipped (``observability.redact_value``).
"""
from __future__ import annotations

import asyncio
import base64
import logging
import re
import uuid
from datetime import datetime
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StrictFloat, ValidationError

from app.agent_builder import observability, step_sentences
from app.agent_builder.api_common import Actor, authorize_route, canon, route_key, schema_gate, tenant_pool
from app.agent_builder.files import RunFiles, blob_reader_for, current_run_files, http_422, prepare_inputs, validate_files
from app.config import get_settings
from app.llm.gateway_admin import require_key

logger = logging.getLogger("orchestrator.agent_builder")

router = APIRouter(prefix="/internal/agent-builder", tags=["agent-builder-runs"], dependencies=[Depends(require_key)])

STATUSES = ("queued", "running", "succeeded", "review", "failed")
_ID_RE = re.compile(r"^[A-Za-z0-9._:\-]{1,80}$")


class RunBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    agent: Optional[str] = None          # slug; runs the published version unless ``version`` is given
    version: Optional[int] = None        # version number of ``agent`` (a draft can be run for testing)
    version_id: Optional[str] = None     # alternative to agent (+ version)
    inputs: dict[str, Any]
    mode: Literal["sync", "async"] = "sync"
    idempotency_key: Optional[str] = None
    correlation_id: Optional[str] = None
    workflow_id: Optional[str] = None
    instance_id: Optional[str] = None
    activity_id: Optional[str] = None
    attempt: int = 1
    overrides: Optional[dict[str, Any]] = None  # node_note / validator_severity / ocr (overrides.py)
    source: Optional[dict[str, Any]] = None     # audit only: {"kind": "workflow|test|rerun", "node": "<activity id>"}


# ---------------------------------------------------------------- dependencies
async def get_actor(request: Request, tenant_id: str) -> Actor:
    """Role + permissions against the matched route (api_common.authorize_route; the route table is configuration)."""
    return authorize_route(request, tenant_id, route_key(request))


async def get_repo(request: Request, tenant_id: str, actor: Actor = Depends(get_actor)) -> Any:
    """Tenant-bound repository (schema ensured). Depends on get_actor, so authorization runs before any database access.
    Overridable in tests."""
    from app.agent_builder.store import AgentBuilderRepository

    tenant_id = canon(tenant_id)
    repo = AgentBuilderRepository(await tenant_pool(request, tenant_id), tenant_id)
    await refuse_shared_agent_edit(request, repo, actor)
    await refuse_released_agent_access(request, repo, actor)
    return repo


# A client may use a released agent (releases.py) but not change it or read its instructions: only these routes pass for it.
RELEASED_OPEN_ROUTES = frozenset({"agent_read", "copy_read", "run_create", "run_get", "run_list"})
RELEASED_OPEN_DRAFT_SECTIONS = ("/draft/sections/records",)  # the designer's "Master forms" dropdowns read the master names


async def released_agent(repo: Any, agent: Optional[dict[str, Any]]) -> bool:
    from app.agent_builder.releases import release_marker

    return agent is not None and await release_marker(repo, agent) is not None


async def refuse_released_agent_access(request: Request, repo: Any, actor: Actor) -> None:
    """Released agents (built and tested by EZOFIS in its own tenant, ``releases.py``) are read-only for the client and their instructions,
    skills and rules stay hidden: a client changes the agent's behaviour through the workflow step's settings. Staff pass. Always on (unlike
    ``agent_builder_shared_agents_read_only``), because a release would otherwise overwrite the client's changes."""
    if actor.role == "staff":
        return
    key = route_key(request)
    slug = request.path_params.get("slug")
    if key == "run_get_full":  # the full trace holds the prompt, so the instructions
        from app.agent_builder.store import NotFoundError

        try:
            run = await repo.get_run(str(request.path_params.get("run_id") or ""))
            version = await repo.get_version(str(run["agent_version_id"]))
            agent = await repo.get_agent(str(version["agent_id"]))
        except (NotFoundError, ValueError, KeyError, TypeError):
            return  # the route itself answers 404
        if await released_agent(repo, agent):
            raise HTTPException(status_code=403, detail={"error": "released_agent_hidden",
                                                         "detail": "This agent is provided by EZOFIS; its full run detail is not shown."})
        return
    if not slug or key in RELEASED_OPEN_ROUTES:
        return
    if key == "draft_read" and request.url.path.endswith(RELEASED_OPEN_DRAFT_SECTIONS):
        return
    if await released_agent(repo, await repo.find_agent_by_slug(slug)):
        raise HTTPException(status_code=403, detail={"error": "released_agent_read_only",
                                                     "detail": "This agent is provided by EZOFIS and cannot be changed here. Change its behaviour in the "
                                                               "workflow step's settings (master forms, step note, check severity)."})


SHARED_EDIT_ROUTES = frozenset({"draft_write", "data_write", "draft_settings_write"})


async def refuse_shared_agent_edit(request: Request, repo: Any, actor: Actor) -> None:
    """Edit scope: with ``agent_builder_shared_agents_read_only`` on, a customer cannot change an agent EZOFIS installed (staff can). They edit an own
    copy for the workflow (``workflow_copy_api``), which is an ordinary agent and passes. Off by default."""
    if actor.role == "staff" or not getattr(get_settings(), "agent_builder_shared_agents_read_only", False):
        return
    slug = request.path_params.get("slug")
    if not slug or route_key(request) not in SHARED_EDIT_ROUTES:
        return
    from app.agent_builder.store.workflow_copy_repo import is_ezofis_built

    agent = await repo.find_agent_by_slug(slug)
    if agent is not None and is_ezofis_built(agent):
        raise HTTPException(status_code=403, detail={"error": "shared_agent_edit_in_copy",
                                                     "detail": "This agent is shared by EZOFIS. Make a copy for this workflow and edit that."})


def build_runner(request: Request, repo: Any) -> Any:
    """The runner for this request. ``app.state.agent_builder_runner_factory(request, repo)`` replaces it (tests)."""
    override = getattr(request.app.state, "agent_builder_runner_factory", None)
    if override is not None:
        return override(request, repo)
    from app.agent_builder.byo import service as byo_service
    from app.agent_builder.byo.crypto import SecretBox, SecretKeyUnavailable
    from app.agent_builder.runner import AgentRunner, TenantDefaultResolver
    from app.agent_builder.validators.adapter import cel_validator_factory

    st = request.app.state
    provider = None
    try:
        box = SecretBox.from_settings(get_settings())

        async def pool_for(tid: str) -> Any:
            return await tenant_pool(request, tid)

        provider = byo_service.make_byo_provider(pool_for, box)
    except SecretKeyUnavailable:
        provider = None  # no BYO key storage: tenant_byo agents fail with a clear model_resolution error
    factory = getattr(st, "agent_builder_validator_factory", None)
    if factory is None:
        factory = cel_validator_factory()
        st.agent_builder_validator_factory = factory
    resolver = TenantDefaultResolver(getattr(st, "catalog_store", None), byo_provider=provider)
    charger = None
    if get_settings().agent_builder_charge_credits and getattr(st, "ezofis_client", None) is not None:
        from app.agent_builder.credits import ezofis_credit_charger

        charger = ezofis_credit_charger(st.ezofis_client)
    records = None
    if getattr(st, "ezofis_client", None) is not None:
        from app.agent_builder.connections import ezofis_connector_records

        records = ezofis_connector_records(st.ezofis_client)
    return AgentRunner(repo, resolver, validator_factory=factory, credit_charger=charger, connector_records=records)


class AsyncRuns:
    """The background runs of this process: bounded admission, shutdown cancels them (a cancelled run is recorded as failed
    ``interrupted``, never left ``running``)."""

    def __init__(self, limit: int):
        self.limit = max(1, limit)
        self.tasks: set[asyncio.Task] = set()

    @property
    def in_flight(self) -> int:
        return len(self.tasks)

    def full(self) -> bool:
        return len(self.tasks) >= self.limit

    def spawn(self, coro: Any) -> asyncio.Task:
        task = asyncio.get_running_loop().create_task(coro)
        self.tasks.add(task)
        observability.async_run_started()

        def done(t: asyncio.Task) -> None:
            self.tasks.discard(t)
            observability.async_run_ended()

        task.add_done_callback(done)
        return task

    async def shutdown(self, timeout_s: float = 5.0) -> None:
        tasks = list(self.tasks)
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.wait(tasks, timeout=timeout_s)


def async_runs(request: Request) -> AsyncRuns:
    ar = getattr(request.app.state, "agent_builder_async_runs", None)
    if ar is None:
        ar = AsyncRuns(getattr(get_settings(), "agent_builder_max_concurrent_runs", 4))
        request.app.state.agent_builder_async_runs = ar
    return ar


# ------------------------------------------------------------------ helpers
async def _body(request: Request, model: type[BaseModel]) -> Any:
    """Parse by hand: FastAPI's automatic 422 echoes the offending input, which here can be a whole document."""
    limit = int(getattr(get_settings(), "agent_builder_max_input_bytes", 5_000_000))
    too_big = HTTPException(status_code=413, detail=f"request body is larger than {limit} bytes")
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise too_big
    chunks: list[bytes] = []
    size = 0
    async for chunk in request.stream():  # stop reading as soon as the cap is passed
        size += len(chunk)
        if size > limit:
            raise too_big
        chunks.append(chunk)
    raw_bytes = b"".join(chunks)
    try:
        import json

        return model.model_validate(json.loads(raw_bytes))
    except ValidationError as exc:
        problems = "; ".join(f"{'.'.join(str(p) for p in e['loc'])}: {e['msg']}" for e in exc.errors())
        raise HTTPException(status_code=422, detail=problems[:300]) from None
    except Exception:  # noqa: BLE001 - malformed JSON
        raise HTTPException(status_code=422, detail="body must be a JSON object") from None


def _uuid(value: str, what: str) -> str:
    try:
        return str(uuid.UUID(str(value)))
    except ValueError:
        raise HTTPException(status_code=422, detail=f"{what} is not a valid id") from None


def _iso(v: Any) -> Any:
    return v.isoformat() if isinstance(v, datetime) else v


def _jsonable(rec: dict[str, Any]) -> dict[str, Any]:
    return {k: (v.isoformat() if isinstance(v, datetime) else str(v) if isinstance(v, uuid.UUID) else v) for k, v in rec.items()}


async def _resolve_version(repo: Any, body: RunBody) -> dict[str, Any]:
    from app.agent_builder.store import NotFoundError

    if body.version_id and body.agent:
        raise HTTPException(status_code=422, detail="give either agent (with an optional version) or version_id, not both")
    try:
        if body.version_id:
            version = await repo.get_version(_uuid(body.version_id, "version_id"))
            agent = await repo.get_agent(str(version["agent_id"]))
        elif body.agent:
            agent = await repo.find_agent_by_slug(body.agent)
            if agent is None:
                raise NotFoundError("agent not found")
            if body.version is not None:
                version = await repo.get_version_by_number(str(agent["id"]), body.version)
            elif agent.get("current_version_id"):
                version = await repo.get_version(str(agent["current_version_id"]))
            else:
                raise HTTPException(status_code=409, detail="the agent has no published version; run a specific version instead")
        else:
            raise HTTPException(status_code=422, detail="give agent (slug) or version_id")
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Agent or version not found.") from None
    if agent.get("status") == "archived":
        raise HTTPException(status_code=409, detail="the agent is archived")
    return version


def _correlation(request: Request, body: RunBody) -> str:
    cid = (body.correlation_id or "").strip()
    if cid:
        if not _ID_RE.match(cid):
            raise HTTPException(status_code=422, detail="correlation_id may contain letters, digits and . _ : - (max 80)")
        return cid
    return getattr(request.state, "correlation_id", None) or uuid.uuid4().hex


# ----------------------------------------------------------------- run
@router.post("/tenants/{tenant_id}/agent-runs")
async def create_run(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)):
    from fastapi.responses import JSONResponse

    body = await _body(request, RunBody)
    for name in ("idempotency_key", "workflow_id", "instance_id", "activity_id"):
        val = getattr(body, name)
        if val is not None and not _ID_RE.match(val):
            why = f"it is {len(val)} characters long" if len(val) > 80 else "it has characters outside those"
            raise HTTPException(status_code=422, detail=f"{name} may contain letters, digits and . _ : - (max 80); {why}")
    if not 1 <= body.attempt <= 1000:
        raise HTTPException(status_code=422, detail="attempt must be between 1 and 1000")
    version = await _resolve_version(repo, body)
    correlation_id = _correlation(request, body)
    inputs, run_files, overrides, extra_refs = await _prepare_run_inputs(request, tenant_id, body, version, actor)
    runner = build_runner(request, repo)
    kwargs = dict(workflow_id=body.workflow_id, instance_id=body.instance_id, activity_id=body.activity_id, attempt=body.attempt,
                  correlation_id=correlation_id, idempotency_key=body.idempotency_key, overrides=overrides, extra_refs=extra_refs)
    logger.info("agent_run_requested", extra={
        "tenant_id": tenant_id, "agent_version_id": str(version["id"]), "mode": body.mode, "actor": actor.id, "actor_role": actor.role,
        "correlation_id": correlation_id, "input_keys": sorted(body.inputs)[:20], "source_kind": (body.source or {}).get("kind")})

    if body.mode == "sync":
        token = current_run_files.set(run_files)
        try:
            envelope = await runner.run_version(str(version["id"]), inputs, **kwargs)
        finally:
            current_run_files.reset(token)
        return JSONResponse(_jsonable_envelope(envelope), status_code=200)

    runs = async_runs(request)
    if runs.full():
        raise HTTPException(status_code=429, detail="too many agent runs are in progress; retry shortly", headers={"Retry-After": "5"})
    created: asyncio.Future = asyncio.get_running_loop().create_future()
    state: dict[str, Any] = {}

    def on_created(run: dict[str, Any], was_created: bool) -> None:
        state["run_id"] = str(run["id"])
        if not created.done():
            created.set_result((str(run["id"]), was_created))

    async def job() -> None:
        token = observability.bind_correlation(correlation_id)
        try:
            await runner.run_version(str(version["id"]), inputs, on_run_created=on_created, **kwargs)
        except asyncio.CancelledError:
            await _mark_interrupted(repo, state.get("run_id"), tenant_id, correlation_id)
            raise
        except Exception as exc:  # noqa: BLE001 - reported through the future or the run record
            logger.error("agent_run_background_failed", extra={"tenant_id": tenant_id, "correlation_id": correlation_id, "error_type": type(exc).__name__})
            if not created.done():
                created.set_exception(exc)
        finally:
            if token is not None:
                try:
                    from app.control.audit import correlation_id_ctx

                    correlation_id_ctx.reset(token)
                except Exception:  # noqa: BLE001
                    pass

    current_run_files.set(run_files)  # the spawned task copies this context: the text-layer tools read blobs through it
    task = runs.spawn(job())
    try:
        run_id, was_created = await asyncio.wait_for(created, timeout=30)
    except asyncio.TimeoutError:
        task.cancel()
        raise HTTPException(status_code=503, detail="the run could not be started in time") from None
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise _start_failure(exc) from None
    return JSONResponse({"run_id": run_id, "status": "running", "mode": "async", "correlation_id": correlation_id,
                         "created": was_created, "location": f"/internal/agent-builder/tenants/{tenant_id}/agent-runs/{run_id}"},
                        status_code=202 if was_created else 200)


_SOURCE_KINDS = ("workflow", "test", "rerun")


async def _prepare_run_inputs(request: Request, tenant_id: str, body: RunBody, version: dict[str, Any], actor: Actor) -> tuple[dict[str, Any], Optional[RunFiles], dict[str, Any], dict[str, Any]]:
    """Validate and resolve what the caller sent: files (blob paths -> this tenant's container only), overrides, source; run the
    server-side document preparation for agents that declare ``inputs.documents``. Everything wrong is a 422 before a run exists."""
    from app.agent_builder.definition import definition_from_dict
    from app.agent_builder.overrides import validate_overrides

    st = get_settings()
    definition = definition_from_dict(version["definition"])
    inputs = dict(body.inputs)
    run_files: Optional[RunFiles] = None
    if inputs.get("files") is not None:
        try:
            inputs["files"] = validate_files(inputs["files"], allow_local_paths=bool(getattr(st, "agent_builder_allow_local_paths", False)),
                                             prefix=getattr(st, "azure_blob_container_prefix", "ezts") or "ezts")
        except ValueError as exc:
            raise http_422(str(exc)) from None
        if any(f.get("blob_path") for f in inputs["files"]):
            run_files = RunFiles(canon(tenant_id), blob_reader_for(request.app.state), int(getattr(st, "agent_builder_max_file_bytes", 100_000_000)))
            await run_files.warm(inputs["files"])
    try:
        overrides = validate_overrides(definition, body.overrides)
    except ValueError as exc:
        raise http_422(str(exc)) from None
    # Images and scanned PDF pages are read through the OCR service unless the node turned OCR off. The reader is bound to this
    # request's context, so prepare_inputs (worker thread), the sync run and the spawned async run all see it.
    from app.agent_builder.docprep.ocr import current_ocr, reader_for_mode

    current_ocr.set(reader_for_mode(overrides.get("ocr"), st))
    source = body.source
    if source is not None:
        if not isinstance(source, dict) or source.get("kind") not in _SOURCE_KINDS or set(source) - {"kind", "node"} or not _ID_RE.match(str(source.get("node", "x"))):
            raise http_422("source must be {kind: workflow|test|rerun, node: <activity id>}")
    inputs = await prepare_inputs(definition, inputs, run_files)
    refs: dict[str, Any] = {"actor_role": actor.role, "actor": actor.id}
    if source:
        refs["source"] = source
    if run_files is not None:
        refs["blob_files"] = [f["blob_path"] for f in (body.inputs.get("files") or []) if isinstance(f, dict) and isinstance(f.get("blob_path"), str)][:50]
    return inputs, run_files, overrides, refs


def _start_failure(exc: Exception) -> HTTPException:
    from app.agent_builder.store import NotFoundError

    if isinstance(exc, NotFoundError):
        return HTTPException(status_code=404, detail="Agent or version not found.")
    if isinstance(exc, ValueError):
        return HTTPException(status_code=422, detail="The agent definition cannot be run.")
    logger.error("agent_run_start_failed", extra={"error_type": type(exc).__name__})
    return HTTPException(status_code=500, detail="The run could not be started.")


async def _mark_interrupted(repo: Any, run_id: Optional[str], tenant_id: str, correlation_id: str) -> None:
    if not run_id:
        return
    try:
        run = await repo.get_run(run_id)
        if run["status"] in ("running", "queued"):
            await repo.finish_run(run_id, status="failed", error="interrupted: the service stopped before the run finished")
            logger.warning("agent_run_interrupted", extra={"run_id": run_id, "tenant_id": tenant_id, "correlation_id": correlation_id})
    except Exception:  # noqa: BLE001
        logger.warning("agent_run_interrupt_record_failed", extra={"run_id": run_id, "tenant_id": tenant_id})


def _jsonable_envelope(env: dict[str, Any]) -> dict[str, Any]:
    return env  # the envelope is already plain JSON types (ids are text)


# -------------------------------------------------------------- run record
def build_trace(steps: list[dict[str, Any]], detail: str, final_status: Optional[str] = None) -> dict[str, Any]:
    """Compact, redacted view of the stored steps. ``detail=full`` keeps each step's (redacted, clipped) request/response."""
    full = detail == "full"
    out_steps: list[dict[str, Any]] = []
    model_calls, tool_calls, validators, repairs = [], [], [], []
    for s in steps:
        req, resp = s.get("request") or {}, s.get("response") or {}
        kind = s["kind"]
        row: dict[str, Any] = {"seq": s["seq"], "kind": kind, "ms": s.get("ms"), "tokens_in": s.get("tokens_in", 0), "tokens_out": s.get("tokens_out", 0),
                               "at": s["created_at"].isoformat() if isinstance(s.get("created_at"), datetime) else s.get("created_at"),
               "sentence": step_sentences.sentence_for_step(s)}
        if kind == "model_call":
            calls = [c.get("name") for c in resp.get("tool_calls", [])]
            info = {"model": resp.get("model"), "finish_reason": resp.get("finish_reason"), "tool_calls": calls, "attempts": resp.get("attempts"),
                    "fell_back": resp.get("fell_back"), "forced_final": req.get("forced_final"), "dropped_params": resp.get("dropped_params")}
            if req.get("stats"):
                info["stats"] = req["stats"]  # request size numbers: input_chars, input_tokens_estimate, n_messages, tools, max_output_tokens, reasoning_effort
            if resp.get("status") == "failed":  # a call that failed for good: which models were tried, how, how often
                info.update({"status": "failed", "failure_kind": resp.get("kind"), "tried": resp.get("tried")})
            row.update(info)
            info["cached_tokens"] = resp.get("cached_tokens", 0)
            row["cached_tokens"] = info["cached_tokens"]
            model_calls.append({"seq": s["seq"], **info, "tokens_in": s.get("tokens_in", 0), "tokens_out": s.get("tokens_out", 0), "ms": s.get("ms")})
        elif kind == "tool_call":
            name = req.get("name") or req.get("event")
            ok = resp.get("ok")
            err = resp.get("error")
            row.update({"name": name, "ok": ok, "error": observability.clip(err, 300) if err else None,
                        "arguments": observability.redact_value(req.get("arguments"), limit=500)})
            tool_calls.append({"seq": s["seq"], "name": name, "ok": ok, "ms": s.get("ms"), "error": row["error"]})
        elif kind == "validator":
            issues = observability.redact_value(resp.get("issues", []), limit=300)
            row.update({"accepted": resp.get("accepted"), "issues": issues})
            validators.append({"seq": s["seq"], "accepted": resp.get("accepted"), "issues": issues})
        elif kind == "repair":
            errs = observability.redact_value(resp.get("errors", []), limit=300)
            row.update({"round": req.get("round"), "max_repairs": req.get("max_repairs"), "errors": errs})
            repairs.append({"seq": s["seq"], "round": req.get("round"), "errors": errs})
        if full:
            row["request"] = observability.redact_value(req, limit=20000)
            row["response"] = observability.redact_value(resp, limit=20000)
        out_steps.append(row)
    return {"detail": "full" if full else "summary", "steps": out_steps, "model_calls": model_calls, "tool_calls": tool_calls,
            "validator_results": validators, "repairs": repairs, "narrative": step_sentences.narrate(steps, final_status=final_status)}


@router.get("/tenants/{tenant_id}/agent-runs/{run_id}")
async def get_run(tenant_id: str, run_id: str, request: Request, detail: Literal["summary", "full"] = "summary",
                  actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.runner import AgentRunner
    from app.agent_builder.store import NotFoundError

    rid = _uuid(run_id, "run id")
    try:
        run = await repo.get_run(rid)
        steps = await repo.list_run_steps(rid)
        envelope = await AgentRunner(repo, None).build_envelope(rid)
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Run not found.") from None
    return {
        "run": envelope,
        "record": {
            "status": run["status"], "outcome": run.get("outcome"), "started_at": _iso(run.get("started_at")), "finished_at": _iso(run.get("finished_at")),
            "workflow_id": run.get("workflow_id"), "instance_id": run.get("instance_id"), "activity_id": run.get("activity_id"), "attempt": run.get("attempt"),
            "model_ref": run.get("model_ref"), "tokens_in": run.get("tokens_in"), "tokens_out": run.get("tokens_out"), "latency_ms": run.get("latency_ms"),
            "cached_tokens_in": envelope["usage"].get("cached_tokens_in", 0),
            "correlation_id": run.get("correlation_id"), "resource_revisions": run.get("resource_revisions"), "agent_version_id": str(run["agent_version_id"]),
        },
        "trace": build_trace(steps, detail, run["status"]),
    }


# --------------------------------------------------------------------- list
def _encode_cursor(started_at: datetime, run_id: str) -> str:
    return base64.urlsafe_b64encode(f"{started_at.isoformat()}|{run_id}".encode()).decode().rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, str]:
    try:
        raw = base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)).decode()
        ts, rid = raw.split("|", 1)
        return datetime.fromisoformat(ts), str(uuid.UUID(rid))
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=422, detail="cursor is not valid") from None


@router.get("/tenants/{tenant_id}/agent-runs")
async def list_runs(tenant_id: str, request: Request, agent: Optional[str] = None, status: Optional[str] = None, outcome: Optional[str] = None,
                    instance_id: Optional[str] = None, activity_id: Optional[str] = None, limit: int = 50, cursor: Optional[str] = None, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    if status is not None and status not in STATUSES:
        raise HTTPException(status_code=422, detail=f"status must be one of {', '.join(STATUSES)}")
    if outcome is not None and len(outcome) > 40:
        raise HTTPException(status_code=422, detail="outcome is too long")
    if not 1 <= limit <= 200:
        raise HTTPException(status_code=422, detail="limit must be between 1 and 200")
    for name, val in (("instance_id", instance_id), ("activity_id", activity_id)):
        if val is not None and not _ID_RE.match(val):
            raise HTTPException(status_code=422, detail=f"{name} may contain letters, digits and . _ : - (max 80)")
    agent_id = None
    if agent:
        found = await repo.find_agent_by_slug(agent)
        if found is None:
            return {"runs": [], "next_cursor": None}
        agent_id = str(found["id"])
    before = _decode_cursor(cursor) if cursor else None
    rows = await repo.list_runs(agent_id=agent_id, status=status, outcome=outcome, limit=limit + 1, before=before,
                                instance_id=instance_id, activity_id=activity_id)
    page = rows[:limit]
    nxt = _encode_cursor(page[-1]["started_at"], str(page[-1]["id"])) if len(rows) > limit and page else None
    return {"runs": [_jsonable(r) for r in page], "next_cursor": nxt}


# ------------------------------------------------------------------- health
def _validator_engine_available() -> bool:
    try:
        import cel_expr_python  # noqa: F401

        return True
    except Exception:  # noqa: BLE001
        return False


@router.get("/health")
async def subsystem_health(request: Request) -> dict[str, Any]:
    """Subsystem health without touching any tenant database. Gateway key only (no actor)."""
    from app.agent_builder.byo.crypto import SecretBox, SecretKeyUnavailable
    from app.agent_builder.store.schema import load_migrations

    problems: list[str] = []
    if getattr(request.app.state, "ap_tenant_pools", None) is None:
        problems.append("tenant_databases_unavailable")
    cel = _validator_engine_available()
    if not cel:
        problems.append("validator_engine_missing")
    try:
        SecretBox.from_settings(get_settings())
        byo = True
    except SecretKeyUnavailable:
        byo = False
    gate = schema_gate(request)
    if gate.mode == "off":
        problems.append("schema_management_off")
    runs = async_runs(request)
    return {
        "status": "ok" if not problems else "degraded", "problems": problems,
        "schema": {**gate.snapshot(), "latest_migration": load_migrations()[-1].version},
        "validator_engine": cel, "byo_key_storage": byo,
        "async_runs": {"in_flight": runs.in_flight, "limit": runs.limit},
    }


@router.get("/tenants/{tenant_id}/health")
async def tenant_health(tenant_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """The tenant's schema is current and how its runs look. Runs 'running' for over an hour are reported as stale (a crash can
    orphan one; they are never started again automatically)."""
    from app.agent_builder.store.schema import load_migrations

    stats = await repo.run_stats(stale_after_s=int(getattr(get_settings(), "agent_builder_stale_run_s", 3600)))
    return {"status": "degraded" if stats["stale_running"] else "ok", "schema_version": load_migrations()[-1].version, **stats}


# ------------------------------------------------------------ publish / rollback
def server_thresholds() -> dict[str, Any]:
    st = get_settings()
    return {"min_critical_pass_rate": float(getattr(st, "agent_builder_publish_min_critical_pass_rate", 1.0)),
            "min_overall_match": getattr(st, "agent_builder_publish_min_overall_match", None),
            "max_failed_rate": float(getattr(st, "agent_builder_publish_max_failed_rate", 0.0))}


class PolicyBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    min_critical_pass_rate: Optional[StrictFloat] = None  # 0..1; null = server default
    min_overall_match: Optional[StrictFloat] = None       # 0..1; null = server default (none)


class PublishBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    evaluation_id: Optional[str] = None  # a stored evaluation of this version; default: the version's latest completed one


class RollbackBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: int


def _version_view(v: dict[str, Any]) -> dict[str, Any]:
    return {"id": str(v["id"]), "agent_id": str(v["agent_id"]), "number": v["number"], "state": v["state"], "content_hash": v.get("content_hash"),
            "published_at": _iso(v.get("published_at")), "meta": v.get("meta") or {}}


async def _check_publish_etag(request: Request, repo: Any, version: dict[str, Any]) -> None:
    """Gap G-13: with ``If-Match`` the publish goes ahead only while this version is still the agent's head with that ETag, i.e. exactly what
    the person was shown. A draft edited in place (gate on) keeps its id but changes its ETag, so a change after the confirmation is refused
    with 409 ``stale_etag``. Without the header nothing changes (the web)."""
    from app.agent_builder.store.draft_repo import DraftRepository, etag_of

    raw = (request.headers.get("if-match") or "").strip()
    if raw.startswith("W/"):
        raw = raw[2:]
    expected = raw.strip('"')
    if not expected:
        return
    head = await DraftRepository(repo).head(str(version["agent_id"]))
    if str(head["id"]) != str(version["id"]) or etag_of(head) != expected:
        raise HTTPException(status_code=409, detail={"error": "stale_etag", "current_etag": etag_of(head),
                                                     "detail": "The agent changed after you read it. Read it again and ask the person again before publishing."})


@router.post("/tenants/{tenant_id}/agent-versions/{version_id}/publish")
async def publish_version(tenant_id: str, version_id: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Publish a draft version. Needs a passing stored evaluation of exactly this definition (publish.py), unless the server runs
    with AGENT_BUILDER_PUBLISH_GATE=false (then the audit record says the gate was off). The previous published version is retired
    and stays available for rollback. Who published and the evidence are recorded in the version's meta; the time is published_at."""
    from app.agent_builder.definition import DefinitionError
    from app.agent_builder.publish import PublishGateError, check_gate
    from app.agent_builder.store import ImmutableVersionError, NotFoundError

    body = await _body(request, PublishBody)
    vid = _uuid(version_id, "version id")
    if body.evaluation_id:
        _uuid(body.evaluation_id, "evaluation_id")
    st = get_settings()
    try:
        version = await repo.get_version(vid)
        if version["state"] != "draft":
            raise HTTPException(status_code=409, detail=f"version {version['number']} is already {version['state']}; only a draft can be published")
        await _check_publish_etag(request, repo, version)
        if getattr(st, "agent_builder_publish_gate", True):
            evidence = await check_gate(repo, version, evaluation_id=body.evaluation_id, server=server_thresholds())
        else:
            evidence = {"gate": "disabled"}
        from app.agent_builder.validators.adapter import publish_check

        published = await repo.publish_version(vid, check=publish_check, expected_hash=version.get("content_hash"), meta={"published_by": actor.id, "published_by_role": actor.role, "publish_evidence": evidence})
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    except PublishGateError as exc:
        logger.warning("agent_version_publish_refused", extra={"tenant_id": tenant_id, "agent_version_id": vid, "actor": actor.id, "reasons": exc.reasons[:5]})
        raise HTTPException(status_code=409, detail={"error": "publish_gate_failed", "reasons": exc.reasons}) from None
    except DefinitionError as exc:
        raise HTTPException(status_code=422, detail={"error": "definition_check_failed", "issues": [observability.clip(str(i), 300) for i in exc.issues][:20]}) from None
    except ImmutableVersionError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    logger.info("agent_version_published", extra={"tenant_id": tenant_id, "agent_version_id": vid, "agent_version": published["number"], "actor": actor.id, "actor_role": actor.role})
    return {"version": _version_view(published), "gate": evidence}


@router.post("/tenants/{tenant_id}/agents/{slug}/rollback")
async def rollback_agent(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Re-publish an earlier version: a NEW version (next number) with the same definition becomes current, the current one is
    retired. Earlier versions already passed the gate when they were published, so rollback is not gated again."""
    from app.agent_builder.store import NotFoundError

    body = await _body(request, RollbackBody)
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    try:
        created = await repo.rollback_to_version(str(agent["id"]), body.version, created_by=actor.id,
                                                 meta={"rolled_back_by": actor.id, "rolled_back_by_role": actor.role})
    except NotFoundError:
        raise HTTPException(status_code=404, detail="Version not found.") from None
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    logger.info("agent_version_rolled_back", extra={"tenant_id": tenant_id, "agent": slug, "from_version": body.version, "agent_version": created["number"], "actor": actor.id})
    return {"version": _version_view(created)}


def _tenant_defaults(tenant: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    """The account's values for the two per-agent fields (None for a repository without a pool)."""
    return None if tenant is None else {k: tenant[k] for k in ("min_critical_pass_rate", "min_overall_match")}


@router.get("/tenants/{tenant_id}/agents/{slug}/publish-policy")
async def get_publish_policy(tenant_id: str, slug: str, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    from app.agent_builder.publish import effective_thresholds

    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    from app.agent_builder import settings_api

    policy = agent.get("publish_policy") or {}
    tenant = await settings_api.load_rules(repo, server_thresholds())
    return {"policy": policy, "tenant_defaults": _tenant_defaults(tenant), "effective": effective_thresholds(policy, server_thresholds(), tenant)}


@router.put("/tenants/{tenant_id}/agents/{slug}/publish-policy")
async def set_publish_policy(tenant_id: str, slug: str, request: Request, actor: Actor = Depends(get_actor), repo: Any = Depends(get_repo)) -> dict[str, Any]:
    """Set the agent's pass margins (both fields replaced; null = server default). Values must be between 0 and 1."""
    from app.agent_builder.publish import effective_thresholds

    raw = await request.body()
    try:
        import json

        data = json.loads(raw)
        if isinstance(data, dict):  # JSON integers 0 and 1 are valid thresholds
            data = {k: (float(v) if isinstance(v, int) and not isinstance(v, bool) else v) for k, v in data.items()}
        body = PolicyBody.model_validate(data)
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=422, detail="body must be {min_critical_pass_rate, min_overall_match}: numbers between 0 and 1, or null") from None
    for name in ("min_critical_pass_rate", "min_overall_match"):
        v = getattr(body, name)
        if v is not None and not 0.0 <= v <= 1.0:
            raise HTTPException(status_code=422, detail=f"{name} must be between 0 and 1")
    agent = await repo.find_agent_by_slug(slug)
    if agent is None:
        raise HTTPException(status_code=404, detail="Agent not found.")
    from app.agent_builder import settings_api

    tenant = await settings_api.load_rules(repo, server_thresholds())
    for name, label in (("min_critical_pass_rate", "important cases"), ("min_overall_match", "correct decisions")):  # decision 4: tighten only
        v, floor = getattr(body, name), None if tenant is None else tenant[name]["value"]
        if v is not None and floor is not None and v < float(floor):
            raise HTTPException(status_code=422, detail={"error": "looser_than_tenant", "field": name, "minimum": float(floor),
                                                         "detail": f"An agent can ask for more than the account default, not less. The account default for {label} is {float(floor):.0%}."})
    policy = await repo.set_publish_policy(str(agent["id"]), body.model_dump(), actor=actor.id)
    logger.info("agent_publish_policy_set", extra={"tenant_id": tenant_id, "agent": slug, "actor": actor.id, "actor_role": actor.role,
                                                   "min_critical_pass_rate": body.min_critical_pass_rate, "min_overall_match": body.min_overall_match})
    return {"policy": policy, "tenant_defaults": _tenant_defaults(tenant), "effective": effective_thresholds(policy, server_thresholds(), tenant)}
