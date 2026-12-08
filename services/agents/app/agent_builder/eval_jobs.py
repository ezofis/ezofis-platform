"""Background evaluations for the Evaluation API (Agents module, slice A1a).

``start_evaluation`` runs the existing :class:`~app.agent_builder.evaluation.runner.EvalRunner` as a background task of this process and returns the
evaluation id as soon as the stored ``eval_run`` row exists. Progress is not kept in memory: it is the number of stored ``eval_result`` rows, so any
instance can answer a poll. The task registry only exists to cancel an evaluation and to stop them at shutdown (a cancelled evaluation is recorded
as ``cancelled`` by the runner and can never be used for publishing).

The cases of an evaluation are the agent's stored test cases. The runner normally copies cases into a set of its own; here the stored cases are used
as they are (``StoredCasesRunner``), so results point at the cases the person sees and no hidden copies appear in the lists.
"""
from __future__ import annotations

import asyncio
import copy
import logging
import re
from typing import Any, Optional

from app.agent_builder.evaluation.cases import EvalCase
from app.agent_builder.evaluation.runner import EvalRunner, EvalSettings
from app.agent_builder.evaluation.scoring import decision_value

logger = logging.getLogger("orchestrator.agent_builder")

EVAL_KIND = "qualifier"  # generic decision cases are scored by comparing the decision (scoring.evaluate_qualifier)
# What a case may hand to the agent; tickets are not evaluated yet. The last three belong to chat cases: the form to fill, the day
# "next Friday" was said on, and the earlier turns.
RUN_INPUT_KEYS = ("message", "fields", "files", "form", "today", "conversation")
# Only files uploaded as sample files (the shape the API issues): a case can never make an evaluation read another document of the tenant.
TEST_FILE_PATH_RE = re.compile(r"^agent-test/\d{4}/\d{2}/\d{2}/[0-9a-f]{32}_[A-Za-z0-9._\- ]{1,120}$")
STALE_AFTER_S = 3 * 3600  # a "running" evaluation older than this is shown as stopped (its process most likely went away)
DEFAULT_CONCURRENCY = 2
RUN_TIMEOUT_S = 900.0     # one run of one case; large documents take minutes


def case_to_eval_case(row: dict[str, Any], set_name: str) -> EvalCase:
    return EvalCase(case_id=str(row["id"]), kind=case_kind(row), inputs=prepare_case_inputs(row.get("inputs") or {}),
                    expected_accepted=row.get("expected_accepted") or None, tags=[str(t) for t in (row.get("tags") or [])], split="dev", set_name=set_name)


def needs_files(row: dict[str, Any]) -> bool:
    """The case cannot be run: it needs a ticket, or a file of it is not a stored sample file."""
    inputs = row.get("inputs") or {}
    return bool(inputs.get("ticket")) or any(not TEST_FILE_PATH_RE.match(str(f.get("blob_path") or "")) for f in inputs.get("files") or [])


class FileCaseRunner:
    """The agent runner, preparing a case's sample files first the way a test run does (document preparation, OCR, file access)."""

    def __init__(self, inner: Any, tenant_id: str, app_state: Any):
        self.inner, self.tenant_id, self.app_state = inner, tenant_id, app_state

    @property
    def repo(self) -> Any:
        return self.inner.repo

    @repo.setter
    def repo(self, value: Any) -> None:
        self.inner.repo = value

    def __copy__(self) -> "FileCaseRunner":
        return FileCaseRunner(copy.copy(self.inner), self.tenant_id, self.app_state)

    async def run_version(self, version_id: str, inputs: dict[str, Any], **kw: Any) -> dict[str, Any]:
        if not inputs.get("files"):
            return await self.inner.run_version(version_id, inputs, **kw)
        from app.agent_builder.api_common import canon
        from app.agent_builder.definition import definition_from_dict
        from app.agent_builder.docprep.ocr import current_ocr, reader_for_mode
        from app.agent_builder.files import RunFiles, blob_reader_for, current_run_files, prepare_inputs, validate_files
        from app.config import get_settings

        st = get_settings()
        version = await self.inner.repo.get_version(version_id)
        files = validate_files(inputs["files"], allow_local_paths=False, prefix=getattr(st, "azure_blob_container_prefix", "ezts") or "ezts")
        run_files = RunFiles(canon(self.tenant_id), blob_reader_for(self.app_state), int(getattr(st, "agent_builder_max_file_bytes", 100_000_000)))
        await run_files.warm(files)
        ocr_token = current_ocr.set(reader_for_mode(None, st))
        files_token = current_run_files.set(run_files)
        try:
            prepared = await prepare_inputs(definition_from_dict(version["definition"]), {**inputs, "files": files}, run_files)
            return await self.inner.run_version(version_id, prepared, extra_refs={"blob_files": [f["blob_path"] for f in files]}, **kw)
        finally:
            current_run_files.reset(files_token)
            current_ocr.reset(ocr_token)


def case_kind(row: dict[str, Any]) -> str:
    """A case that carries a form is a chat case: it is judged on the fields filled, not on a decision."""
    return "chat" if (row.get("inputs") or {}).get("form") else EVAL_KIND


def can_be_judged(row: dict[str, Any]) -> bool:
    expected = row.get("expected_accepted")
    if case_kind(row) == "chat":
        return isinstance(expected, dict) and isinstance(expected.get("values"), dict) and bool(expected["values"])
    return bool(decision_value(expected))


def prepare_case_inputs(inputs: dict[str, Any]) -> dict[str, Any]:
    return {k: inputs[k] for k in RUN_INPUT_KEYS if k in inputs}


