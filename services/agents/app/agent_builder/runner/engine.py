"""The generic agent runner (design section 5).

One ``AgentRunner.run_version`` call = one run:

  resolve model -> create run (idempotent) -> preflight (tools, schema, validators,
  rule books, tables) -> prompt -> bounded tool loop -> submit_output
  (schema + validators, repair rounds) -> finish -> result envelope.

Guarantees:
* the run row and every step are tenant-scoped through the repository;
* a model/infrastructure failure ends in ``failed`` and a validator failure that
  survives the allowed repairs ends in ``review``; neither ever carries an
  invented output;
* the envelope is always rebuilt from the stored run, so a repeated call with the
  same idempotency key returns exactly what the first call returned.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import time
import uuid
from typing import Any, Awaitable, Callable, Optional

from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError

from app.agent_builder import observability
from app.agent_builder.contracts import NullValidator, Validator, ValidatorFactory, rule_is_active
from app.agent_builder import chat
from app.agent_builder.definition import AgentDefinition, definition_from_dict
from app.agent_builder.display import INSIGHT_MAX, resolve_display
from app.agent_builder.connected import resolve_connector_tools
from app.agent_builder.same_values import JUDGE_PROMPT, parse_answers
from app.agent_builder.overrides import apply_overrides, may_add_records, resolve_optional_records, resolve_sandbox_records, resolve_text_search
from app.agent_builder.runner.model import (
    ModelClient,
    ModelError,
    ModelRequest,
    ModelResolver,
    ModelResponse,
    ResolvedModel,
    ToolChoice,
    redact,
    request_stats,
)
from app.agent_builder.runner.openai_client import client_for
from app.agent_builder.runner.prompt import build_system_prompt, build_user_message, compact_json
from app.agent_builder.tools import IMPLEMENTED, ToolContext, ToolError, ToolRegistry, ToolResult, registry_for
from app.agent_builder.tools.base import record_tool_result
from app.agent_builder.tools.data_tables import proposed_changes
from app.agent_builder.tools.services import Lineage, ToolServices

logger = logging.getLogger("orchestrator.agent_builder")

DEFAULT_TOOL_TIMEOUT_S = 30.0
NUDGE = "You have not finished. Use your tools if you need more information, otherwise call submit_output now with the complete output."
LIMIT_NOTE = ("The token limit of this run is almost reached, so you cannot search any more. Call submit_output now with what you have found. "
              "Do not guess: mark anything you could not confirm as open or missing, the way your instructions say. "
              "If submit_output is refused because a required tool was not used, call that tool first.")
LAST_ROUND_NOTE = ("All tool rounds of this run are used, so you cannot search any more. {step} Do not guess: mark anything you could not confirm "
                   "as open or missing, the way your instructions say.")
LAST_ROUND_REMINDER = "You did not call a tool, and only a tool call counts now. {step}"
REPEAT_NOTE = ("You already made this exact call in this run and this is the same answer. Do not make it again: use what you have, "
               "look for something else, or call submit_output.")
REPEAT_STOP_NOTE = ("Your last tool calls only repeated earlier ones, so searching is over for now. {step} Do not guess: mark anything you could not "
                    "confirm as open or missing, the way your instructions say.")
# Tool rounds in a row that only repeat earlier calls before the agent has to submit.
MAX_REPEAT_ROUNDS = 3
# Share of a token limit that may be kept free for one correction after the final answer (see _near_token_limit).
CORRECTION_SHARE = 0.2


class RunFailure(Exception):
    """The run cannot (continue to) produce an output: bad definition wiring, missing resource, exhausted
    budget... Ends ``failed``; nothing is invented."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


class _Done(Exception):
    def __init__(self, status: str, *, outcome: Optional[str] = None, output: Optional[dict] = None, error: Optional[str] = None):
        self.status, self.outcome, self.output, self.error = status, outcome, output, error


def _with_budget_cap(definition: AgentDefinition, cap: dict[str, int]) -> AgentDefinition:
    """The definition with the token budget (and raw ceiling) lowered to ``cap`` where the agent's own is higher or missing. In memory only."""
    p = definition.model.params
    upd: dict[str, Any] = {}
    if cap.get("token_budget"):
        upd["token_budget"] = min(p.token_budget, cap["token_budget"]) if p.token_budget else cap["token_budget"]
    if cap.get("token_ceiling"):
        own = p.token_ceiling or ((p.token_budget or 0) * 2 or None)
        upd["token_ceiling"] = min(own, cap["token_ceiling"]) if own else cap["token_ceiling"]
    if not upd:
        return definition
    return definition.model_copy(update={"model": definition.model.model_copy(update={"params": p.model_copy(update=upd)})})


def _default_transport() -> Any:
    from app.agent_builder.tools.http import HttpxTransport

    return HttpxTransport()


def _secret_store_for(repo: Any) -> Any:
    """The tenant's connector secrets through the run's own tenant-bound pool; None when the repository has no database (unit tests)."""
    pool = getattr(repo, "_pool", None)
    if pool is None:
        return None
    from app.agent_builder.tools.services import ConnectorSecretStore, parse_keys
    from app.config import get_settings

    st = get_settings()
    keys = [*parse_keys(getattr(st, "connector_secrets_key", None)), *parse_keys(getattr(st, "connector_secrets_previous_keys", None))]
    return ConnectorSecretStore(pool, keys)


async def _load_policy(repo: Any) -> Any:
    """The tenant's switches for web-service tools (settings ``http_allow_insecure``, ``http_live_test``) plus the operator's extra deny-list."""
    from app.agent_builder.tools.services import HttpPolicy
    from app.config import get_settings

    deny = getattr(get_settings(), "agent_builder_http_deny", None)
    if getattr(repo, "_pool", None) is None:
        return HttpPolicy(deny_extra=deny)
    from app.agent_builder.store.draft_repo import DraftRepository

    d = DraftRepository(repo)
    return HttpPolicy(allow_insecure_http=bool(await d.get_setting("http_allow_insecure")), live_test_enabled=bool(await d.get_setting("http_live_test")), deny_extra=deny)


