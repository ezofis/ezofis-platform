"""The evaluation runner: run an agent VERSION over a set of cases R times and score every run.

    cases (loaded) --prepare inputs (dev adapter)--> AgentRunner.run_version (R repeats, bounded concurrency)
        --> score_outcome --> eval_result rows (+ the run reference) --> report

Guarantees:

* **failure isolation**: a crashing/failing run, an unreadable input or a store hiccup on one (case, repeat) is recorded
  for that case and never aborts the evaluation;
* **caps**: a per-run token cap (applied to the run as its ``token_budget``; an overrun ends that run as ``review``) and a
  per-evaluation token cap (no new run starts once the total reaches it; the rest is reported as skipped);
* **holdout protection** (design principle "open once"): the sealed holdout is only run with ``allow_holdout=True``, every
  such run is recorded in ``eval_run.summary`` as a *holdout open*, and opening it again for the same case set needs
  ``reopen_holdout=True`` as well;
* **reproducibility**: temperature/seed overrides are applied for the evaluation only (a wrapper around the version
  lookup; the stored version is never touched) and recorded in the run's ``input_refs``;
* **repeat-major order**: all cases run once before any case runs twice, so a cap hit still leaves full coverage of repeat 0.

Mode ``node`` (the agent alone on prepared inputs) is the only one built; ``chain`` (upstream nodes) is Phase 2.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import logging
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Awaitable, Callable, Optional

from app.agent_builder.definition import AgentDefinition, definition_from_dict
from app.agent_builder.evaluation.cases import EvalCase
from app.agent_builder.evaluation.dev_inputs import prepare_inputs, unreadable_summary
from app.agent_builder.evaluation.report import build_report
from app.agent_builder.evaluation.rows import ResultRow, score_outcome
from app.agent_builder.evaluation.scoring import with_routed_decision
from app.agent_builder.runner.prompt import INLINE_DOCUMENT_CHARS, build_system_prompt

logger = logging.getLogger("orchestrator.agent_builder.evaluation")

DEFAULT_TOTAL_TOKEN_CAP = 30_000_000  # design 17.5
CHARS_PER_TOKEN = 4
DEFAULT_INPUT_CHARS = 20_000


class HoldoutProtectionError(RuntimeError):
    """The sealed holdout may only be opened on purpose (and, by default, once per case set)."""


class EvalSetupError(ValueError):
    pass


@dataclass
class EvalSettings:
    repeats: int = 1
    concurrency: int = 2
    max_tokens_total: Optional[int] = DEFAULT_TOTAL_TOKEN_CAP
    max_tokens_per_run: Optional[int] = None
    temperature: Optional[float] = None  # None: keep the definition's value
    seed: Optional[int] = None
    reasoning_effort: Optional[str] = None  # none | low | medium | high for this evaluation; None: the definition's / the preset's value
    vary_seed: bool = False  # seed + repeat index per repeat (otherwise the same seed for all repeats)
    split: Optional[str] = "dev"  # dev | holdout | None (all)
    allow_holdout: bool = False
    reopen_holdout: bool = False
    price_agnostic: bool = False
    require_totals: bool = False
    mode: str = "node"
    run_timeout_s: Optional[float] = 900.0
    label: str = ""

    def validate(self) -> None:
        if self.repeats < 1:
            raise EvalSetupError("repeats must be >= 1")
        if self.concurrency < 1:
            raise EvalSetupError("concurrency must be >= 1")
        if self.mode != "node":
            raise EvalSetupError(f"evaluation mode {self.mode!r} is not built yet; only 'node' (the agent alone on prepared inputs) is")
        if self.reasoning_effort not in (None, "none", "low", "medium", "high"):
            raise EvalSetupError("reasoning_effort must be none, low, medium or high")
        if self.split not in (None, "dev", "holdout"):
            raise EvalSetupError("split must be dev, holdout or None")

    def public(self) -> dict[str, Any]:
        d = asdict(self)
        d["max_tokens_total"] = self.max_tokens_total
        return d


# ------------------------------------------------------------------- estimate
def estimate_eval(definition: AgentDefinition, cases: list[EvalCase], settings: EvalSettings, *, input_chars: Optional[dict[str, int]] = None,
                  tokens_per_run: Optional[int] = None, observed_per_run: Optional[float] = None) -> dict[str, Any]:
    """Dry-run ESTIMATE of an evaluation's token cost (design 17.5), shown before anything is sent to a model.

    Each model call re-sends the whole conversation, so a run with ``n`` calls costs about ``sum(P + i*G for i in range(n)) +
    n*C`` tokens: ``P`` = system prompt + inputs (estimated at 4 characters per token; inputs above the inline limit are
    read through ``read_document``, so their growth is included in ``G``), ``G`` = growth per tool round, ``C`` = output per
    call. low / typical / high use 2 / min(max_tool_rounds, 4)+2 / max_tool_rounds+max_repairs+2 calls. It is a planning
    figure, not a measurement: the rule-book summary is not in the prompt estimate, and ``observed_per_run`` (the mean of an
    earlier evaluation) or ``tokens_per_run`` (a flat figure) replace the model when you have them.
    """
    schema = definition.output.json_schema or {"type": "object"}
    system_tokens = len(build_system_prompt(definition, {}, {}, schema)) // CHARS_PER_TOKEN
    p = definition.model.params
    out_per_call = 450
    # Typical: one tool round and the answer, plus a repair now and then (measured on small agents: 2 calls). High stays the worst case.
    calls = {"low": 2, "typical": min(p.max_tool_rounds, 2) + 1, "high": p.max_tool_rounds + definition.on_failure.max_repairs + 2}

    def growth_for(inline_tokens: int) -> int:
        """Tokens a tool round adds: small for short requests, up to 2500 for long documents read in parts."""
        return min(2500, 400 + inline_tokens // 4)

    def run_tokens(n_calls: int, prompt: int, growth: int) -> int:
        return sum(prompt + i * growth for i in range(n_calls)) + n_calls * out_per_call

    per_case: dict[str, dict[str, int]] = {}
    for c in cases:
        chars = (input_chars or {}).get(c.case_id, DEFAULT_INPUT_CHARS)
        inline = min(chars, INLINE_DOCUMENT_CHARS)
        extra_reads = max(0, chars - INLINE_DOCUMENT_CHARS) // CHARS_PER_TOKEN  # read through read_document over the rounds
        prompt = system_tokens + inline // CHARS_PER_TOKEN + 300
        est = {}
        for k, n in calls.items():
            t = run_tokens(n, prompt, growth_for(inline // CHARS_PER_TOKEN)) + (extra_reads if k != "low" else extra_reads // 2) * max(1, n // 2)
            if p.token_budget:
                t = min(t, p.token_budget + out_per_call)
            est[k] = int(t)
        per_case[c.case_id] = est
    runs = len(cases) * settings.repeats
    basis = "model"
    totals = {k: sum(v[k] for v in per_case.values()) * settings.repeats for k in calls}
    if observed_per_run:
        basis = "observed mean of an earlier evaluation"
        totals = {k: int(observed_per_run * runs) for k in calls}
    if tokens_per_run:
        basis = "flat figure given by the caller"
        totals = {k: tokens_per_run * runs for k in calls}
    cap = settings.max_tokens_total
    return {
        "cases": len(cases), "repeats": settings.repeats, "runs": runs, "basis": basis,
        "calls_per_run": calls, "system_prompt_tokens": system_tokens,
        "tokens_total": totals, "tokens_per_run": {k: totals[k] // runs if runs else 0 for k in totals},
        "cap_total": cap, "per_run_cap": settings.max_tokens_per_run,
        "within_cap": {k: (cap is None or totals[k] <= cap) for k in totals},
        "reference": "design 17.5: a recorded qualifier run is about 8k-32k tokens, a quote run about 70k, a whole ticket 90k-100k",
        "warnings": ([f"high estimate {totals['high']:,} exceeds the evaluation cap {cap:,}: the run would stop early"] if cap is not None and totals["high"] > cap else []),
    }


def render_estimate(est: dict[str, Any]) -> str:
    t, per = est["tokens_total"], est["tokens_per_run"]
    lines = [f"Estimate ({est['basis']}): {est['cases']} cases x {est['repeats']} repeats = {est['runs']} runs",
             f"  per run   low {per['low']:>12,}   typical {per['typical']:>12,}   high {per['high']:>12,} tokens",
             f"  total     low {t['low']:>12,}   typical {t['typical']:>12,}   high {t['high']:>12,} tokens",
             f"  caps      evaluation {est['cap_total']:,}" if est["cap_total"] else "  caps      evaluation: none",
             f"            per run {est['per_run_cap']:,}" if est["per_run_cap"] else "            per run: the definition's token_budget (if any)",
             f"  {est['reference']}"]
    lines += [f"  WARNING: {w}" for w in est["warnings"]]
    return "\n".join(lines)


# ---------------------------------------------------------------- plumbing
class _ParamOverrideRepo:
    """Repository proxy that applies model-parameter overrides to the version the runner loads (the stored version is untouched)."""

    def __init__(self, repo: Any, overrides: dict[str, Any]):
        self._repo = repo
        self._overrides = overrides

    def __getattr__(self, name: str) -> Any:
        return getattr(self._repo, name)

    async def get_version(self, version_id: str) -> dict[str, Any]:
        v = await self._repo.get_version(version_id)
        if not self._overrides:
            return v
        doc = copy.deepcopy(v["definition"])
        params = doc.setdefault("model", {}).setdefault("params", {})
        for k, val in self._overrides.items():
            if k == "token_budget" and params.get("token_budget"):
                params[k] = min(int(params[k]), int(val))
            else:
                params[k] = val
        return {**v, "definition": doc}


@dataclass
class EvalOutcome:
    eval_run_id: Optional[str]
    status: str
    rows: list[ResultRow]
    report: dict[str, Any]
    skipped: list[dict[str, Any]] = field(default_factory=list)
    cap_reached: bool = False
    tokens_used: int = 0


def _hash_cases(cases: list[EvalCase]) -> str:
    blob = json.dumps([[c.case_id, c.kind, c.split, sorted(c.tags), c.content_hash()] for c in sorted(cases, key=lambda c: c.case_id)])
    return hashlib.sha256(blob.encode()).hexdigest()[:10]


ProgressFn = Callable[[int, int, ResultRow], None]


class EvalRunner:
    def __init__(self, repo: Any, runner: Any, *, prepare: Callable[[dict[str, Any]], dict[str, Any]] = prepare_inputs,
                 progress: Optional[ProgressFn] = None, now: Callable[[], str] = lambda: time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())):
        self.repo = repo
        self.runner = runner
        self._prepare = prepare
        self._progress = progress
        self._now = now

    # ------------------------------------------------------------ test sets
    async def ensure_test_set(self, agent_id: str, cases: list[EvalCase], name: str) -> tuple[dict[str, Any], dict[str, str]]:
        """The stored copy of the cases (``test_set`` / ``test_case``), reused when the same content was stored before.
        Returns the test set row and ``{case_id: test_case uuid}``."""
        ts = await self.repo.find_test_set(agent_id, name)
        if ts is None:
            ts = await self.repo.create_test_set(agent_id, name=name, description="created by the evaluation runner")
        existing = {tc["name"]: tc["id"] for tc in await self.repo.list_test_cases(ts["id"])}
        for c in cases:
            if c.case_id not in existing:
                tc = await self.repo.add_test_case(ts["id"], name=c.case_id, inputs=c.inputs, expected_accepted=c.expected_accepted,
                                                   expected_raw=c.expected_raw, tags=c.tags, split=c.split,
                                                   source=(c.provenance or {}).get("accepted_source"), notes=f"kind={c.kind}")
                existing[c.case_id] = tc["id"]
        return ts, existing

    async def _check_holdout(self, test_set: dict[str, Any], cases: list[EvalCase], settings: EvalSettings) -> int:
        opens_holdout = any(c.split == "holdout" for c in cases)
        if not opens_holdout:
            return 0
        if not settings.allow_holdout:
            raise HoldoutProtectionError("this evaluation includes sealed-holdout cases; pass allow_holdout (--allow-holdout) to open it on purpose")
        previous = [r for r in await self.repo.list_eval_runs(test_set["id"]) if (r.get("summary") or {}).get("holdout_open")]
        if previous and not settings.reopen_holdout:
            raise HoldoutProtectionError(f"the holdout of this case set was already opened {len(previous)} time(s); the holdout is opened once. "
                                         "Pass reopen_holdout (--reopen-holdout) if that is intended; the reopen is recorded")
        return len(previous) + 1

    # ----------------------------------------------------------------- run
    async def run(self, version_id: str, cases: list[EvalCase], settings: EvalSettings, *, case_set_name: str = "") -> EvalOutcome:
        settings.validate()
        if settings.split:
            cases = [c for c in cases if c.split == settings.split]
        if not cases:
            raise EvalSetupError("no cases to run (check --cases, --split, --kind, --tag)")
        version = await self.repo.get_version(version_id)
        agent = await self.repo.get_agent(version["agent_id"])
        set_label = case_set_name or (cases[0].set_name or "cases")
        ts, case_uuid = await self.ensure_test_set(version["agent_id"], cases, f"{set_label}@{_hash_cases(cases)}")
        open_no = await self._check_holdout(ts, cases, settings)

        resources_at_start = await self._resource_revisions(version)
        eval_run = await self.repo.create_eval_run(version_id, ts["id"], repeat_n=settings.repeats, summary={
            "settings": settings.public(), "holdout_open": bool(open_no), "holdout_open_number": open_no or None, "cases": len(cases),
            "case_ids": [c.case_id for c in cases], "started_at": self._now(),
            "version_content_hash": version.get("content_hash"),
            "resource_revisions": resources_at_start})
        eid = eval_run["id"]

        overrides: dict[str, Any] = {}
        if settings.temperature is not None:
            overrides["temperature"] = settings.temperature
        if settings.reasoning_effort:
            overrides["reasoning_effort"] = settings.reasoning_effort
        if settings.max_tokens_per_run:
            overrides["token_budget"] = settings.max_tokens_per_run

        sem = asyncio.Semaphore(settings.concurrency)
        prepared: dict[str, dict[str, Any]] = {}
        prep_locks: dict[str, asyncio.Lock] = {c.case_id: asyncio.Lock() for c in cases}
        state = {"used": 0, "done": 0, "cap_reached": False, "store_errors": 0}
        rows: list[ResultRow] = []
        skipped: list[dict[str, Any]] = []
        total = len(cases) * settings.repeats

        async def inputs_for(case: EvalCase) -> dict[str, Any]:
            async with prep_locks[case.case_id]:
                if case.case_id not in prepared:
                    prepared[case.case_id] = await asyncio.to_thread(self._prepare, case.inputs)
                return prepared[case.case_id]

        async def job(case: EvalCase, repeat: int) -> None:
            async with sem:
                if settings.max_tokens_total and state["used"] >= settings.max_tokens_total:
                    state["cap_reached"] = True
                    skipped.append({"case_id": case.case_id, "repeat": repeat, "reason": "evaluation token cap reached"})
                    return
                run_overrides = dict(overrides)
                seed = None if settings.seed is None else settings.seed + (repeat if settings.vary_seed else 0)
                if seed is not None:
                    run_overrides["seed"] = seed
                row: ResultRow
                try:
                    inputs = await inputs_for(case)
                    runner = copy.copy(self.runner)
                    runner.repo = _ParamOverrideRepo(self.repo, run_overrides) if run_overrides else self.repo
                    coro: Awaitable[dict[str, Any]] = runner.run_version(version_id, inputs, correlation_id=f"eval-{eid}",
                                                                          idempotency_key=f"eval:{eid}:{case.case_id}:{repeat}")
                    env = await (asyncio.wait_for(coro, settings.run_timeout_s) if settings.run_timeout_s else coro)
                    row = score_outcome(case, status=env["status"], outcome=env.get("outcome"), output=with_routed_decision(env.get("output"), version.get("definition")),
                                        price_agnostic=settings.price_agnostic, require_totals=settings.require_totals)
                    u = env.get("usage") or {}
                    row.run_id, row.tokens_in, row.tokens_out = env.get("run_id"), u.get("tokens_in"), u.get("tokens_out")
                    row.latency_ms, row.tool_calls = u.get("latency_ms"), u.get("tool_calls")
                    if env["status"] == "failed":
                        row.error = str(env.get("error") or "")[:500]
                    row.unreadable_inputs = unreadable_summary(inputs)
                except asyncio.CancelledError:
                    raise
                except Exception as exc:  # noqa: BLE001 - one case must never abort the evaluation
                    logger.warning("eval_run_failed", extra={"case": case.case_id, "repeat": repeat, "error": type(exc).__name__})
                    row = score_outcome(case, status="failed", output=None, price_agnostic=settings.price_agnostic, require_totals=settings.require_totals)
                    row.error = f"{type(exc).__name__}: {exc}"[:500]
                row.repeat = repeat
                state["used"] += row.tokens or 0
                try:
                    rec = await self.repo.add_eval_result(eid, case_id=case_uuid[case.case_id], run_id=row.run_id, repeat_index=repeat,
                                                          scores=row.to_scores(), passed=row.critical, diff=row.details or None)
                    row.eval_result_id = str(rec["id"])
                except Exception as exc:  # noqa: BLE001
                    state["store_errors"] += 1
                    logger.error("eval_result_store_failed", extra={"case": case.case_id, "error": type(exc).__name__})
                rows.append(row)
                state["done"] += 1
                if self._progress:
                    self._progress(state["done"], total, row)

        status = "completed"
        try:
            await asyncio.gather(*(job(c, r) for r in range(settings.repeats) for c in cases))
        except asyncio.CancelledError:
            status = "cancelled"
            await self._finish(eid, status, {"settings": settings.public(), "holdout_open": bool(open_no), "version_content_hash": version.get("content_hash"),
                                           "resource_revisions": resources_at_start, "resource_revisions_end": await self._resource_revisions(version)})
            raise
        except Exception:  # noqa: BLE001
            status = "failed"
            logger.exception("eval_run_crashed")
        rows.sort(key=lambda r: (r.kind, r.case_id, r.repeat))
        meta = {"mode": "candidate", "title": f"{agent['slug']} v{version['number']}", "agent": agent["slug"], "version": version["number"],
                "case_set": set_label, "split": settings.split or "all", "repeats": settings.repeats, "eval_run_id": eid,
                "settings": {k: v for k, v in settings.public().items() if v not in (None, False, "") and k not in ("split", "repeats", "label")},
                "notes": [n for n in (
                    "evaluation token cap reached: the remaining runs were skipped" if state["cap_reached"] else "",
                    f"{len(skipped)} run(s) skipped" if skipped else "",
                    f"{state['store_errors']} result(s) could not be stored" if state["store_errors"] else "",
                    "inputs prepared by the DEV-ONLY adapter (text layers only, no OCR)") if n]}
        report = build_report(rows, meta=meta, generated_at=self._now())
        report["skipped"] = skipped
        await self._finish(eid, status, {"settings": settings.public(), "holdout_open": bool(open_no), "holdout_open_number": open_no or None,
                                         "version_content_hash": version.get("content_hash"), "resource_revisions": resources_at_start,
                                         "resource_revisions_end": await self._resource_revisions(version), "cap_reached": state["cap_reached"], "tokens_used": state["used"], "store_errors": state["store_errors"],
                                         "summary": report["summary"], "cost": report["cost"], "failure_classes": report["failure_classes"],
                                         "stability": report["stability"], "skipped": len(skipped)})
        return EvalOutcome(eval_run_id=eid, status=status, rows=rows, report=report, skipped=skipped, cap_reached=state["cap_reached"], tokens_used=state["used"])

    async def _resource_revisions(self, version: dict[str, Any]) -> Optional[dict[str, Any]]:
        """Revisions the version resolves to now (None when they cannot be determined: the publish gate then refuses)."""
        try:
            from app.agent_builder.revisions import resolve_resource_revisions

            return await resolve_resource_revisions(self.repo, version)
        except Exception:  # noqa: BLE001
            logger.warning("eval_resource_revisions_unavailable")
            return None

    async def _finish(self, eid: str, status: str, summary: dict[str, Any]) -> None:
        try:
            await self.repo.finish_eval_run(eid, status=status, summary=summary)
        except Exception:  # noqa: BLE001
            logger.exception("eval_run_finish_failed")


# ----------------------------------------------------------- rebuild a report
async def report_from_store(repo: Any, eval_run_id: str, *, cases: Optional[list[EvalCase]] = None, generated_at: str = "") -> dict[str, Any]:
    """Rebuild the report of a stored evaluation from its ``eval_result`` rows (tags come from the stored test cases)."""
    er = await repo.get_eval_run(eval_run_id)
    version = await repo.get_version(er["agent_version_id"])
    agent = await repo.get_agent(version["agent_id"])
    tcs = {tc["id"]: tc for tc in await repo.list_test_cases(er["test_set_id"])}
    by_name = {c.case_id: c for c in (cases or [])}
    rows = []
    for rec in await repo.list_eval_results(eval_run_id):
        tc = tcs.get(str(rec["case_id"]))
        name = tc["name"] if tc else str(rec["case_id"])
        row = ResultRow.from_result(rec, by_name.get(name), name)
        if not row.tags and tc:
            row.tags = list(tc.get("tags") or [])
        rows.append(row)
    rows.sort(key=lambda r: (r.kind, r.case_id, r.repeat))
    s = er.get("summary") or {}
    meta = {"mode": "candidate", "title": f"{agent['slug']} v{version['number']}", "agent": agent["slug"], "version": version["number"],
            "case_set": "stored test set", "split": (s.get("settings") or {}).get("split") or "-", "repeats": er["repeat_n"], "eval_run_id": eval_run_id,
            "settings": {k: v for k, v in (s.get("settings") or {}).items() if v not in (None, False, "") and k not in ("split", "repeats", "label")}}
    return build_report(rows, meta=meta, generated_at=generated_at)
