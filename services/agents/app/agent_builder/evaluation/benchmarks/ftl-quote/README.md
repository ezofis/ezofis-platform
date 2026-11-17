# FTL Quote benchmark (Phase 3, P3-EVAL)

| File | What it holds |
|---|---|
| `split.json` | The frozen dev/holdout assignment of the 21 quote cases (case ids and strata only) with its sha256, plus a hash of each dev label. 14 dev, 7 holdout, stratified, seed 42. Two dev cases are `excluded` (reason in the file, outside the hash): scored set is 12 dev and 7 holdout (6 scorable). |
| `SCORING.md` | What is scored, what is only reported, what is not built, and the open decisions. |
| `RUNBOOK.md` | Commands, cost and how to read the dev-run report. |
| `BASELINE_PLAN.md` | Plan and token estimate for the legacy baseline on nonprod (not run). |

* The cases, files and expected values are **not in this repository** (customer data). The loader reads them from `--cases DIR`; keep a copy of
  `split.json` in that directory, where `load_cases` applies it automatically and refuses a file whose hash does not match.
* Verify: `python -m app.agent_builder.evaluation.split verify split.json --cases DIR` (checks the hash, the files and the dev labels; holdout case files are
  not read). After a reviewed label change: `split refresh-labels split.json --cases DIR` (the split hash does not change).
* **The holdout is sealed.** Nobody labels, scores against, tunes on or runs the new agent on holdout cases until Seth gives the explicit command
  for the gate run. The strata were built from the harvest manifest counts only; the holdout files were not opened to make this split.
* The split must not be changed. Adding cases later means a new split file version with a new name, not an edit of this one.
