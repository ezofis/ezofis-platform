"""Validator engine (CEL) for the Agent Builder. See README.md for the interface.

``results`` and ``engine`` do not import the CEL library; import ``cel_engine`` or
call ``get_default_engine()`` to get the Google ``cel-expr-python`` implementation.
"""
from app.agent_builder.validators.engine import (
    EngineLimits,
    EvalContext,
    EvalFailure,
    EvalResult,
    ExpressionCompileError,
    ExpressionEngine,
    ExpressionSchema,
)
from app.agent_builder.validators.model import ValidatorDef, validators_from_definition
from app.agent_builder.validators.results import (
    ExpressionIssue,
    RuleTestResult,
    ValidationReport,
    ValidatorIssue,
    ValidatorResult,
)

__all__ = [
    "EngineLimits",
    "EvalContext",
    "EvalFailure",
    "EvalResult",
    "ExpressionCompileError",
    "ExpressionEngine",
    "ExpressionIssue",
    "ExpressionSchema",
    "RuleTestResult",
    "ValidationReport",
    "ValidatorDef",
    "ValidatorIssue",
    "ValidatorResult",
    "validators_from_definition",
]