class EvalJobs:
    """The evaluations running in this process."""

    def __init__(self, limit: int = 2):
        self.limit = max(1, limit)
        self.tasks: dict[str, asyncio.Task] = {}
        self._pending: set[asyncio.Task] = set()

    @property
    def in_flight(self) -> int:
        return len(self._pending)

    def full(self) -> bool:
        return self.in_flight >= self.limit

    def spawn(self, coro: Any) -> asyncio.Task:
        task = asyncio.get_running_loop().create_task(coro)
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)
        return task

    def track(self, eval_id: str, task: asyncio.Task) -> None:
        self.tasks[eval_id] = task
        task.add_done_callback(lambda _t, eid=eval_id: self.tasks.pop(eid, None))

    def cancel(self, eval_id: str) -> bool:
        task = self.tasks.get(eval_id)
        if task is None or task.done():
            return False
        task.cancel()
        return True

    async def shutdown(self, timeout_s: float = 5.0) -> None:
        pending = list(self._pending)
        for t in pending:
            t.cancel()
        if pending:
            await asyncio.wait(pending, timeout=timeout_s)


def jobs_for(app_state: Any, limit: int = 2) -> EvalJobs:
    jobs = getattr(app_state, "agent_builder_eval_jobs", None)
    if jobs is None:
        jobs = EvalJobs(limit)
        app_state.agent_builder_eval_jobs = jobs
    return jobs


class _HookedRepo:
    """The repository as the runner sees it: tells us when the ``eval_run`` row exists and adds our own keys to its summary (the runner replaces
    the summary when it finishes, so the extras are written both times)."""

    def __init__(self, repo: Any, extras: dict[str, Any], on_created: Any):
        self._repo = repo
        self._extras = extras
        self._on_created = on_created

    def __getattr__(self, name: str) -> Any:
        return getattr(self._repo, name)

    async def create_eval_run(self, agent_version_id: str, test_set_id: str, *, repeat_n: int = 1, summary: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        rec = await self._repo.create_eval_run(agent_version_id, test_set_id, repeat_n=repeat_n, summary={**(summary or {}), **self._extras})
        self._on_created(rec)
        return rec

    async def finish_eval_run(self, eval_run_id: str, *, status: str = "completed", summary: Optional[dict[str, Any]] = None) -> dict[str, Any]:
        return await self._repo.finish_eval_run(eval_run_id, status=status, summary={**(summary or {}), **self._extras})


class StoredCasesRunner(EvalRunner):
    """An :class:`EvalRunner` that evaluates the agent's stored test cases in place instead of copying them into a set of its own."""

    def __init__(self, *args: Any, first_set: dict[str, Any], **kw: Any):
        super().__init__(*args, **kw)
        self._first_set = first_set

    async def ensure_test_set(self, agent_id: str, cases: list[EvalCase], name: str) -> tuple[dict[str, Any], dict[str, str]]:
        return self._first_set, {c.case_id: c.case_id for c in cases}


async def start_evaluation(*, repo: Any, runner: Any, jobs: EvalJobs, version: dict[str, Any], sets: list[dict[str, Any]], cases: list[EvalCase],
                           repeats: int, max_tokens_total: Optional[int], actor: str, tenant_id: str, slug: str, partial: bool = False,
                           idempotency_key: Optional[str] = None) -> dict[str, Any]:
    """Create the evaluation and start it in the background. Returns the stored ``eval_run`` row. Raises ``RuntimeError("full")`` when this process
    already runs its share of evaluations, ``EvalSetupError`` for settings the runner refuses."""
    if jobs.full():
        raise RuntimeError("full")
    settings = EvalSettings(repeats=repeats, concurrency=DEFAULT_CONCURRENCY, split="dev", run_timeout_s=RUN_TIMEOUT_S, label=f"{slug} evaluation")
    if max_tokens_total:
        settings.max_tokens_total = max_tokens_total
    settings.validate()
    loop = asyncio.get_running_loop()
    created: asyncio.Future = loop.create_future()

    def on_created(rec: dict[str, Any]) -> None:
        if not created.done():
            created.set_result(rec)

    extras = {"set_ids": [str(s["id"]) for s in sets], "started_by": actor, "source": "evaluation_api",
              "case_ids": [c.case_id for c in cases], "total": len(cases) * repeats, "cases": len(cases)}
    if idempotency_key:  # gap G-04: a hash of the caller's Idempotency-Key (eval_api), so a retry answers this evaluation
        extras["idempotency_key"] = idempotency_key
    if partial:  # run on a few named cases: shown like any evaluation, never used for publishing (publish.judge, readiness)
        extras["partial"] = True
    hooked = _HookedRepo(repo, extras, on_created)
    eval_runner = StoredCasesRunner(hooked, runner, first_set=sets[0], prepare=prepare_case_inputs)

    async def job() -> None:
        try:
            await eval_runner.run(str(version["id"]), cases, settings, case_set_name=f"{slug}")
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - reported through the future before the row exists, through the row after
            logger.error("agent_eval_job_failed", extra={"tenant_id": tenant_id, "agent": slug, "error_type": type(exc).__name__})
            if not created.done():
                created.set_exception(exc)
            else:
                rec = created.result()
                try:
                    await repo.finish_eval_run(str(rec["id"]), status="failed", summary={**extras, "error": type(exc).__name__})
                except Exception:  # noqa: BLE001
                    logger.exception("agent_eval_finish_failed")

    task = jobs.spawn(job())
    try:
        rec = await asyncio.wait_for(created, timeout=30)
    except asyncio.TimeoutError:
        task.cancel()
        raise RuntimeError("timeout") from None
    jobs.track(str(rec["id"]), task)
    return rec