def _cache_key(tenant_id: Any, agent_slug: str, version_number: Any) -> str:
    """Stable per tenant + agent + version, content-free: the provider's prompt-cache routing hint (a short hash, no names)."""
    return "ab-" + hashlib.sha256(f"{tenant_id}|{agent_slug}|{version_number}".encode()).hexdigest()[:24]


def _j(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


class AgentRunner:
    def __init__(
        self,
        repo: Any,
        resolver: ModelResolver,
        *,
        client_factory: Callable[[ResolvedModel], ModelClient] = client_for,
        validator_factory: Optional[ValidatorFactory] = None,
        tool_timeout_s: float = DEFAULT_TOOL_TIMEOUT_S,
        transport: Any = None,
        dns_resolver: Any = None,
        secret_store: Any = None,
        policy_loader: Optional[Callable[[], Any]] = None,
        credit_charger: Optional[Callable[..., Any]] = None,
        environment_lookup: Optional[Callable[[str], Awaitable[Optional[str]]]] = None,
        connector_records: Optional[Callable[..., Awaitable[dict[str, Any]]]] = None,
    ):
        # connector_records (app/agent_builder/connected.py): how find_record reads a master from a connected system (QuickBooks, ...).
        # None = such masters cannot be read in this process (find_record says so); api.build_runner passes one over the API client.
        self._connector_records = connector_records
        # environment_lookup: tenant id -> "sandbox" or "live" (the catalog). None or unknown = not a sandbox.
        self._environment_lookup = environment_lookup
        # credit_charger (app/agent_builder/credits.py): None = no credits (the default; api.build_runner passes one when
        # agent_builder_charge_credits is on).
        self._credit_charger = credit_charger
        # transport / dns_resolver / secret_store / policy_loader: the pieces web-service tools need (tools/services.py). None = the real ones,
        # built on first use; tests inject fakes, so no test ever reaches the network.
        self._transport, self._dns, self._secret_store, self._policy_loader = transport, dns_resolver, secret_store, policy_loader
        self.repo = repo
        self._resolver = resolver
        self._client_factory = client_factory
        self._validator_factory = validator_factory
        self._tool_timeout = tool_timeout_s

    async def _is_sandbox(self) -> bool:
        if self._environment_lookup is None:
            return False
        try:
            return await self._environment_lookup(str(self.repo.tenant_id)) == "sandbox"
        except Exception as exc:  # noqa: BLE001 - unknown means "not a sandbox": the run goes on without add_record
            logger.warning("agent_builder_environment_unknown", extra={"error_type": type(exc).__name__})
            return False

    # ------------------------------------------------------------ entry points
    async def run_agent(self, slug: str, inputs: dict[str, Any], **kw: Any) -> dict[str, Any]:
        """Run the agent's currently PUBLISHED version."""
        agent = await self.repo.find_agent_by_slug(slug)
        if agent is None or not agent.get("current_version_id"):
            raise LookupError(f"agent {slug!r} has no published version")
        return await self.run_version(agent["current_version_id"], inputs, **kw)

    async def run_version(
        self,
        version_id: str,
        inputs: dict[str, Any],
        *,
        workflow_id: Optional[str] = None,
        instance_id: Optional[str] = None,
        activity_id: Optional[str] = None,
        attempt: int = 1,
        correlation_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        on_run_created: Optional[Callable[[dict[str, Any], bool], None]] = None,
        overrides: Optional[dict[str, Any]] = None,
        extra_refs: Optional[dict[str, Any]] = None,
        lineage: Optional[Lineage] = None,
        budget_cap: Optional[dict[str, int]] = None,
    ) -> dict[str, Any]:
        """``on_run_created(run, created)`` is called as soon as the run row exists (or, for an idempotent repeat, was found),
        before any model call: the async API uses it to answer with the run id while the run continues."""
        version = await self.repo.get_version(version_id)
        agent = await self.repo.get_agent(version["agent_id"])
        definition = definition_from_dict(version["definition"])
        if overrides:  # per-node note / validator severity (already validated by the caller): an in-memory copy, the version is untouched
            definition = apply_overrides(definition, overrides)
        definition = resolve_connector_tools(definition)  # a master the agent reads live from QuickBooks, ... (wins over the step's choice)
        definition = resolve_optional_records(definition)  # an optional master the workflow did not choose is not offered
        definition = resolve_text_search(definition)  # nor the word search of a master that is not in a table
        definition = resolve_sandbox_records(definition, may_add_records(definition) and await self._is_sandbox())
        names, model_inputs = None, inputs
        if definition.kind == chat.KIND:  # the form decides the output; checks inform and never retry
            names = chat.model_names(chat.parse_form(inputs.get("form")))
            model_inputs = names.inputs(inputs)  # the model works with readable field names, never the ids
            definition = chat.for_run(definition, model_inputs)
        if budget_cap:  # a run asked by another agent starts with at most what is left of the asker's budget (tools/agent.py)
            definition = _with_budget_cap(definition, budget_cap)
        correlation_id = correlation_id or uuid.uuid4().hex
        if idempotency_key is None and instance_id and activity_id:
            idempotency_key = f"{instance_id}:{activity_id}:{attempt}"

        resolved: Optional[ResolvedModel] = None
        resolution_error: Optional[str] = None
        try:
            resolved = await self._resolver.resolve(self.repo.tenant_id, definition.agent, definition.model.source)
        except ModelError as exc:
            resolution_error = f"{exc.kind}: {exc}"[:500]

        params = definition.model.params
        run, created = await self.repo.create_run(
            version_id, workflow_id=workflow_id, instance_id=instance_id, activity_id=activity_id, attempt=attempt,
            correlation_id=correlation_id, idempotency_key=idempotency_key, model_ref=resolved.label if resolved else None,
            input_refs={
                "input_sha256": hashlib.sha256(_j(inputs).encode()).hexdigest(), "input_keys": sorted(inputs),
                "documents": sorted((inputs.get("documents") or {}).keys()),
                "model_params": {"temperature": params.temperature, "seed": params.seed, "max_tokens": params.max_tokens,
                                 "max_tool_rounds": params.max_tool_rounds, "timeout_s": params.timeout_s, "token_budget": params.token_budget,
                                 "cached_token_weight": params.cached_token_weight, "token_ceiling": params.token_ceiling,
                                 "reasoning_effort": params.reasoning_effort},
                **(extra_refs or {}),
                **({"effective_config": {"agent_version": version["number"], **overrides}} if overrides else {}),
            },
        )
        fields = observability.run_fields(run_id=run["id"], tenant_id=self.repo.tenant_id, agent=agent["slug"], version=version["number"],
                                          correlation_id=run.get("correlation_id") or correlation_id)
        observability.log_run_started(fields, model_ref=run.get("model_ref"), created=created)
        if on_run_created is not None:
            try:
                on_run_created(run, created)
            except Exception:  # noqa: BLE001 - a callback must not break the run
                logger.warning("agent_run_callback_failed", extra=fields)
        if not created:  # idempotent repeat: return what is stored, do no work
            return await self._envelope(run["id"], version["number"], agent["slug"])

        t0 = time.monotonic()
        usage = {"in": 0, "out": 0, "cached": 0}
        revisions: dict[str, Any] = {}
        stats = {"model_calls": 0, "tool_calls": 0, "repairs": 0, "validator_errors": 0, "validator_warnings": 0}
        try:
            if resolution_error or resolved is None:
                raise RunFailure("model_resolution", resolution_error or "no model resolved")
            await self._execute(run["id"], version["agent_id"], definition, resolved, model_inputs, usage, revisions, stats,
                                cache_key=_cache_key(self.repo.tenant_id, agent["slug"], version["number"]), lineage=lineage,
                                correlation_id=run.get("correlation_id") or correlation_id,
                                ticket=(run.get("workflow_id") or workflow_id, run.get("instance_id") or instance_id))
            raise AssertionError("unreachable")  # pragma: no cover
        except _Done as d:
            status, outcome, output, error = d.status, d.outcome, d.output, d.error
        except RunFailure as exc:
            status, outcome, output, error = "failed", None, None, f"{exc.kind}: {exc}"
        except ModelError as exc:
            status, outcome, output, error = "failed", None, None, f"{exc.kind}: {exc}"
        except Exception as exc:  # noqa: BLE001 - never leave a run 'running'
            logger.exception("agent_builder_run_crashed", extra={"run_id": run["id"]})
            status, outcome, output, error = "failed", None, None, f"internal_error: {type(exc).__name__}"
        latency_ms = int((time.monotonic() - t0) * 1000)
        if names is not None:
            output = names.answer(output, back=True)
        await self.repo.finish_run(
            run["id"], status=status, outcome=outcome, output=output, error=error, tokens_in=usage["in"], tokens_out=usage["out"],
            latency_ms=latency_ms, resource_revisions=revisions, credits=self._credits_for(run, status, usage, lineage),
        )
        observability.record_run(fields, status=status, outcome=outcome, error=error, tokens_in=usage["in"], tokens_out=usage["out"],
                                 latency_ms=latency_ms, model_ref=run.get("model_ref"), stats=stats, cached_tokens_in=usage.get("cached", 0))
        await self._charge_credit({**run, "instance_id": run.get("instance_id") or instance_id}, agent["slug"], status, usage, lineage, fields)
        return await self._envelope(run["id"], version["number"], agent["slug"])

    def _credits_for(self, run: dict[str, Any], status: str, usage: dict[str, int], lineage: Optional[Lineage]) -> Optional[int]:
        """The credits ``_charge_credit`` charges for this run (0 when it charges nothing), for Audit & Logs and Live Monitoring.
        None when credits are off here, so the log does not claim a run was free."""
        if self._credit_charger is None:
            return None
        if status not in ("succeeded", "review") or (lineage is not None and lineage.depth > 0):
            return 0
        from app.agent_builder.credits import run_credits

        return run_credits(usage.get("in", 0), usage.get("out", 0), run.get("model_ref"))

    async def _charge_credit(self, run: dict[str, Any], agent: str, status: str, usage: dict[str, int], lineage: Optional[Lineage],
                             fields: dict[str, Any]) -> None:
        """Credits for a finished run (credits.py: 1 per 2,000 tokens, 1 per run on the tenant's own model). Charged: succeeded and review (the agent answered or handed the case to a person).
        Not charged: failed runs, and runs asked by another agent (depth > 0: part of the asking run, which is charged once). An
        idempotent repeat returns before this point, so a run is never charged twice. A charging problem never fails the run."""
        if self._credit_charger is None or status not in ("succeeded", "review"):
            return
        if lineage is not None and lineage.depth > 0:
            return
        try:
            await self._credit_charger(tenant_id=self.repo.tenant_id, agent=agent, run_id=str(run["id"]), status=status,
                                       instance_id=run.get("instance_id"), tokens_in=usage.get("in", 0), tokens_out=usage.get("out", 0),
                                       model_ref=run.get("model_ref"))
        except Exception:  # noqa: BLE001 - billing must not break a finished run
            logger.warning("agent_run_credit_failed", extra=fields)

    # ------------------------------------------------------------- tool services
    def _services(self, run_id: str, definition: AgentDefinition, usage: dict[str, int], lineage: Optional[Lineage], correlation_id: Optional[str]) -> ToolServices:
        """What web-service and agent tools use in THIS run (tools/services.py). The usage dict is the run's own counters: a child run's tokens are
        added to it, so the token budget below covers the whole tree."""
        p = definition.model.params

        def child_budget() -> dict[str, int]:
            if not p.token_budget:
                return {}
            over = _budget_exceeded(p, usage)
            if over:
                raise ToolError("the token budget of this run is used up, so no other agent can be asked: " + over)
            raw_left = (p.token_ceiling or p.token_budget * 2) - (usage["in"] + usage["out"])
            weighted_left = p.token_budget - weighted_tokens(usage["in"], usage["out"], usage.get("cached", 0), p.cached_token_weight)
            return {"token_budget": max(1, weighted_left), "token_ceiling": max(1, raw_left)}

        root = lineage or Lineage(depth=0, chain=(definition.agent,))
        if not root.chain:
            root = Lineage(root.depth, (definition.agent,), root.cap, root.parent_run_id)
        return ToolServices(
            transport=self._transport or _default_transport(), resolver=self._dns, secrets=self._secret_store or _secret_store_for(self.repo),
            policy_loader=self._policy_loader or (lambda: _load_policy(self.repo)), runner=self, run_id=run_id, correlation_id=correlation_id,
            tenant_id=self.repo.tenant_id, usage=usage, budget_for_child=child_budget, lineage=root,
            connector_records=self._connector_records)

    # -------------------------------------------------------------- preflight
    async def _preflight(self, aid: str, definition: AgentDefinition, inputs: dict[str, Any], revisions: dict[str, Any]) -> tuple[ToolContext, ToolRegistry, dict[str, list]]:
        bad = [t for t in definition.tools if t not in IMPLEMENTED]
        if bad:
            raise RunFailure("unsupported_tool", f"tool(s) {bad} are not implemented by this runner yet")
        schema = definition.output.json_schema
        if schema is None:
            if definition.output.schema_ref:
                raise RunFailure("output_schema", f"output.schema_ref {definition.output.schema_ref!r} cannot be resolved yet; use an inline json_schema")
            schema = {"type": "object"}
        try:
            Draft202012Validator.check_schema(schema)
        except SchemaError as exc:
            raise RunFailure("output_schema", f"output schema is not a valid JSON Schema: {exc.message[:200]}") from None

        validator: Validator
        if definition.validators:
            if self._validator_factory is None:
                raise RunFailure("validators_unavailable", "the definition has validators but no validator engine is configured; refusing to run unchecked")
            try:
                validator = self._validator_factory(definition)
            except Exception as exc:  # noqa: BLE001
                raise RunFailure("validators_unavailable", f"validator engine failed to load: {type(exc).__name__}: {str(exc)[:200]}") from None
        else:
            validator = NullValidator()

        rulebooks: dict[str, dict] = {}
        tables: dict[str, Optional[int]] = {}
        rows: dict[str, list] = {}
        rb_refs = [(r.name, r.revision) for r in definition.rulebooks] + [(r.name, r.revision) for r in definition.resources if r.kind == "rulebook"]
        for name, rev in rb_refs:
            rb = await self.repo.get_active_rulebook(aid, name) if rev == "latest-active" else await self.repo.get_rulebook_revision(aid, name, rev)
            if rb is None:
                raise RunFailure("resource_missing", f"rule book {name!r} (revision {rev}) does not exist")
            rulebooks[name] = rb
            rows[name] = await self.repo.list_rulebook_rows(rb["id"])
        revisions["rulebooks"] = {n: rb["revision"] for n, rb in rulebooks.items()}
        res_revs: dict[str, Any] = {}
        for r in definition.resources:
            if r.kind == "rulebook":
                continue
            pin = None if r.revision == "latest-active" else r.revision
            if r.kind in ("table", "catalog"):
                info = await self.repo.get_lookup_table(aid, r.name, pin)
                if info is not None:
                    tables[r.name] = pin
                    res_revs[r.name] = info["revision"]
                    continue
            res = None
            if pin is None:
                res = await self.repo.get_active_resource(aid, r.name)
            else:
                res = next((x for x in await self.repo.list_resources(aid, include_superseded=True) if x["name"] == r.name and x["revision"] == pin), None)
            if res is None:
                raise RunFailure("resource_missing", f"resource {r.name!r} (revision {r.revision}) does not exist")
            res_revs[r.name] = res["revision"]
        revisions["resources"] = res_revs

        docs = inputs.get("documents") or {}
        if not isinstance(docs, dict):
            raise RunFailure("bad_input", "inputs.documents must be a mapping of document id to prepared document")
        ctx = ToolContext(repo=self.repo, agent_id=aid, definition=definition, inputs=inputs, documents=docs, rulebooks=rulebooks,
                          tables=tables, output_schema=schema, validator=validator,
                          rule_ids=frozenset(r["rule_key"] for rs in rows.values() for r in rs if rule_is_active(r)))
        return ctx, registry_for(definition.tools, definition.custom_tools, definition.http_tools, definition.agent_tools), rows

    # ------------------------------------------------------------------- loop
    async def _execute(self, run_id: str, agent_id: str, definition: AgentDefinition, resolved: ResolvedModel, inputs: dict[str, Any],
                       usage: dict[str, int], revisions: dict[str, Any], stats: dict[str, int], cache_key: Optional[str] = None,
                       lineage: Optional[Lineage] = None, correlation_id: Optional[str] = None,
                       ticket: tuple[Optional[str], Optional[str]] = (None, None)) -> None:
        ctx, registry, rb_rows = await self._preflight(agent_id, definition, inputs, revisions)
        ctx.workflow_id, ctx.instance_id = (str(v) if v else None for v in ticket)
        p = definition.model.params
        if definition.http_tools or definition.agent_tools or any(r.connector_id for r in definition.records or []):
            ctx.services = self._services(run_id, definition, usage, lineage, correlation_id)
        client = self._client_factory(resolved)
        secrets = [resolved.primary.api_key, *[f.api_key for f in resolved.fallbacks]]
        ctx.same_judge = self._same_judge(run_id, client, p, usage, stats)

        system = build_system_prompt(definition, ctx.rulebooks, rb_rows, ctx.output_schema)
        user, notes = build_user_message(definition, inputs, ctx.documents, has_read_document="read_document" in definition.tools)
        ctx.by_reference = set(notes["by_reference"])
        messages: list[dict[str, Any]] = [{"role": "system", "content": system}, {"role": "user", "content": user}]
        if any(notes.values()):
            await self.repo.add_run_step(run_id, kind="tool_call", request={"event": "input_notes"}, response=notes)

        max_repairs = definition.on_failure.max_repairs
        review_outcome = definition.on_failure.outcome.upper()
        tool_rounds = repairs = calls = 0
        sent = 0
        prev_len = 0  # messages the previous request already carried (what the breakdown counts as new in this round)
        last_errors: list[dict[str, Any]] = []
        dup_cache: dict[tuple[str, str], dict[str, Any]] = {}  # (tool, canonical arguments) -> result of a successful pure call in this run
        gate_rejects = 0  # submit_output refused only because a required tool was not called yet (not counted as repairs)
        max_gate_rejects = 3 + len(definition.required_tools)
        cap = (p.max_tool_rounds + max_repairs + 3 + max_gate_rejects) * 2
        owes_reading = False  # the last answer was refused for pages not read: one more reading turn, even with the rounds used up
        near_limit = False  # one more tool round could use up the tokens the final answer needs: only submit_output from here on
        told_last_round = reminded = False  # rounds used up: the model is told once, and reminded once when it then calls no tool
        repeat_rounds = 0  # tool rounds in a row that only repeated earlier calls
        told_repeating = False
        last_call = {"in": 0, "out": 0, "cached": 0}  # the previous model call of this loop: what the next one costs at least

        while True:
            over = _budget_exceeded(p, usage)
            if over:
                raise _Done("review", outcome=review_outcome, error=_j({
                    "reason": "token_budget_exceeded", "repairs": repairs, "errors": last_errors[:10] or [
                        {"id": "token_budget", "message": over}]})[:1900])
            calls += 1
            if calls > cap:  # defensive; the counters below already bound the loop
                raise RunFailure("round_limit", "model call limit reached")
            rounds_used_up = tool_rounds >= p.max_tool_rounds
            if not near_limit and not rounds_used_up and _near_token_limit(p, usage, last_call):
                near_limit = True
                messages.append({"role": "user", "content": LIMIT_NOTE})
                logger.info("agent_builder_submit_before_token_limit", extra={"run_id": run_id, "agent": definition.agent, "tool_rounds": tool_rounds})
            repeating = repeat_rounds >= MAX_REPEAT_ROUNDS and not rounds_used_up and not near_limit
            forced = rounds_used_up or near_limit or repeating
            missing_req = [t for t in definition.required_tools if t not in ctx.called_tools]
            if ctx.po_lookup_owed and "po_master" not in ctx.searched_sources and "find_record" not in missing_req:
                missing_req.append("find_record")
            if forced and missing_req:  # the last round must still be able to call what submit_output is waiting for
                tools, choice = registry.specs(["submit_output", *missing_req]), ToolChoice("auto")
            elif forced and owes_reading and "read_document" in definition.tools:
                tools, choice = registry.specs(["submit_output", "read_document"]), ToolChoice("auto")
            elif forced:
                tools, choice = registry.specs(["submit_output"]), ToolChoice("tool", "submit_output")
            else:
                tools, choice = registry.specs(), ToolChoice("auto")
            offered = [t["function"]["name"] for t in tools]
            if repeating and not told_repeating:
                told_repeating = True
                messages.append({"role": "user", "content": REPEAT_STOP_NOTE.format(step=_last_step(offered))})
                logger.info("agent_builder_submit_after_repeats", extra={"run_id": run_id, "agent": definition.agent, "tool_rounds": tool_rounds})
            if rounds_used_up and not near_limit:
                if not told_last_round:  # taking the tools away is not enough: without a word the model tries to go on searching
                    told_last_round = True
                    messages.append({"role": "user", "content": LAST_ROUND_NOTE.format(step=_last_step(offered))})
                if reminded and choice.mode == "auto":
                    choice = ToolChoice("required")
            req = ModelRequest(messages=messages, tools=tools, tool_choice=choice, temperature=p.temperature, seed=p.seed,
                               max_tokens=p.max_tokens, timeout_s=p.timeout_s, reasoning_effort=p.reasoning_effort, cache_key=cache_key)
            added_from, prev_len = prev_len, len(messages)
            t0 = time.monotonic()
            try:
                resp: ModelResponse = await asyncio.wait_for(client.complete(req), timeout=p.timeout_s)
            except asyncio.TimeoutError:
                raise ModelError(f"model call exceeded the {p.timeout_s}s timeout", kind="model_timeout") from None
            except ModelError as exc:
                # A failed call leaves a trace row too: which model failed, how, after how many attempts (the successful ones are recorded below).
                await self.repo.add_run_step(
                    run_id, kind="model_call", tokens_in=0, tokens_out=0, ms=int((time.monotonic() - t0) * 1000),
                    request={"n_messages": len(messages), "forced_final": forced, "stats": request_stats(req, added_from)},
                    response={"status": "failed", "kind": exc.kind, "tried": exc.tried, "error": redact(str(exc), secrets)[:300]})
                if exc.kind == "model_deployment_missing":
                    logger.error("agent_builder_model_deployment_missing_run", extra={
                        "run_id": run_id, "tenant_id": self.repo.tenant_id, "agent": definition.agent, "tried": [t.get("model") for t in exc.tried]})
                raise ModelError(redact(str(exc), secrets), kind=exc.kind, retryable=exc.retryable, tried=exc.tried) from None
            ms = int((time.monotonic() - t0) * 1000)
            stats["model_calls"] += 1
            usage["in"] += resp.usage.prompt_tokens
            usage["out"] += resp.usage.completion_tokens
            usage["cached"] = usage.get("cached", 0) + resp.usage.cached_tokens
            last_call = {"in": resp.usage.prompt_tokens, "out": resp.usage.completion_tokens, "cached": resp.usage.cached_tokens}
            await self.repo.add_run_step(
                run_id, kind="model_call", tokens_in=resp.usage.prompt_tokens, tokens_out=resp.usage.completion_tokens, ms=ms,
                request={"messages_added": messages[sent:], "n_messages": len(messages), "tools": [t["function"]["name"] for t in tools],
                         "tool_choice": choice.mode + (f":{choice.name}" if choice.name else ""), "forced_final": forced,
                         **({"forced_by": "token_limit"} if near_limit else {"forced_by": "repeated_calls"} if repeating else {}), "stats": request_stats(req, added_from),
                         "params": {"temperature": p.temperature, "seed": p.seed, "max_tokens": p.max_tokens, "timeout_s": p.timeout_s, "reasoning_effort": p.reasoning_effort}},
                response={"content": resp.content, "tool_calls": [{"id": c.id, "name": c.name, "arguments": c.arguments} for c in resp.tool_calls],
                          "finish_reason": resp.finish_reason, "model": resp.model, "dropped_params": resp.dropped_params,
                          "attempts": resp.attempts, "fell_back": resp.fell_back, "skipped": resp.skipped, "system_fingerprint": resp.system_fingerprint,
                          "reasoning_tokens": resp.reasoning_tokens, "reasoning_effort": resp.reasoning_effort, "retry_waits_s": resp.retry_waits_s, "cached_tokens": resp.usage.cached_tokens},
            )
            messages.append(resp.assistant_message())
            sent = len(messages)

            if not resp.tool_calls:
                if rounds_used_up and not near_limit:  # near the limit the run goes on until the token limit itself ends it as a review, as before
                    if reminded:
                        raise RunFailure("no_output", "the model did not call submit_output on the final forced round, also after a reminder")
                    reminded = True
                    messages.append({"role": "user", "content": LAST_ROUND_REMINDER.format(step=_last_step(offered))})
                    continue
                tool_rounds += 1
                messages.append({"role": "user", "content": NUDGE})
                continue

            used_tool = False
            only_repeats = True
            for tc in resp.tool_calls:
                dup_hit = False
                if forced and tc.name != "submit_output" and tc.name not in missing_req and not (owes_reading and tc.name == "read_document"):
                    result = ToolResult(False, {"error": "only submit_output is allowed now"}, 0, "only submit_output is allowed now")
                else:
                    dup_key = _dup_key(tc.name, tc.arguments)
                    dup_hit = dup_key is not None and dup_key in dup_cache
                    if dup_hit:  # identical pure call already answered in this run: same result, no re-execution
                        result = ToolResult(True, dup_cache[dup_key], 0)
                        stats["duplicate_tool_calls"] = stats.get("duplicate_tool_calls", 0) + 1
                    else:
                        result = await registry.execute(tc.name, tc.arguments, ctx, timeout_cap_s=self._tool_timeout)
                        if dup_key is not None and result.ok:
                            dup_cache[dup_key] = result.content
                only_repeats = only_repeats and dup_hit
                await self.repo.add_run_step(
                    run_id, kind="tool_call", ms=result.ms,
                    request={"name": tc.name, "arguments": _safe_json(tc.arguments), **registry.describe(tc.name)},
                    response={"ok": result.ok, **result.content, **({"duplicate_of_earlier_call": True} if dup_hit else {})},
                )
                stats["tool_calls"] += 1
                if result.ok and tc.name != "submit_output":
                    ctx.called_tools.add(tc.name)
                    record_tool_result(ctx, tc.name, tc.arguments, result.content)
                for ev in ctx.events:
                    if ev["kind"] == "validator":
                        for issue in (ev["response"] or {}).get("issues", []):
                            stats["validator_errors" if issue.get("severity") != "warn" else "validator_warnings"] += 1
                    await self.repo.add_run_step(run_id, kind=ev["kind"], request=ev.get("request"), response=ev["response"])
                ctx.events.clear()
                messages.append({"role": "tool", "tool_call_id": tc.id, "content": compact_json({"repeated_call": REPEAT_NOTE, **result.content} if dup_hit else result.content, default=str)})

                if tc.name == "submit_output":
                    if ctx.accepted_output is not None:
                        raise _Done("succeeded", outcome=self._route(definition, ctx.accepted_output), output=ctx.accepted_output)
                    if result.content.get("gate") == "required_tools":
                        gate_rejects += 1
                        if gate_rejects > max_gate_rejects:
                            raise _Done("review", outcome=review_outcome, error=_j({
                                "reason": "required_tools_missing", "repairs": repairs, "errors": result.content.get("errors", [])[:10]})[:1900])
                        continue
                    repairs += 1
                    stats["repairs"] += 1
                    repeat_rounds, told_repeating = 0, False  # a refused answer may need a new search: the tools come back
                    last_errors = result.content.get("errors") or [{"id": "tool_error", "message": result.error or "submit_output failed"}]
                    owes_reading = any("read_document" in str(e.get("message", "")) for e in last_errors)
                    await self.repo.add_run_step(run_id, kind="repair", request={"round": repairs, "max_repairs": max_repairs,
                                                 "submitted": _safe_json(tc.arguments)}, response={"errors": last_errors})
                    if repairs > max_repairs:
                        raise _Done("review", outcome=review_outcome, error=_j({"reason": definition.on_failure.reason, "repairs": repairs - 1, "errors": last_errors[:10]})[:1900])
                else:
                    used_tool = True
            if used_tool:
                tool_rounds += 1
                if not repeating:
                    repeat_rounds = repeat_rounds + 1 if only_repeats else 0
                if forced:
                    owes_reading = False

    def _same_judge(self, run_id: str, client: Any, p: Any, usage: dict[str, int], stats: dict[str, int]) -> Any:
        """The one model call ``submit_output`` may make to decide which "mismatches" say the same thing (``same_values.py``).
        Counted in the run's usage and recorded as a step; any failure answers None, so every difference stays."""

        async def judge(pairs: list[dict[str, str]]) -> Optional[list[bool]]:
            req = ModelRequest(messages=[{"role": "system", "content": JUDGE_PROMPT},
                                        {"role": "user", "content": json.dumps({"pairs": pairs}, ensure_ascii=False)}],
                               max_tokens=200, timeout_s=min(p.timeout_s or 30, 30), reasoning_effort=p.reasoning_effort)
            t0 = time.monotonic()
            try:
                resp: ModelResponse = await asyncio.wait_for(client.complete(req), timeout=min(p.timeout_s or 30, 30))
            except Exception:  # noqa: BLE001 - deciding is a nicety; the differences stay
                return None
            stats["model_calls"] += 1
            usage["in"] += resp.usage.prompt_tokens
            usage["out"] += resp.usage.completion_tokens
            usage["cached"] = usage.get("cached", 0) + resp.usage.cached_tokens
            answers = parse_answers(resp.content, len(pairs))
            await self.repo.add_run_step(
                run_id, kind="model_call", tokens_in=resp.usage.prompt_tokens, tokens_out=resp.usage.completion_tokens,
                ms=int((time.monotonic() - t0) * 1000), request={"event": "same_values", "pairs": pairs},
                response={"content": resp.content, "same": answers, "model": resp.model})
            return answers

        return judge

    @staticmethod
    def _route(definition: AgentDefinition, output: dict[str, Any]) -> Optional[str]:
        r = definition.output.routing
        if not r:
            return None
        val = output.get(r.field)
        return r.map.get(str(val), str(val).upper() if val is not None else None)

    # --------------------------------------------------------------- envelope
    async def build_envelope(self, run_id: str) -> dict[str, Any]:
        """The result envelope of a stored run (what ``run_version`` returned), rebuilt from the database."""
        run = await self.repo.get_run(run_id)
        version = await self.repo.get_version(run["agent_version_id"])
        agent = await self.repo.get_agent(version["agent_id"])
        return await self._envelope(run_id, version["number"], agent["slug"])

    async def _envelope(self, run_id: str, version_number: int, agent_slug: str) -> dict[str, Any]:
        run = await self.repo.get_run(run_id)
        steps = await self.repo.list_run_steps(run_id)
        status = run["status"]
        output = run["output"] if status == "succeeded" else None
        warnings: list[dict[str, Any]] = []
        review = None
        if status == "succeeded":
            vals = [s for s in steps if s["kind"] == "validator" and (s["response"] or {}).get("accepted")]
            if vals:
                warnings = [{"rule": i["id"], "level": "warn", "msg": i["message"], "path": i.get("path", "")}
                            for i in vals[-1]["response"].get("issues", []) if i.get("severity") == "warn"]
        elif status == "review":
            info = _safe_json(run["error"] or "{}")
            errors = info.get("errors", []) if isinstance(info, dict) else []
            warnings = [{"rule": e.get("id"), "level": "block", "msg": e.get("message"), "path": e.get("path", "")} for e in errors]
            rejected = next((s["request"].get("submitted") for s in reversed(steps) if s["kind"] == "repair"), None)
            review = {"reason": info.get("reason") if isinstance(info, dict) else None, "repairs": info.get("repairs") if isinstance(info, dict) else None,
                      "errors": errors, "rejected_output": (rejected or {}).get("output") if isinstance(rejected, dict) else None,
                      "note": "rejected_output FAILED validation and is shown for the reviewer only; it is not an accepted result"}
        if status == "succeeded":
            warnings = warnings + partial_reads(steps)
        mc = [s for s in steps if s["kind"] == "model_call"]
        dropped = sorted({d for s in mc for d in (s["response"] or {}).get("dropped_params", [])})
        out = output or {}
        version = await self.repo.get_version(run["agent_version_id"])
        spec = (version.get("definition") or {}).get("display")
        disp = resolve_display(spec, output, run["outcome"])
        if not spec:  # Phase 1 definitions without a display block: the output's own summary / insight keys
            disp["summary"] = out.get("summary") if isinstance(out.get("summary"), str) else None
            disp["insight"] = out["insight"][:INSIGHT_MAX] if isinstance(out.get("insight"), str) else None
        mp = (run["input_refs"] or {}).get("model_params", {})
        cached_in = sum(int((s["response"] or {}).get("cached_tokens") or 0) for s in mc)
        # a child run's cached tokens (agent tools) were added to this run's counters, so they count here too: budget and report agree
        cached_in += sum(int((s["response"] or {}).get("cached_tokens_in") or 0) for s in steps
                         if s["kind"] == "tool_call" and (s["request"] or {}).get("event") == "agent_tool")
        return {
            "run_id": run["id"], "agent": agent_slug, "agent_version": version_number, "status": status, "outcome": run["outcome"],
            "output": output,
            "summary": disp["summary"],
            "insight": disp["insight"],
            "warnings": warnings,
            "usage": {"tokens_in": run["tokens_in"], "tokens_out": run["tokens_out"], "latency_ms": run["latency_ms"] or 0,
                      "tool_calls": sum(1 for s in steps if s["kind"] == "tool_call" and (s["request"] or {}).get("name")),
                      # additive: input tokens the provider served from its prompt cache (a part of tokens_in), summed over the model calls
                      "cached_tokens_in": cached_in,
                      # additive: tokens as counted against token_budget (cached input at the definition's cached_token_weight), and the raw total
                      "tokens_raw": run["tokens_in"] + run["tokens_out"],
                      "tokens_weighted": weighted_tokens(run["tokens_in"], run["tokens_out"], cached_in, mp.get("cached_token_weight")),
                      "duplicate_tool_calls": sum(1 for s in steps if s["kind"] == "tool_call" and (s["response"] or {}).get("duplicate_of_earlier_call"))},
            "correlation_id": run["correlation_id"], "model_ref": run["model_ref"],
            "model_params": {**(run["input_refs"] or {}).get("model_params", {}), "dropped": dropped, **models_used(mc)},
            "error": run["error"] if status == "failed" else None,
            "review": review,
            "display": disp,
            # Only for a run that passed: the platform applies them (a workflow step does, Try it and evaluation only show them).
            **({"table_changes": changes} if status == "succeeded" and (changes := proposed_changes(steps)) else {}),
        }


# Tools whose result depends only on their arguments and on data fixed for the whole run (prepared documents, pinned rule books and tables,
# the definition). A repeat with identical arguments returns the identical result, so it is answered from memory. Not here: submit_output
# (validates and records), search_memory (reads resources that may change), and anything with side effects.
PURE_TOOLS = frozenset({"calculate", "lookup", "lookup_many", "search_table", "search_rules", "get_rule", "load_skill", "load_rule",
                        "read_document", "list_attachments", "read_email", "read_attachment", "detect_headings", "read_form_fields",
                        "derive_variant"})


def _dup_key(name: str, arguments: str) -> Optional[tuple[str, str]]:
    if name not in PURE_TOOLS:
        return None
    try:
        args = json.loads(arguments) if arguments and arguments.strip() else {}
    except (TypeError, ValueError):
        return None
    if not isinstance(args, dict):
        return None
    return name, json.dumps(args, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def models_used(model_steps: list[dict[str, Any]]) -> dict[str, Any]:
    """Which models really answered (``model_ref`` is only the model selected when the run started), and why others were skipped.
    Runs stored before ``skipped`` existed still show the models, without the reason."""
    used: dict[tuple[str, bool], int] = {}
    skipped: dict[tuple[str, str], int] = {}
    for s in model_steps:
        resp = s["response"] or {}
        if resp.get("model"):
            key = (str(resp["model"]), bool(resp.get("fell_back")))
            used[key] = used.get(key, 0) + 1
        for t in resp.get("skipped") or []:
            why = (str(t.get("model") or ""), str(t.get("error") or "failed"))
            skipped[why] = skipped.get(why, 0) + 1
    return {"models_used": [{"model": m, "fallback": fb, "calls": n} for (m, fb), n in used.items()],
            "models_skipped": [{"model": m, "error": e, "calls": n} for (m, e), n in skipped.items()]}


def partial_reads(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One warning per document the run read only part of, so a reader of the result knows what the answer rests on."""
    read: dict[str, set[int]] = {}
    total: dict[str, int] = {}
    for s in steps:
        req, res = s.get("request") or {}, s.get("response") or {}
        if s["kind"] != "tool_call" or req.get("name") != "read_document" or not res.get("ok"):
            continue
        doc, pages, count = res.get("doc_id"), res.get("pages"), res.get("page_count")
        numbers = res.get("page_numbers")  # a read of listed pages
        if not numbers and isinstance(pages, list) and len(pages) == 2:
            numbers = range(int(pages[0]), int(pages[1]) + 1)
        if doc and count and numbers:
            total[doc] = int(count)
            read.setdefault(doc, set()).update(int(n) for n in numbers)
    return [{"rule": "pages-read", "level": "warn", "msg": f"Read {len(read[d])} of {total[d]} pages of {d}. Check the pages that were not read.", "path": ""}
            for d in sorted(read) if len(read[d]) < total[d]]


def weighted_tokens(tokens_in: int, tokens_out: int, cached: int, weight: Optional[float]) -> int:
    """Tokens as counted against ``token_budget``: cached input tokens count ``weight`` (None = 1.0, the old behaviour), the rest in full."""
    w = 1.0 if weight is None else weight
    cached = min(max(cached, 0), tokens_in)
    return int(round(tokens_in - cached + w * cached + tokens_out))


def _budget_exceeded(p: Any, usage: dict[str, int]) -> Optional[str]:
    """None while the run may continue, else the review message (raw, cached and weighted numbers). The raw ceiling holds whatever the weight."""
    if not p.token_budget:
        return None
    raw = usage["in"] + usage["out"]
    cached = usage.get("cached", 0)
    weighted = weighted_tokens(usage["in"], usage["out"], cached, p.cached_token_weight)
    ceiling = p.token_ceiling or p.token_budget * 2
    nums = f"raw {raw}, of which cached input {cached}; weighted {weighted} (cached input counts {1.0 if p.cached_token_weight is None else p.cached_token_weight:g})"
    if raw >= ceiling:
        return f"raw token ceiling {ceiling} reached before an output was accepted ({nums})"
    if weighted >= p.token_budget:
        return f"token budget {p.token_budget} used up before an output was accepted ({nums})"
    return None


def _last_step(offered: list[str]) -> str:
    """What the model still has to do on the last round, from the tools it is offered there."""
    first = [n for n in offered if n != "submit_output"]
    if not first:
        return "Call submit_output now with what you have found."
    return f"Call {' and '.join(first)} first, then call submit_output with what you have found."


def _near_token_limit(p: Any, usage: dict[str, int], last_call: dict[str, int]) -> bool:
    """True when one more tool round could leave no room for the final answer. The next call is taken to cost what the previous one did (the
    conversation only grows). Room for one correction is kept too when it fits in ``CORRECTION_SHARE`` of the limit, so a small limit is not cut short."""
    if not p.token_budget or not last_call["in"]:
        return False

    def near(used: int, call: int, limit: int) -> bool:
        return used + max(call, min(2 * call, int(limit * CORRECTION_SHARE))) >= limit

    def weighted(u: dict[str, int]) -> int:
        return weighted_tokens(u["in"], u["out"], u.get("cached", 0), p.cached_token_weight)

    return (near(usage["in"] + usage["out"], last_call["in"] + last_call["out"], p.token_ceiling or p.token_budget * 2)
            or near(weighted(usage), weighted(last_call), p.token_budget))


def _safe_json(text: str) -> Any:
    try:
        return json.loads(text)
    except (TypeError, ValueError):
        return {"raw": str(text)[:2000]}
