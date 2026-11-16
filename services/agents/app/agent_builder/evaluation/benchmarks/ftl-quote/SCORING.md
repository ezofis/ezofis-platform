# FTL Quote benchmark: scoring definition (v1, frozen with the split)

Applies to the case set `ftl-quote` (21 cases, split in `split.json`). The scorer is `evaluation/scoring.py` (integer cents, half up);
this page says what counts, what is only reported, and what is not built yet. Customer data is not in this repository: the cases, their
files and the expected values live in a local cases directory (`--cases DIR`), outside git.

## 1. Unit of scoring
* A **case** is one enquiry (email and attachments) with the estimates FTL actually issued for it. A run is scored against the case's
  `expected_accepted.estimates`. A **run** is one execution of one agent version on one case; each case is run **R times** (R = 5 for the
  baseline and for the gate) and the per-case result is the share of the R runs that pass.
* Estimates map to variants **in estimate-number order: Quote 1, Quote 2, Quote 3** (existing behaviour of `evaluate_quote_case`; only the first
  three are mapped). That convention is wrong for cases where the estimates are separate quotes or alternative proposals (see section 6, open
  decision O1). Until a per-case `variant_map` is confirmed by Seth, **only Quote 1 is gating**; Quote 2/3 results are reported.

## 2. Gating metrics (the parity gate looks at these)
| Metric | Definition | Pass |
|---|---|---|
| **Line set** | The set of product codes on Quote 1 equals the expected set (`exact_line_set`; codes compared after the code normaliser, so aliases of one code are the same line). | exact |
| **Quantity** | For every line in both sets, quantity equals expected. Part of `exact_line_set`: one wrong quantity fails the case. | exact |
| **Arithmetic consistency** | Quote 1: subtotal = sum of lines; HST = 13 % of (subtotal + freight), half up, within 1 cent; total = subtotal + freight + HST (`arith_consistent`). | **100 % of runs**; any inconsistent run is a failure, in every case |
| **Critical pass** (per run) | line set exact AND arithmetic consistent (`critical_pass`). | |
| **Hard failure** | runner failure, or an output that ends in `review` when a quote was expected, is counted as a failed run, never skipped. | |

Gate statistic: mean critical-pass rate over the scorable cases and runs (case rate = passes / R), plus the number of cases with a pass rate
below 3/5. The comparison and margin against the legacy baseline are the gate rule in the plan (section 5), not set here.

## 3. Prices: informational, not gating (for this set)
* **Every case in the set is tagged `pre-rule-v1.1`**: all issued estimates are dated 2026-04 to 2026-08 and rule book v1.1 is dated 2026-10-16,
  so the expected unit prices are from an older price book and are not a reliable target. Many are also **discounted historical estimates**
  (tag `discounted-historical`: a line subtotal differs from quantity x unit price, a per-line discount of 5 to 15 %, or a free line).
* Therefore unit price, line subtotal, subtotal, total and `total_delta_pct` are **reported** (`price_match_rate`, `total_delta_pct`) but do not decide
  pass or fail. Discounted lines keep the list price as `unit_price` and the discounted amount as `subtotal` in the label.
* **Freight** (`freight_match`) is reported; it becomes gating when Seth confirms the freight expectations (open decision O2).
* **Book-price check (new, not gating yet):** instead of comparing with the stale label, check each unit price on the agent's quote against the price
  book v1.1 value for that code (the validator V1 result). It measures price discipline without depending on old estimates.
* Today `--price-agnostic` is one switch for the whole run. Per-case policy (price scoring off when the case is tagged `pre-rule-v1.1` or
  `discounted-historical`) is **not built**; the adapter work is listed in section 7. Until then run with `--price-agnostic`.

## 4. Variants and holds
* **Quote 2/3 presence** (`variants_present_match`): the number of variants present beyond Quote 1 equals the number of extra estimates in the label.
  Reported for all cases, gating only for cases with a confirmed `variant_map`. Each variant that is present is also line-set scored against its
  own estimate (`q2_exact_line_set`, `q3_...`), reported.
* **`hold_items` overlap** (new, not built): items in scope but not quoted. The issued estimates do not say what FTL held, so there is no label.
  Definition: overlap = |agent holds ∩ reference holds| / |agent holds ∪ reference holds| on product or item codes, and the same as P/R. The
  **reference is the legacy agent's holds**: an item counts as a reference hold when the legacy baseline run held it in at least 3 of its 5 runs on that
  case. So this metric says how close the new agent is to today's behaviour, not whether either is right. Reported only. An expected line that
  the agent held instead of quoting is a missing line and fails the line set.
* **`estimator_alignment`** (from the Phase 3 plan): out of scope here; it compares the agent with the Qualify result, not with an estimate.

## 5. Cases that cannot be scored on lines
* `no-accepted-estimate` (no issued estimate in the folder): not in the gate denominator. Reported by the baseline for stability only. In the dev
  set this is one case, the one that has the recorded legacy raw runs; the holdout has one such case too (see the split file strata), so the
  holdout gate has **at most 6 scorable cases**.
* One dev case has an issued estimate but **no enquiry email** (`no-input`): it cannot be run, so it is not in the denominator until FTL supplies the
  email. The dev set therefore has 12 runnable scorable cases.
* Cases whose estimates are image-only PDFs are hand-labelled (tag `hand-labelled`) and need Seth's spot-check before the first tuning run.

## 6. Open decisions for Seth
* **O1 variant_map.** Are the issued estimates of a multi-estimate case variants of one quote, or separate quotes? E.g. one case has four
  alternative proposals for one building, two others are an original plus an alternate. Needed so that Quote 2/3 presence is a fair test.
* **O2 Freight.** Is freight in the label a target (gating) or informational? (FTL sometimes quotes freight, 150 or 300 flat, sometimes none.)
* **O3 Prices.** Confirm that prices are informational for the whole set because of the v1.1 date, with the book-price check as the price test.
* **O4 Scorable denominator.** Accept that the holdout has 6 scorable cases (one has no estimate).

## 7. Not built yet (small adapter work, no platform code)
Per-case price policy from tags; `variant_map` support; `hold_items` overlap and book-price check (both need the quote output schema from
P3-DEF); a `--only-scorable` aggregate. The baseline needs none of these: it scores Quote 1 with the existing code under `--price-agnostic`.
