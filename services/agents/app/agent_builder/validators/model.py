"""Validator definition model and loading from an agent definition.

``ValidatorDef`` is a plain frozen dataclass (no pydantic) so the engine stays
light. ``validators_from_definition`` accepts the foundation's pydantic
``Validator`` objects, dicts, or ``ValidatorDef`` itself.

``applies_to`` is informational: the output path the rule is about (for example
``freight`` or ``lines``). It becomes ``path`` in results and repair feedback.
``rule_id`` is the rule-book id the rule enforces (for example ``QUAL-5``); it
defaults to the validator ``id``.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable, Literal, Mapping, Optional

Severity = Literal["error", "warn"]


@dataclass(frozen=True)
class ValidatorDef:
    id: str
    expect: str
    severity: Severity = "error"
    when: Optional[str] = None
    message: str = ""
    applies_to: Optional[str] = None
    rule_id: Optional[str] = None

    @property
    def effective_rule_id(self) -> str:
        return self.rule_id or self.id


def _get(src: Any, name: str, default: Any = None) -> Any:
    if isinstance(src, Mapping):
        return src.get(name, default)
    return getattr(src, name, default)


def validator_from_any(src: Any) -> ValidatorDef:
    if isinstance(src, ValidatorDef):
        return src
    sev = _get(src, "severity", "error") or "error"
    if sev not in ("error", "warn"):
        raise ValueError(f"validator severity must be 'error' or 'warn', not {sev!r}")
    vid, expect = _get(src, "id"), _get(src, "expect")
    if not vid or not expect:
        raise ValueError("a validator needs an 'id' and an 'expect' expression")
    return ValidatorDef(
        id=str(vid),
        expect=str(expect),
        severity=sev,
        when=_get(src, "when") or None,
        message=_get(src, "message") or "",
        applies_to=_get(src, "applies_to") or None,
        rule_id=_get(src, "rule_id") or None,
    )


def validators_from_definition(definition: Any) -> list[ValidatorDef]:
    """From an ``AgentDefinition`` (or dict with a ``validators`` list)."""
    return [validator_from_any(v) for v in (_get(definition, "validators", []) or [])]


def validators_from_iterable(items: Iterable[Any]) -> list[ValidatorDef]:
    return [validator_from_any(v) for v in items]
