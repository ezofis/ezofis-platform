# Baseline run plan: today's hard-coded quote agent on nonprod (PLAN ONLY, nothing has been run)

Updated 2026-11-15 for the product owner's decisions (two references; excluded cases).

Purpose: measure the legacy Quote agent on the frozen set with the same scorer and the same R as the new agent, so the parity gate compares
like with like (recorded `quotes.json` rows are from changing code versions and are only a floor).

## What runs
* Agent: the legacy `FtlQuoteEstimatorAgent` on the **nonprod agents service**, `POST /api/ftl/quote` (multipart: the case's `.eml` as `file`;
  optional `qualifier_result` as the ticket flow passes it). Alternative: through the legacy Quote node of the "RFQ Process (generic)" clone.
  Which path, and who types the login, is Seth's call (nonprod access is not available to this work stream).
* Cases and repeats: **12 runnable and scorable dev cases x R = 5 = 60 runs**. The two dev cases marked `excluded` in `split.json` (no issued estimate PDF; no enquiry email) are not run and are out of every count. The **7 holdout cases are not run now**. A legacy run on a holdout input does not show the expected values, but the holdout is
  opened only on Seth's explicit command, and the legacy holdout baseline (7 x 5 = 35 runs) is run in the same session as the gate.
* Temperature and model: the service default (no override). Record the model, the agent code version and the rule-book/price-book version in the
  report. Vary nothing between repeats; run-to-run variation is part of what is measured.
* Scoring: `python -m app.agent_builder.evaluation baseline` style scoring of the new run files with `--price-agnostic` (section 3 of `SCORING.md`);
  Quote 1 line set, quantities, arithmetic gating; everything else reported. Hold items recorded for the later `hold_items` reference
  (majority of 5 runs).

## Token estimate (measured input: the 104 recorded legacy runs that report tokens)
| Statistic of one run | Tokens |
|---|---|
| minimum / median / mean / 90th percentile / maximum | 32.5k / 64.0k / 70.9k / 90.5k / 233.9k |

| Scenario | Calculation | Tokens |
|---|---|---|
| Low (every run at the minimum) | 60 x 32.5k | 1.9M |
| **Expected (mean)** | 60 x 70.9k | **4.3M** |
| High (90th percentile each) | 60 x 90.5k | 5.4M |
| Hard ceiling (every run at the maximum) | 60 x 233.9k | 14.0M |
| Holdout legacy baseline, at the gate only | 35 x 70.9k | 2.5M (1.1M to 3.2M) |

Time: about 33 s per run measured once; with 4 in parallel about 10 minutes for the 60 runs. No money figure: the per-token price of the nonprod
model is not known here. Set a **run cap** of 8M tokens for the whole baseline and stop at the cap.

## Before running
1. Seth confirms the dev expected values (spot-check list in the notes folder), so the scorer is not run against unchecked labels.
2. Side effects to accept or avoid: the legacy endpoint stores a record in its quotes store and may advance the local estimate counter
   (`next_estimate_number`); on nonprod that is harmless but should be noted so estimate numbers in the report are not read as real.
   Use a throw-away tenant or the test tenant, never `cloud.ezofis.com` (write endpoints are forbidden there).
3. Make sure the attachments of each case are sent with the email (the image-only estimate PDFs are not inputs; they are labels).
4. Run order: one smoke run of one case (about 70k) first; then the 60.

## After
Write the baseline report (per case pass rate, run-to-run variation, hold items, token and latency distribution) next to the case set, record its
hash in the notes, and refresh the dev label hashes only if labels changed after review (`split refresh-labels`).

## The baseline outputs are the second reference (parity)
FTL is comfortable with what the hard-coded workflow produces, so its output on the same RFQs is a reference next to the issued-estimate labels
(`SCORING.md` sections 2 and 5). Therefore:
* **Keep every run's full output** (all 60, not just a summary): quote result per variant, hold items, totals, freight, tokens, latency, model, agent code
  version, price/rule-book version. Store them in the local cases directory as `parity/<case_id>/run-<n>.json` (outside git; customer data), and record a
  sha256 of the set in the baseline report.
* Derive per case the **reference line set, quantities and totals** (majority over the 5 runs, with the spread kept) and the **reference holds** (a hold in at least 3 of 5 runs).
* The new agent is scored against this reference with the parity metrics, in addition to the label metrics.
* The holdout counterpart (7 cases, 35 runs, about 2.5M tokens) is produced only in the gate session, after the owner's explicit command; the sealed holdout
  is opened once.

## Model
Luna (gpt-6-luna) is the gate model. FTL's later model (GPT-5.4 nano, after 2026-12-11) is not validated; a short re-check on nano is a later option.
