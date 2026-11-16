---
mode: example
description: "Worked example: a missing fact is a hold, not a guess."
---
The RFQ asks for new governors on three cars and "safeties" without type, and the schedule gives no speed or load. Correct result: the three governor lines (remote control is FTL's standard, noted as the default) each with a tension line, hand and type flagged in `remarks` and `internal_notes`; the safeties are NOT lines: one HOLD item "car safeties, technical review required" with needed = speed, load, rail type, Fmax, linkage; in `estimator_alignment` the Qualify safety item is `held` with that reason; `release_status` is computed as HOLD, outcome NEEDS_REVIEW. A quote with the three governors and no safety line is correct and releasable after the hold is cleared; a quote with a guessed safety set is wrong.
