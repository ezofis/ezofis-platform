"""Report Definition Agent.

Prompt -> source catalog -> LLM spec -> schema validation (compile) -> live probe against the
database (read-only, LIMIT 1) -> persisted, versioned definition.

Validation failures are fed back to the model for a bounded number of repair rounds, so a
spec is only ever saved once it compiles AND the database accepts the query.
"""

from __future__ import annotations

import logging
import re
import uuid
from dataclasses import dataclass

from psycopg import AsyncConnection
from psycopg import Error as PgError
from pydantic import ValidationError

from app.control import agent_request_log
from app.report_agent_v2.agents.planner import ReportPlanner
from app.report_agent_v2.config import Settings, get_settings
from app.report_agent_v2.domain import source_catalog
from app.report_agent_v2.domain.compiler import CompiledQuery, SpecValidationError, compile_spec
from app.report_agent_v2.domain.executor import is_connection_error, run_compiled, run_error
from app.report_agent_v2.domain.source_catalog import SourceCatalog
from app.report_agent_v2.domain.spec import OrderBy, OutputColumn, ReportSpec
from app.report_agent_v2.errors import BadRequestError, UnprocessableError
from app.report_agent_v2.logging_setup import log_fields
from app.report_agent_v2.security.principal import TenantContext

logger = logging.getLogger(__name__)


@dataclass
class SourceRef:
    source_type: str  # Workflow | Folder
    workflow_id: uuid.UUID | None = None
    workflow_name: str | None = None
    repository_id: uuid.UUID | None = None
    repository_name: str | None = None


@dataclass
class GeneratedDefinition:
    spec: ReportSpec
    catalog: SourceCatalog
    compiled: CompiledQuery
    warnings: list[str]
    attempts: int
    model: str | None = None


async def load_catalog(conn: AsyncConnection, ctx: TenantContext, source: SourceRef) -> SourceCatalog:
    kind = (source.source_type or "").strip().lower()
    if kind == "workflow":
        catalog = await source_catalog.load_workflow_catalog(conn, ctx.tenant_id, source.workflow_id, source.workflow_name)
        if catalog.has_sla:
            catalog.sla_rule_names = await source_catalog.fetch_sla_rule_names(
                get_settings().v6_api_base, getattr(ctx, "access_token", None), ctx.tenant_id, catalog.source_id)
        return catalog
    if kind in ("folder", "repository"):
        return await source_catalog.load_folder_catalog(conn, ctx.tenant_id, source.repository_id, source.repository_name)
    raise BadRequestError("sourceType must be 'Workflow' or 'Folder'.")


# Always shown on ticket-based (one row per request) workflow reports, in this order; the first
# available ref of each tuple is used (Created At falls back to the form submission time).
TICKET_COLUMNS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("sys.request_no",), "Request No"),
    (("sys.current_stage",), "Stage"),
    (("sys.created_by",), "Created By"),
    (("sys.last_action_by",), "Action By"),
    (("sys.request_raised_at", "sys.submitted_at"), "Created At"),
    (("sys.modified_at",), "Modified At"),
)

# Always shown last on every report (workflow tickets and folder files) when the tenant has the
# AI usage log: one value per ticket/file on list reports (source_catalog.AI_USAGE_FIELDS).
AI_DEFAULT_COLUMNS: tuple[tuple[tuple[str, ...], str], ...] = tuple(
    ((fid,), label) for fid, label, _dtype, _system in source_catalog.AI_USAGE_FIELDS
    # Internal details (which model, tokens, cost): only shown when a report asks for them.
    if fid not in ("sys.ai_model", "sys.ai_burgr_model", "sys.ai_tokens", "sys.ai_cost")
)


def _as_list_report(spec: ReportSpec, catalog: SourceCatalog) -> ReportSpec:
    """Turn a grouped / summary spec into one row per request (or file).

    The grouped-by fields become ordinary columns (first, in their order) and the rows are sorted
    by them, so the same supplier / status sit together; measures (counts, per-group sums) and
    the filters / sorts on them are dropped. This keeps Request No clickable and Stage a single
    value on every report.
    """
    measure_ids = {m.id for m in spec.measures}
    derived_labels = {d.id: d.label for d in spec.derived}
    kept = [c for c in spec.columns if c.ref not in measure_ids]
    shown = {c.ref for c in kept}
    lead = []
    for ref in spec.group_by:
        if ref in shown:
            continue
        label = derived_labels.get(ref) or (catalog.fields[ref].label if ref in catalog.fields else ref)
        lead.append(OutputColumn(ref=ref, label=label))
        shown.add(ref)
    order_by = [o for o in spec.order_by if o.ref not in measure_ids]
    sorted_refs = {o.ref for o in order_by}
    order_by = [OrderBy(ref=ref) for ref in spec.group_by if ref not in sorted_refs] + order_by
    return spec.model_copy(update={
        "group_by": [], "measures": [], "columns": lead + kept, "order_by": order_by,
        "filters": [f for f in spec.filters if f.ref not in measure_ids],
    })


