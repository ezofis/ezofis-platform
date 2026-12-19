# Validator engine (Agent Builder, WP5)

Output checks written in [CEL](https://github.com/google/cel-spec) by tenants and EZOFIS staff, evaluated by the platform over an agent's output. Library: Google `cel-expr-python==0.1.4` (pinned in `requirements.txt`). The engine is behind an interface so the library can be swapped.

```
results.py       ValidatorResult, ValidationReport, ExpressionIssue, ValidatorIssue, RuleTestResult  (stable; no CEL import)
engine.py        ExpressionEngine, EvalContext, EvalResult, EngineLimits, errors                      (interface; no CEL import)
cel_engine.py    CelExpressionEngine (the cel-expr-python implementation)
functions.py     platform functions: money round2 round2_div sum_by count lookup has_rule
schema_info.py   OutputSchema: JSON Schema -> expression variables
model.py         ValidatorDef + loading from a definition
static_checks.py publish-time checks (syntax, types, unknown fields, unknown rule ids / tables)
runner.py        ValidatorSet: compile once, run on many outputs
computed.py      `computed: <expr>` fields
tester.py        rule tester (one validator against one stored output)
integration.py   hooks for the definition loader / publish and the runner
```

## For the runner

The runner is wired through `adapter.py` (`cel_validator_factory()`, `publish_check`); see `../README.md`. The lower-level API:

```python
from app.agent_builder.validators.integration import compile_definition_validators, get_default_engine
from app.agent_builder.validators.engine import EvalContext
from app.agent_builder.validators.computed import compute_fields

vset = compile_definition_validators(definition, known_rule_ids=ids)          # once per version
ctx = EvalContext(tenant_id=t, lookup_tables={"price_book": {"C1": 125000}}, rule_ids=ids)   # per run: THIS tenant's data
computed = compute_fields(vset.schema, output, vset.engine, ctx)             # platform-computed fields
report = vset.run(computed.output, ctx)                                      # -> ValidationReport
report.ok            # False if any severity=error validator failed or errored
report.feedback()    # [{rule_id, path, message}] for the repair round
report.to_dict()     # for run_step trace
```

`lookup_tables` may also be a callable `(table, key) -> value` raising `KeyError` for a missing row (it must be synchronous: prefetch rows if they live in the DB). Money in lookup tables is **integer cents**.

## Publish time

`check_definition_validators(definition, known_rule_ids=..., known_tables=...)` returns `DefinitionIssue`s with paths such as `validators[1].expect`; `ensure_definition_validators_valid(...)` raises `DefinitionError`. It reports: syntax and type errors with line/column, unknown variables/functions, unknown output fields (with "did you mean"), unknown rule ids (`has_rule("X")` literals and `rule_id`), unknown tables (`lookup("T", ...)` literals), non-boolean `when`/`expect`, over-long expressions, and invalid `computed` expressions.

## Writing validators

Variables: `output` (whole output) and each top-level output property by name (`freight`, `output.freight`). A property absent from an output is `null` as a bare name, and an error as `output.name`.

- `when` (optional guard): false means the rule is skipped. `expect` must be true to pass.
- A validator **passes only when `expect` is the boolean `true`**. A runtime error (missing field, wrong types, limit hit) or a non-boolean result is **errored**, which blocks like a failure (severity `error`); never a pass.
- `severity: warn` is recorded and shown, never blocks.
- `applies_to`: informational output path for results; `rule_id`: rule-book id shown in feedback (defaults to the validator `id`).
- Money: `money(x)` converts dollars (int or double) to integer cents, half up, exactly (`money(0.285) == 29`). Compare cents, never doubles. `round2_div(a, b)` is half-up integer division, e.g. HST: `money(hst) == round2_div(money(subtotal) * 13, 100)`.
- `sum_by(list, "qty", "price")` = integer cents of `qty * money(price)`; `sum_by(list, "f")` = numeric sum (double); `count(list)`; `lookup("table", key)`; `clip(text, n)` (cut to n characters, ends in `...` when cut; meant for display strings in `computed`), `same_text(a, b)` (equal ignoring case, leading/trailing and repeated spaces; false when either is empty), `has_rule(output, "RT-014")` (true only when the output cites that id in a `rule_ids` list or a `warnings[].rule` field, at any depth; the same string in any other field does not count). Built-ins: `size`, `in`, `all/exists/filter/map`, `matches`, `has`.
- Dates: `iso_date(text, "DMY")` turns a printed date into `YYYY-MM-DD` (`''` when it is not a real date): `2026-12-05`, `05-Dec-26`, `December 5, 2026` and numeric dates; a numeric date with both parts <= 12 is read in the given order (`"DMY"` or `"MDY"`), a part over 12 decides by itself, `26` is 2026. `date_order(list, "DMY")` gives the order the list's numeric dates show (a part over 12), else the default. `add_days("2026-12-05", 31)` adds days to a `YYYY-MM-DD` date (`''` for anything else).
- `has_number(entry, n)`: some value of the entry, or of a row of one of its lists, is the number n; text such as "1,000.00" counts. Use it to
  check that a quantity was copied from a master.
- Company names: `name_similarity(a, b)` is 0..1, how alike two names are by letter pairs, ignoring case, spaces, punctuation and
  Ltd/Inc/LLC/The ("APEXINDUSTRIAL COMPONENTSLTD" = "Apex Industrial Components Ltd." = 1). A different first word caps it at 0.5;
  an empty name gives 0.
- JSON numbers: `375` and `375.0` both match `in [0, 375, 450]`. Do not mix int and double in arithmetic (`1 / 2.0` is a type error in CEL); wrap with `money()`.

## Limits

| Limit | Value | Set by |
|---|---|---|
| Expression length | 2,000 chars | ours (`EngineLimits`) |
| Wall clock per output | 0.5 s (checked inside platform functions and after evaluation) | ours |
| Codepoints / nesting / iteration steps | 100,000 / 32 / 10,000 per evaluation | the library (0.1.4 does not expose these to Python) |

10,000 steps means one comprehension over at most 9,999 items, or two nested over at most 99 each; a cubic comprehension is stopped at once. Native CEL work cannot be interrupted by our wall clock, but the step budget bounds it (sub-millisecond).

## Known library behaviour handled here

- Runtime problems are error *values*, not exceptions; budget overruns raise `RuntimeError`; both become `EvalResult.error` (`code`: `missing_field`, `type`, `budget`, `timeout`, `runtime`).
- A DYN overload does not accept doubles, so each function has one overload per type.
- Library errors can echo data (out-of-range integers); integers beyond int64 are converted to doubles first and messages are cleaned to one short line.

## Tests

`tests/agent_builder/test_validators_engine.py` (conformance of the five spike validators, strictness, messages, numbers, tenant isolation, limits, 1,000-output timing marked `slow`) and `test_validators_static.py` (static checks, definition integration, computed fields, rule tester). No database or network.
