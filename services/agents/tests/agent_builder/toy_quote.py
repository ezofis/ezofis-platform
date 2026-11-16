"""The toy agent used by the end-to-end validator tests (in-memory and PostgreSQL)."""
from __future__ import annotations

import copy
from typing import Any, Optional

from app.agent_builder.runner import tool_turn

INPUTS = {"ticket": {"subject": "Quote", "body": "Two C1 and three C2 please."}}

# money in lookup tables is integer cents
PRICE_BOOK_A = [{"code": "C1", "price_cents": 12500}, {"code": "C2", "price_cents": 4000}]
PRICE_BOOK_B = [{"code": "C1", "price_cents": 11000}, {"code": "C2", "price_cents": 4000}]  # another tenant's prices

TOY: dict[str, Any] = {
    "agent": "toy-quote",
    "instructions": "Quote the requested items using the price book.",
    "tools": ["submit_output", "lookup"],
    "resources": [{"name": "price_book", "kind": "table"}],
    "model": {"source": "tenant_default", "params": {"temperature": 0, "max_tool_rounds": 3, "timeout_s": 5}},
    "output": {
        "json_schema": {
            "type": "object",
            "properties": {
                "summary": {"type": "string"},
                "decision": {"type": "string", "enum": ["ok", "needs_review"]},
                "lines": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {"code": {"type": "string"}, "qty": {"type": "integer"}, "unit_price": {"type": "number"}},
                        "required": ["code", "qty", "unit_price"],
                    },
                },
                "line_count": {"type": "integer"},
                "subtotal_cents": {"type": "integer"},
                "rule_ids": {"type": "array", "items": {"type": "string"}},
                # filled by the platform after validation: subtotal + 13 % tax, half up
                "total_cents": {"type": "integer", "computed": "subtotal_cents + round2_div(subtotal_cents * 13, 100)"},
            },
            "required": ["summary", "decision", "lines", "line_count", "subtotal_cents"],
        },
        "routing": {"field": "decision", "map": {"ok": "DONE", "needs_review": "NEEDS_REVIEW"}},
    },
    "validators": [
        {"id": "V-PRICE", "applies_to": "lines",
         "expect": 'lines.all(l, money(l.unit_price) == lookup("price_book", l.code).price_cents)',
         "message": "unit_price must match the price book for each line"},
        {"id": "V-COUNT", "applies_to": "line_count", "expect": "line_count == count(lines)", "message": "line_count must equal the number of lines"},
        {"id": "V-SUBTOTAL", "applies_to": "subtotal_cents", "expect": 'subtotal_cents == sum_by(lines, "qty", "unit_price")',
         "message": "subtotal_cents must equal the sum of qty * unit_price in cents"},
    ],
    "on_failure": {"max_repairs": 2, "outcome": "needs_review", "reason": "validator_errors"},
}

GOOD_OUTPUT: dict[str, Any] = {
    "summary": "Two C1 and three C2.",
    "decision": "ok",
    "lines": [{"code": "C1", "qty": 2, "unit_price": 125.0}, {"code": "C2", "qty": 3, "unit_price": 40.0}],
    "line_count": 2,
    "subtotal_cents": 2 * 12500 + 3 * 4000,
}

WRONG_PRICE_OUTPUT = copy.deepcopy(GOOD_OUTPUT)
WRONG_PRICE_OUTPUT["lines"][1]["unit_price"] = 45.0
WRONG_PRICE_OUTPUT["subtotal_cents"] = 2 * 12500 + 3 * 4500  # consistent with its own (wrong) price: only V-PRICE fails


def toy_definition(*, max_repairs: Optional[int] = None, extra_validators: Optional[list[dict]] = None) -> dict[str, Any]:
    d = copy.deepcopy(TOY)
    if max_repairs is not None:
        d["on_failure"]["max_repairs"] = max_repairs
    d["validators"] += copy.deepcopy(extra_validators or [])
    return d


def submit_fn(output: dict[str, Any], **kw: Any) -> dict[str, Any]:
    return tool_turn(("submit_output", {"output": copy.deepcopy(output)}), **kw)