def with_ticket_columns(spec: ReportSpec, catalog: SourceCatalog) -> ReportSpec:
    """Add the default columns to a report, whatever the prompt asked for.

    Every report is one row per request (workflow) or file (folder): a grouped / summary spec is
    turned into a list first (_as_list_report). Workflow reports get Request No first, then the
    report's own columns, then Stage / Created By / Action By / Created At / Modified At; every
    report then gets all AI usage fields when the tenant has the AI usage log. Columns the report already shows are not repeated.
    """
    if spec.group_by or spec.measures:
        spec = _as_list_report(spec, catalog)
    # SLA reports are about the SLA: no AI usage columns on them.
    is_sla_report = any(c.ref.startswith("sys.sla_") for c in spec.columns)
    defaults = (TICKET_COLUMNS if catalog.source_type == "Workflow" else ()) + (
        () if is_sla_report else AI_DEFAULT_COLUMNS)
    shown = {c.ref for c in spec.columns}
    lead, tail = [], []
    for refs, label in defaults:
        ref = next((r for r in refs if r in catalog.fields), None)
        if ref is None or any(r in shown for r in refs):
            continue
        (lead if ref == "sys.request_no" else tail).append(OutputColumn(ref=ref, label=label))
    if not lead and not tail:
        return spec
    return spec.model_copy(update={"columns": lead + list(spec.columns) + tail})


# Default columns that were dropped from the lists above. A saved report keeps them until it is
# refreshed (refresh_default_columns), then they are removed. Add a ref here when retiring one.
RETIRED_DEFAULT_REFS: frozenset[str] = frozenset(
    {"sys.ai_model", "sys.ai_burgr_model", "sys.ai_tokens", "sys.ai_cost"}
)


def refresh_default_columns(spec: ReportSpec, catalog: SourceCatalog) -> ReportSpec:
    """Bring a saved report's default columns up to date (the Refresh button), with no LLM call.

    Retired defaults are removed and current defaults added; the report's own columns, filters,
    grouping and sort stay as saved.
    """
    if RETIRED_DEFAULT_REFS:
        retired = {m.id for m in spec.measures if m.of in RETIRED_DEFAULT_REFS} | set(RETIRED_DEFAULT_REFS)
        spec = spec.model_copy(update={
            "columns": [c for c in spec.columns if c.ref not in retired],
            "measures": [m for m in spec.measures if m.id not in retired],
            "order_by": [o for o in spec.order_by if o.ref not in retired],
        })
    return with_ticket_columns(spec, catalog)


_VALUE_FREE_OPS = {"isEmpty", "isNotEmpty"}
# Values the model may write itself for a stated range ("last 30 days" -> today-30, "over 1000").
_DATE_VALUE = re.compile(r"^(today([+-]\d+)?|\d{4}-\d{2}-\d{2}.*)$", re.IGNORECASE)
_NUMBER = re.compile(r"^-?\d+(\.\d+)?$")
# The request states a period ("last 30 days", "this month", "since 2026-01-01", "in October"...),
# so a date value the model wrote for it is the user's, not a guess.
_PERIOD = re.compile(
    r"\b(today|yesterday|tomorrow|since|before|after|between|until|till|overdue|ytd|mtd|(last|past|previous|next|this|current)\s+(\d+\s+)?(day|week|month|quarter|year)s?|\d+\s+(day|week|month|quarter|year)s?|\d{4}-\d{2}(-\d{2})?|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|june?|july?|aug(ust)?|sep(tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\b",
    re.IGNORECASE,
)
# "Filter by Created At, Stage and Status" / "filters on ..." up to the end of the sentence.
_FILTER_BY = re.compile(r"\bfilter(?:s|ed|ing)?\s+(?:by|on)\b([^.;\n]*)", re.IGNORECASE)


def _words(text: object) -> str:
    return " ".join(str(text or "").lower().split())


