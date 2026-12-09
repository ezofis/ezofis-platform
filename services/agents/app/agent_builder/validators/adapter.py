"""Plugs the CEL validator engine into the runner (the ``Validator`` Protocol of ``contracts.py``).

    runner = AgentRunner(repo, resolver, validator_factory=cel_validator_factory())

* ``CelValidator`` is built for ONE definition (compiled once; a bad expression raises, and the
  runner then refuses the run: it never runs unchecked).
* ``validate`` runs the definition's validators over the output. ``lookup`` is synchronous in the
  engine but the tenant's tables live in the database, so rows are PREFETCHED: an evaluation pass
  records the (table, key) pairs it needed, they are fetched through the run's tenant-scoped
  ``context.lookup`` and the pass repeats (a few times at most) until nothing is missing. Rows are
  returned as maps (``lookup("price_book", code).price_cents``); money in rows is integer cents.
* ``has_rule`` checks the output's cited rule ids against the run's rule books.
* ``finalize`` applies the schema's ``computed`` fields AFTER validation and before the result is stored.
* Blocking results (failed OR errored, severity error) become ``error`` issues with the rule id, path and
  message; failed/errored warn-severity results become ``warn`` issues.

``publish_check`` is the opt-in hook for ``AgentBuilderRepository.publish_version(..., check=publish_check)``.
"""
from __future__ import annotations

import json
from typing import Any, Callable, Optional

from app.agent_builder.contracts import FinalizeResult, ValidationContext, ValidationIssue, rule_is_active
from app.agent_builder.definition.loader import DefinitionIssue
from app.agent_builder.validators.computed import compute_fields
from app.agent_builder.validators.engine import EvalContext, ExpressionEngine, PlatformFunctionError
from app.agent_builder.validators.integration import (
    check_definition_validators,
    compile_definition_validators,
    get_default_engine,
)
from app.agent_builder.validators.results import ERRORED, ValidationReport

MAX_LOOKUP_PASSES = 4  # lookups that depend on earlier lookups are rare; more passes are not worth waiting for


def _ck(table: str, key: Any) -> tuple[str, str]:
    """Cache key; 5 and 5.0 and "5" are the same row (the store matches keys as text)."""
    if isinstance(key, float) and key.is_integer():
        key = int(key)
    return table, str(key).strip().lower()


class CelValidator:
    def __init__(self, definition: Any, engine: Optional[ExpressionEngine] = None) -> None:
        self.engine = engine or get_default_engine()
        self.vset = compile_definition_validators(definition, engine=self.engine)

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def _eval_context(context: ValidationContext, lookup: Optional[Callable[[str, Any], Any]]) -> EvalContext:
        return EvalContext(tenant_id=context.tenant_id, lookup_tables=lookup, rule_ids=context.rule_ids, run=context.run)

    async def _prefetching(self, context: ValidationContext, evaluate: Callable[[EvalContext], Any]) -> Any:
        """Run ``evaluate(eval_context)`` until no lookup row is missing from the prefetch cache."""
        cache: dict[tuple[str, str], Any] = {}
        pending: dict[tuple[str, str], tuple[str, Any]] = {}
        tables = None if context.tables is None else set(context.tables)

        def lookup(table: str, key: Any) -> Any:
            if tables is not None and table not in tables:
                raise PlatformFunctionError(f"lookup: unknown table '{table}'")
            ck = _ck(table, key)
            if ck in cache:
                if cache[ck] is None:
                    raise KeyError(key)
                return cache[ck]
            pending[ck] = (table, key)
            raise KeyError(key)  # provisional: the pass is repeated once the row is fetched

        result = None
        for _ in range(MAX_LOOKUP_PASSES):
            pending.clear()
            result = evaluate(self._eval_context(context, lookup if context.lookup else None))
            if not pending or context.lookup is None:
                break
            for ck, (table, key) in list(pending.items()):
                found = await context.lookup(table, key)  # tenant-scoped by the runner's repository
                cache[ck] = found["row"] if found else None
        return result

    # --------------------------------------------------------------- Protocol
    async def run_report(self, output: dict[str, Any], context: ValidationContext) -> ValidationReport:
        return await self._prefetching(context, lambda ec: self.vset.run(output, ec))

    async def validate(self, output: dict[str, Any], context: ValidationContext) -> list[ValidationIssue]:
        report = await self.run_report(output, context)
        issues: list[ValidationIssue] = []
        for r in report.results:
            if r.outcome in ("failed", "errored"):
                issues.append(ValidationIssue(r.rule_id, r.message, r.severity, r.path))  # errored: the message says why
        return issues

    async def finalize(self, output: dict[str, Any], context: ValidationContext) -> FinalizeResult:
        if not self.vset.schema.computed_fields():
            return FinalizeResult(output)
        res = await self._prefetching(context, lambda ec: compute_fields(self.vset.schema, output, self.engine, ec))
        return FinalizeResult(
            res.output, [ValidationIssue(i["rule_id"], i["message"], "error", i["path"]) for i in res.issues]
        )


