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

## Validator groups (V1, this package)
`structure`, `price-book`, `no-discount`, `freight-v1`, `arithmetic`, `clutch-v1`, `safeties`, `alignment-holds`. Later packages add files, never edit these:
P3-V2 `door-package.yaml`, P3-V3 `governors-guides.yaml`, P3-V4 `freight-release.yaml`, P3-VAR `variants.yaml`.

## What needs the eng PR (P3-ENG)
- `validators/price-book.yaml` (Q1-CODE-KNOWN, Q1-PRICE) uses CEL `has_row(table, key)`. Until it merges, the publish check rejects the unknown function. The test shims it with `lookup` so both validators are exercised now.
- `output.schema.json`: the per-variant and per-line `computed` expressions (`line_total`, `subtotal`, `hst`, `total`) use the plan's nested-computed syntax (the array item or object is `item`; money in cents). Until nested computed exists they are ignored and the model's own values are checked by `validators/arithmetic.yaml` (same arithmetic), so behaviour is correct either way. The top-level computed fields (`quote_1_total`, `release_status`) work today.
- `tools`: add `lookup_many` and `search_table` to `agent.yaml` when they are built-in tools. Today the model finds a candidate with `search_memory` (keyword) and confirms every code with `lookup`.

## What needs P3-DATA
Tables `ftl-price-book` (the row must keep a `price_cad` column, so the import adds `price_cad_cents`; old codes as aliases), `ftl-freight`, `ftl-recommendations`, and the two rule books (same as Qualify).