def _user_filters_only(raw: dict, prompt: str, labels: dict[str, str]) -> None:
    """Drop filter conditions the user did not ask for (in place).

    "Filter by Created At, Stage and Status" asks for filter controls -- every column of a report
    already gets one in the report screen -- not for conditions. Models turn it into conditions with
    no value, or with a guessed value ("defaults applied"), which empties or cuts down the report and
    differs run to run. So a condition without a value is dropped, and so is a condition on a field
    named after "filter by" whose value the request does not give: text or a number it never
    mentions, or a date when it states no period ("today-30" for "Filter by Created At"). Conditions the model reads
    from the request itself ("active requests" -> status not Completed) are kept.
    labels: field / derived id -> label, to match the fields named after "filter by".
    """
    filters = raw.get("filters")
    if not isinstance(filters, list):
        return
    said = _words(prompt)
    filter_by = " ".join(_words(m.group(1)) for m in _FILTER_BY.finditer(prompt or ""))

    states_period = bool(_PERIOD.search(prompt or ""))

    def given(value: object) -> bool:
        """The value comes from the request: written in it, or a date for a period it states.
        ("Filter by Created At" alone states no period, so a "today-30" for it is a guess.)"""
        text = _words(value)
        if not text:
            return False
        if _DATE_VALUE.match(text):
            return states_period or text in said
        if _NUMBER.match(text):
            return re.search(rf"(?<![\d.]){re.escape(text)}(?!\d|\.\d)", said) is not None
        return text in said

    kept = []
    for cond in filters:
        if not isinstance(cond, dict):
            continue
        raw_values = cond.get("values")
        if cond.get("op") in _VALUE_FREE_OPS or not isinstance(raw_values, (list, type(None))):
            # A malformed "values" (e.g. a number) is left as sent: spec validation reports it to the
            # model in a repair round. Iterating it here raised TypeError (a 500 from /definitions/preview).
            kept.append(cond)
            continue
        value = cond.get("value")
        values = [v for v in (raw_values or []) if _words(v)]
        if not _words(value) and not values:
            continue  # no value: the user only wants to filter on it in the report screen
        label = _words(labels.get(str(cond.get("ref")), ""))
        if label and filter_by and re.search(rf"\b{re.escape(label)}\b", filter_by):
            values = [v for v in values if given(v)]
            value = value if given(value) else None
            if value is None and not values:
                continue
        kept.append({**cond, "value": value, "values": values})
    raw["filters"] = kept


def _pydantic_feedback(exc: ValidationError) -> list[str]:
    return [f"{'.'.join(str(p) for p in err['loc'])}: {err['msg']}" for err in exc.errors()[:20]]


class ReportDefinitionAgent:
    def __init__(self, planner: ReportPlanner, settings: Settings) -> None:
        self._planner = planner
        self._settings = settings

    async def generate(
        self, conn: AsyncConnection, ctx: TenantContext, source: SourceRef, prompt: str, name: str | None
    ) -> GeneratedDefinition:
        # Logged as one ai.agent_request_logs row with no ticket/file link (app/control/agent_request_log.py).
        run, token = agent_request_log.start(
            "report-agent", agent_name="report_agent", tenant_id=ctx.tenant_id, user_id=ctx.user_id
        )
        status, error_type = "Success", None
        try:
            return await self._generate(conn, ctx, source, prompt, name)
        except Exception as exc:
            status, error_type = agent_request_log.status_for_exception(exc)
            raise
        finally:
            agent_request_log.finish(run, token, status=status, error_type=error_type)

    async def _generate(
        self, conn: AsyncConnection, ctx: TenantContext, source: SourceRef, prompt: str, name: str | None
    ) -> GeneratedDefinition:
        catalog = await load_catalog(conn, ctx, source)
        if not catalog.fields:
            raise BadRequestError(f"'{catalog.source_name}' has no reportable fields.")

        request = {
            "prompt": prompt,
            "name": name,
            "sourceType": catalog.source_type,
            "sourceName": catalog.source_name,
            "formName": catalog.form_name,
            "tenantId": str(ctx.tenant_id),  # selects the tenant's catalog model; not sent to the LLM
        }
        history: list = []
        feedback: list[str] | None = None
        attempts = 0
        model: str | None = None
        for attempt in range(1 + max(0, self._settings.agent_max_repair_attempts)):
            attempts = attempt + 1
            raw, history, model = await self._planner.plan(request, catalog.llm_view(), feedback, history)
            raw["schemaVersion"] = 1
            derived = raw.get("derived")
            _user_filters_only(raw, prompt, {**{f.id: f.label for f in catalog.fields.values()},
                                             **{str(d.get("id")): str(d.get("label") or "")
                                                for d in (derived if isinstance(derived, list) else [])
                                                if isinstance(d, dict)}})
            try:
                spec = with_ticket_columns(ReportSpec.model_validate(raw), catalog)
                compiled = compile_spec(spec, catalog, max_rows=self._settings.max_rows, limit_override=1)
                await run_compiled(conn, compiled, self._settings.statement_timeout_ms)
            except ValidationError as exc:
                feedback = _pydantic_feedback(exc)
            except SpecValidationError as exc:
                feedback = exc.errors
            except PgError as exc:
                if is_connection_error(exc):
                    # The database, not the spec, failed: a repair round cannot fix that.
                    raise run_error(exc, self._settings.statement_timeout_ms) from exc
                diag = getattr(exc, "diag", None)
                message = (diag.message_primary if diag else None) or exc.__class__.__name__
                feedback = [f"The database rejected the generated query: {message}"]
            else:
                logger.info(
                    "Report spec generated",
                    extra=log_fields(attempts=attempts, source=catalog.source_name, columns=len(spec.columns)),
                )
                return GeneratedDefinition(spec, catalog, compiled, compiled.warnings, attempts, model)
            logger.info("Report spec rejected; repairing", extra=log_fields(attempt=attempts, errors=feedback))

        raise UnprocessableError(
            "The report agent could not build a valid report for this request. Try rephrasing it.",
            extra={"details": feedback or []},
        )
