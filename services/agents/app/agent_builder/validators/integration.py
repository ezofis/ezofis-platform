"""Integration points for the definition loader and the runner.

The foundation's ``definition`` package stores validator expressions verbatim and
says they are "parsed and evaluated by the validator engine". These helpers are
what ``publish`` (or the loader, optionally) calls; nothing in ``definition`` is
changed.
"""
from __future__ import annotations

from typing import Any, Collection, Optional

from app.agent_builder.definition.loader import DefinitionError, DefinitionIssue
from app.agent_builder.validators.computed import check_computed
from app.agent_builder.validators.engine import ExpressionEngine
from app.agent_builder.validators.model import validators_from_definition
from app.agent_builder.validators.runner import ValidatorSet
from app.agent_builder.validators.schema_info import OutputSchema

_default_engine: Optional[ExpressionEngine] = None


def get_default_engine() -> ExpressionEngine:
    """Process-wide CEL engine (created on first use)."""
    global _default_engine
    if _default_engine is None:
        from app.agent_builder.validators.cel_engine import CelExpressionEngine

        _default_engine = CelExpressionEngine()
    return _default_engine


def output_schema_of(definition: Any) -> OutputSchema:
    """The inline output JSON Schema, or an unknown-shape schema (``schema_ref`` only)."""
    out = getattr(definition, "output", None)
    return OutputSchema(getattr(out, "json_schema", None))


def check_definition_validators(
    definition: Any,
    *,
    known_rule_ids: Optional[Collection[str]] = None,
    known_tables: Optional[Collection[str]] = None,
    engine: Optional[ExpressionEngine] = None,
    output_schema: Optional[OutputSchema] = None,
) -> list[DefinitionIssue]:
    """Publish-time checks as ``DefinitionIssue`` (path like ``validators[1].expect``).
    ``output_schema`` overrides the inline schema (e.g. one resolved from ``schema_ref``)."""
    eng = engine or get_default_engine()
    schema = output_schema or output_schema_of(definition)
    defs = validators_from_definition(definition)
    issues: list[DefinitionIssue] = []
    index = {d.id: i for i, d in enumerate(defs)}
    for vi in ValidatorSet.check(defs, schema, eng, known_rule_ids=known_rule_ids, known_tables=known_tables):
        i = index.get(vi.validator_id)
        path = f"validators[{i}].{vi.field}" if i is not None else vi.validator_id
        issues.append(DefinitionIssue(path, str(vi.issue)))
    for vi in check_computed(schema, eng, known_rule_ids=known_rule_ids, known_tables=known_tables):
        name = vi.validator_id.split(":", 1)[1]
        issues.append(DefinitionIssue(f"output.json_schema.properties.{name}.computed", str(vi.issue)))
    return issues


def ensure_definition_validators_valid(definition: Any, **kwargs: Any) -> None:
    """Raise ``DefinitionError`` (readable, with paths) if any validator is invalid."""
    issues = check_definition_validators(definition, **kwargs)
    if issues:
        raise DefinitionError(issues)


def compile_definition_validators(
    definition: Any,
    *,
    known_rule_ids: Optional[Collection[str]] = None,
    known_tables: Optional[Collection[str]] = None,
    engine: Optional[ExpressionEngine] = None,
    output_schema: Optional[OutputSchema] = None,
) -> ValidatorSet:
    """For the runner: compiled validators of a loaded definition."""
    eng = engine or get_default_engine()
    return ValidatorSet.compile(
        validators_from_definition(definition),
        output_schema or output_schema_of(definition),
        eng,
        known_rule_ids=known_rule_ids,
        known_tables=known_tables,
    )
