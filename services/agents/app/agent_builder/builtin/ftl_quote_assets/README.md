# ftl-quote data assets

Generated, do not edit by hand: `python -m app.agent_builder.builtin.ftl_quote_assets_build` (`--check` fails when stale; a test does the same).
Source: the legacy JSON in `app/ftl/quote_estimator/data` (rule book v1.1 of 2026-10-16, inFlow snapshot 2026-10-16, September price book REV. 09.2026).
Imported by `python -m app.agent_builder.builtin.ftl_quote_import` (no embeddings).

| File | Table / resource | Key | Rows |
|---|---|---|---|
| `ftl-quote-price-book.csv` | `ftl-price-book` | `code` (+ alias keys from `aliases`) | 104 |
| `ftl-inflow.csv` | `ftl-inflow` (reference, not quotable) | `product_name` (+ `sku`) | 146 |
| `ftl-freight.csv` | `ftl-freight` | `place` | 75 |
| `ftl-recommendations.csv` | `ftl-recommendations` | `key` | 3 |
| `ftl-rulebook/*.csv` | rule book `ftl-rulebook` | sheet id columns | 238 |
| `ftl-overrides/*.csv` | rule book `ftl-overrides` (wins over the rule book) | | 5 |
| `ftl-training-cases.json` | test cases T-001..T-016 | | 16 |

Price authority: inFlow snapshot, then the September price book, then the Stage 2 product master. FTL customer pricing data: this is the same data
that is already in the repository under `app/ftl/quote_estimator/data`.