def cel_validator_factory(engine: Optional[ExpressionEngine] = None) -> Callable[[Any], CelValidator]:
    """``validator_factory`` for ``AgentRunner``. Compiled validators are cached per definition content."""
    cache: dict[str, CelValidator] = {}

    def factory(definition: Any) -> CelValidator:
        key = json.dumps(
            [[v.model_dump() for v in definition.validators], definition.output.json_schema], sort_keys=True, default=str
        )
        if key not in cache:
            if len(cache) > 64:
                cache.clear()
            cache[key] = CelValidator(definition, engine)
        return cache[key]

    return factory


# --------------------------------------------------------------------- publish
async def known_rule_ids_and_tables(repo: Any, agent_id: str, definition: Any) -> tuple[set[str], set[str], list[DefinitionIssue]]:
    """Rule ids of the rule books and names of the lookup tables the definition can use, read through the
    tenant-scoped repository. Missing rule books are reported as issues."""
    issues: list[DefinitionIssue] = []
    rule_ids: set[str] = set()
    refs = [(f"rulebooks[{i}]", r.name, r.revision) for i, r in enumerate(definition.rulebooks)]
    refs += [(f"resources[{i}]", r.name, r.revision) for i, r in enumerate(definition.resources) if r.kind == "rulebook"]
    for path, name, rev in refs:
        rb = await repo.get_active_rulebook(agent_id, name) if rev == "latest-active" else await repo.get_rulebook_revision(agent_id, name, rev)
        if rb is None:
            issues.append(DefinitionIssue(path, f"rule book {name!r} (revision {rev}) does not exist, so its rule ids cannot be checked"))
            continue
        rule_ids.update(r["rule_key"] for r in await repo.list_rulebook_rows(rb["id"]) if rule_is_active(r))
    tables = {r.name for r in definition.resources if r.kind in ("table", "catalog")}
    return rule_ids, tables, issues


async def publish_check(repo: Any, version: dict[str, Any]) -> list[DefinitionIssue]:
    """Opt-in publish hook: ``await repo.publish_version(vid, check=publish_check)``. Returns readable
    issues (empty = fine); the repository then refuses to publish with them."""
    from app.agent_builder.definition import definition_from_dict

    definition = definition_from_dict(version["definition"])
    rule_ids, tables, issues = await known_rule_ids_and_tables(repo, version["agent_id"], definition)
    issues += check_definition_validators(definition, known_rule_ids=rule_ids, known_tables=tables)
    from app.agent_builder.tools.custom import check_formula_tools

    issues += check_formula_tools(definition)  # formula tools (P4-6a): every expression type-checked in the sandbox
    from app.agent_builder.tools.connector_checks import check_connector_tools

    issues += await check_connector_tools(repo, definition)  # web-service and agent tools (P4-6 b, c): secret exists, other agent published, no cycle
    return issues
