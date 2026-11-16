# Evaluation runner (Phase 1, WP9)

Runs a generic agent VERSION over a set of cases R times, scores every run, stores `eval_run` / `eval_result` rows (with the full
run reference) and writes `report.json` / `report.md`. It also scores the recorded outputs of today's agent (baseline, no model call)
and compares two reports. Case data and customer files are **never** in the repository: `--cases DIR` points at a local directory.

```
scoring.py    pure scorers (qualifier; quote per variant, integer cents), aggregates, per-tag, run-to-run variation
cases.py      loader for DIR/qualifier/*.json and DIR/quote/*.json (split defaults to dev)
harvest.py    builds a cases directory from the FTL folders (pdftotext estimate parser, discounts, needs_ocr); stratified dev/holdout
dev_inputs.py DEV-ONLY stand-in for Document Preparation: eml/pdf/docx/text -> prepared documents. No OCR; unreadable files are listed
rows.py       one scored run; score_outcome()
runner.py     EvalRunner: repeats, bounded concurrency, token caps, failure isolation, holdout protection, token estimate
baseline.py   recorded raw runs vs accepted labels
report.py     report.json/md, compare
fakes.py      scripted model for offline runs (--fake-script)
```

## Commands (run in `services/agents`)

```bash
python -m app.agent_builder.evaluation estimate --cases DIR --definition agent.yaml --repeats 3
python -m app.agent_builder.evaluation run --cases DIR --definition agent.yaml --tenant T --database-url $URL \
    --preset <model preset> --repeats 3 --seed 42 --max-tokens 30000000 --yes --out ./eval-out/run1
python -m app.agent_builder.evaluation baseline --cases DIR --out ./eval-out/baseline
python -m app.agent_builder.evaluation compare ./eval-out/baseline/report.json ./eval-out/run1/report.json --out ./eval-out/cmp
python -m app.agent_builder.evaluation report --from report.json     # or --eval-run ID --tenant T --database-url $URL
python -m app.agent_builder.evaluation.harvest FTL_ROOT DIR --holdout-fraction 0.3 --seed 42   # --reassign to recompute
```

* `run` prints a token ESTIMATE first (low / typical / high, design 17.5) and needs `--yes` when not on a terminal. `--dry-run` stops there.
* Caps: `--max-tokens` (whole evaluation, default 30M; no new run starts once reached, the rest is reported as skipped) and
  `--max-tokens-per-run` (applied as the run's `token_budget`; an overrun ends that run as `review`).
* Model: `--preset` picks the model (record is `model_ref` on every run). Temperature/seed overrides (`--temperature`, `--seed`,
  `--vary-seed`) apply to the evaluation only; the stored version is untouched and the values are recorded in the run.
* Holdout ("open once"): the default split is `dev`. `--split holdout` or `--split all` with holdout cases needs `--allow-holdout`;
  every open is recorded in `eval_run.summary` (`holdout_open`); opening the same case set again needs `--reopen-holdout`.
* Offline run without a model: `--fake-script FILE` = `{"<case_id>": [scripted turns]}`.
* `harvest` assigns dev/holdout stratified by kind, label and tags, records it in `manifest.json` (`splits`) and never changes an existing
  assignment unless `--reassign`.
* Mode `node` only (the agent alone on prepared inputs); `chain` is Phase 2.

## Metrics and failure classes
Critical pass = qualifier decision match; quote exact line set AND arithmetic consistent. Also: hard reversals (qualify vs
disqualify), needs-review rate, project type, matched items P/R/F1 (token-overlap matching), excluded recall, quote line P/R/F1,
quantity/price/freight match, total delta, Quote 2/3 presence, tokens, latency, run-to-run variation. `--price-agnostic` skips prices
and totals (older estimates include discounts). Failure classes: runner_failure, review_outcome, wrong_decision, hard_reversal,
missing_item, extra_item, wrong_quantity, wrong_price, freight_mismatch, arithmetic, missing_variant.

## Limits
Dev inputs are text layers only (scanned PDFs are reported `needs_ocr`); accepted quote estimates of image-only PDFs need the platform OCR
agent first; recorded raw runs come from changing code versions (a rough floor).

Tests: `tests/agent_builder/test_eval_*.py` (golden files in `tests/agent_builder/golden/`, `UPDATE_GOLDEN=1` to refresh after review).
