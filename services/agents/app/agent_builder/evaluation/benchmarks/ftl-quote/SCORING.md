# FTL Quote benchmark: scoring definition (v2, 2026-11-15; decisions of the product owner applied)

Applies to the case set `ftl-quote` (21 cases, split in `split.json`). The scorer is `evaluation/scoring.py` (integer cents, half up); this page says
what counts, what is only reported, and what is not built yet. Customer data is not in this repository: cases, files and expected values live in a
local cases directory (`--cases DIR`).

## 1. Cases, exclusions, counts
* The split is frozen and unchanged (14 dev / 7 holdout, hash in `split.json`). **Two dev cases are excluded** (field `excluded` in `split.json`, outside
  the hash; they stay in the manifest and the case files): one has an issued estimate but no enquiry email (no input to run); one has no issued estimate PDF.
  Excluded cases are out of scoring, out of the baseline and out of every gate count.
* **Scored set: dev 12 cases, holdout 7 cases of which 6 are scorable** (one holdout case has no issued estimate; it stays in the holdout but is not in
  the gate denominator). No extra RFQs exist, so the smaller holdout is accepted.
* Runs: each case R times (R = 5 for the baseline and the gate); per-case result = share of runs that pass.

## 2. Two references, scored side by side
| Reference | What it is | Used for |
|---|---|---|
| **A. Issued estimates** (`expected_accepted`) | What FTL issued for the enquiry (hand-labelled or read from the PDF). | line set, quantities; prices only where consistent with v1.1 (section 4) |
| **B. Hard-coded agent** (`parity`) | The legacy quote agent's output on the same RFQ, from the baseline run (R = 5), kept per case as the reference. FTL is comfortable with what it produces. | parity of line set, quantities, holds, totals (section 5) |

Where A and B disagree, both are reported; neither silently wins. A pass on the gate needs the gating metrics in section 3 against A, and the parity
metrics in section 5 are reported next to them (the gate rule that combines them is the plan's gate section, not set here).

## 3. Gating metrics (reference A)
| Metric | Definition | Pass |
|---|---|---|
| **Line set** | The product codes on Quote 1 equal the expected set (`exact_line_set`, codes after the normaliser). | exact |
| **Quantity** | Every line in both sets has the expected quantity (part of `exact_line_set`). | exact |
| **Arithmetic consistency** | Subtotal = sum of lines; HST = 13 % of (subtotal + freight), half up, within 1 cent; total = subtotal + freight + HST. | **100 % of runs** |
| **Price vs rule book v1.1** | Each unit price on the quote equals the v1.1 price book price for that code (section 4). | exact, every priced line |
| **Freight vs rule** | Freight equals the controlled-freight rule result for the quoted items (section 4). | exact |
| **Critical pass** (per run) | line set exact AND arithmetic consistent AND price-vs-v1.1 AND freight-vs-rule. | |
A runner failure, or a `review` outcome when a quote was expected, counts as a failed run. Discounted historical estimates (tag `discounted-historical`)
and all estimates stay on **line set and quantities only against the issued label**; their prices and totals are never compared with the old estimate.

## 4. Prices and freight are derived values
* **Prices.** Rule book v1.1 (2026-10-16) is the price authority. All issued estimates pre-date it (tag `pre-rule-v1.1`), so equality with an old estimate
  total is not the test. **The pass criterion for price is agreement with the v1.1 price book for each quoted code** (the validator V1 result, recomputed
  by the scorer from the price book). In addition, where an issued estimate is consistent with v1.1 for a line (same unit price, no discount), the label
  price is also checked; a mismatch between label and v1.1 is reported as `label_stale`, not as an agent failure. `total_delta_pct` against old estimates is
  reported only.
* **Freight.** Freight is a form field calculated from the quoted items under the controlled-freight rules of the rule book. It is scored as a **derived
  value**: the scorer computes the rule-book result for the items the agent quoted and compares (`freight_vs_rule`); it is not compared with the label's
  freight as an independent target (the label freight is reported for information).
* Both need a scorer adapter (section 8). Until it exists, run the existing scorer with `--price-agnostic` for line set, quantity and arithmetic only.

## 5. Parity with the hard-coded agent (reference B)
From the baseline run outputs of the same case (kept, see `BASELINE_PLAN.md`): line-set P/R and exact match (`parity_line_set`), quantity match,
Quote 2/3 presence, total delta in cents and per cent, and **hold items overlap** = |agent holds ∩ reference holds| / |union|, with a hold in the reference when the
legacy agent held it in at least 3 of its 5 runs on that case. These show how close the new agent is to today's behaviour. They are reported with the same
weight as the issued-estimate metrics; a difference is classified (instruction, data, rule, validator, label) before it is called a failure.
Run-to-run spread of the legacy agent itself is reported so that parity is not demanded more tightly than the legacy agent repeats itself.

## 6. Variants: one quote or separate quotes
* **Rule:** the estimates of one case are **one quote with variants** when customer and site match; otherwise they are **separate quotes**. Customer =
  the customer on the estimate; site = the project or building of the enquiry. A case holds one enquiry, so its estimates share the enquiry's site; the
  customer is compared on the estimates.
* **One quote with variants:** estimates in estimate-number order map to Quote 1, Quote 2, Quote 3. Quote 1 is the gating one; Quote 2 and 3 presence
  (`variants_present_match`) and per-variant line sets (`q2_`, `q3_`) are reported and compared with the reference B variants. A fourth or later estimate has
  no slot: reported as `unmapped_alternate`, never gating.
* **Separate quotes:** each estimate is its own scoring unit against a separate run of the agent on its own enquiry; none of them is a Quote 2/3.
* **Applied to the dev cases** (customer on the estimates and the one enquiry per case): the three multi-estimate dev cases all have one customer, so each
  is one quote with variants (one has four estimates, so the fourth is an unmapped alternate).
* **Applied to the holdout cases later** (two multi-estimate cases): decided from the manifest (one enquiry per case) and the customer printed on each issued
  estimate, by the person who opens the holdout for the gate, using exactly the rule above; the holdout values were not read for this decision, and the
  mapping is written into the gate report before scoring.

## 7. Model, and what is not validated
The gate runs on **gpt-6-luna** (the nonprod model). FTL's model after 2026-12-11 (GPT-5.4 nano) is **not validated** by this benchmark; a short re-check on
nano (a few dev cases, R = 3) is a later option if the model changes. Record the model on every report.

## 8. Built and not built
Built (`evaluation/quote_adapter.py`, run by `scripts/agent-builder-dev-run.py`, see `RUNBOOK.md`): line set and quantities, price vs v1.1, freight vs rule, arithmetic, variant rule,
hold overlap, parity against saved hard-coded outputs, failure classes, per-case JSON and a table. Dev cases only.
Not built: the hard-coded baseline run itself (it produces the parity reference); per-case `variant_rule` is read from the case record (default `variants`), set by the labeller for holdout cases at the gate.
