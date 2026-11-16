# FTL Quote (built-in agent, directory form)

Phase 3 of the generic Agent Builder. The platform code is generic; everything FTL specific is in this folder and in the agent's data.

```
agent.yaml               settings, tools, resources, routing, display
instructions.md          instructions (derived from the legacy skills/ftl_quote_estimator/SKILL.md)
output.schema.json       the frozen output contract (copy: contracts/agent-builder/quote/output.schema.json; a test keeps them equal)
skills/                  always-on and on-demand skills (one file each)
rules/                   worked examples (mode: example)
validators/<group>.yaml  one file per validator group, so later packages never share a file
```

Loader: `../directory.py`; `builtin_definition("ftl-quote")` and `builtin_definition_text("ftl-quote")` (YAML for `import_definition`).

## Validator groups
Written: `structure`, `price-book` (code known, priced, price equal, not a HOLD/DO NOT AUTO-ADD/REPLACEMENT ONLY row, category), `no-discount`, `freight-v1`, `freight-zone` (ship-to against `ftl-freight`), `arithmetic`, `clutch-v1`, `safeties`, `alignment-holds`, and small starters for later packages: `door-package` (restriction per operator, one tool, 2C/2T panels held while I-004 is open), `governors-guides` (tension per governor, guides in 4s), `customer-fields` (no TBD).
Still to write: P3-V2 detector count per opening, adaptor vs universal door per opening, default adaptor hold, openings schedule vs quantities; P3-V3 governor count = car count, OL100 scope gate, guides only when called for; P3-V4 payment terms, remarks rules, excluded categories in remarks; P3-VAR Quote 2/3 diff checks.

## Data contract (from P3-DATA)
Tables `ftl-price-book` (key `code`; aliases resolve; `price_cad_cents`, `category`, `automation_status`; no price = no `price_cad_cents`), `ftl-freight` (key `place`, `rate_cad_cents`), `ftl-recommendations`; rule books `ftl-overrides`, `ftl-rulebook`. Open conflicts (I-004 2C/2T panel unit, I-006 OL100, I-007, I-008, I-010) are holds. `SRC-001` is in no rule book: never cited.

## Computed fields
Nested `computed` (eng PR): `line_total`, `freight`, `subtotal`, `hst`, `total` per variant, `quote_1_total` and `release_status` at the top. `line_no` is `index + 1` (1-based row in its quote; written to the form's # column). `hst` and `total` read `item.subtotal` / `item.freight`: the engine orders computed fields by dependency, not key order (JSONB does not keep key order); a test shuffles the key order to keep that true.

## Parity with the hard-coded agent (track 2)
Priced with review flags: an unconfirmed detail is a priced line with `needs_engineering_review` + `note` (skill `flag-dont-hold`); a line is a HOLD only when the price book has no code/price/HOLD status or the rule book says hold (safeties, OL100, 2C/2T panels while I-004 is open, governors/guides not called for). New output fields (additive): per line `needs_engineering_review`, `note`, `trace.why`, `trace.quantity_source`; top level `assumptions[]`, `release_reasons[]` (computed), `compare[]` (variants 2 and 3: `total_delta` computed, `added`, `removed`, `changed`, `summary`). `release_status` is REVIEW when any Quote 1 line is flagged. Quote 2 = Quote 1 + approved branches only (`validators/variants.yaml`); `validators/compare.yaml` keeps the Compare card consistent with the lines.
