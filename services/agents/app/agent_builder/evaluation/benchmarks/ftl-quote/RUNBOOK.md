# Runbook: dev run of the generic Quote agent on the benchmark (nonprod)

Who: the person who types the nonprod login (a user of the FTL tenant). What it does: starts one real ticket per dev case on "RFQ Process (generic)", lets Document
Preparation, Qualify and FTL Quote run (real model calls), and scores the Quote output with the adapter. Results and customer content stay **outside** the repository.
The holdout is never read or run: the harness and the scorer read only the 12 scored dev cases of `split.json` (holdout and excluded ids are refused).

## 1. One-time setup (on your Mac, repo root)
```bash
git pull   # the branch with scripts/agent-builder-dev-run.py
export CASES_DIR="/path/to/benchmark/cases"      # has split.json, quote/*.json (a copy outside git)
export OUT_DIR="$HOME/agent-builder-dev-run"       # results; must be outside the repo
export API_BASE=https://dev.ezofis.com/api       # the nonprod API root; any other host is refused
(cd services/agents && python3 -m app.agent_builder.evaluation.split verify "$CASES_DIR/split.json" --cases "$CASES_DIR")   # hash and dev labels intact
```

## 2. Look before you spend (no login, no tokens)
```bash
python3 scripts/agent-builder-dev-run.py plan
R=3 python3 scripts/agent-builder-dev-run.py plan
```
Prints the cases, what is already saved, and the estimate: **about 200k tokens per case (Document Preparation about 20k + Qualify about 80k + Quote about 100k to 220k), so about
2.4M for one pass of 12 cases (R=1) and 7.2M for R=3.** The cap `MAX_TOKENS` (default 3,000,000) stops before a run that would pass it: raise it for R=3 (for example 8,000,000).
These are estimates; the first pass replaces them with measured numbers (the saved runs hold the tokens of every step).

## 3. Smoke first: one case, once
```bash
ONLY=ftl-quote-001 R=1 python3 scripts/agent-builder-dev-run.py run              # dry run: shows what would start
APPLY=1 ONLY=ftl-quote-001 R=1 python3 scripts/agent-builder-dev-run.py run      # asks for the login (typed, not stored), starts ONE ticket
```
It stops on the first failure (`STOP_ON_FIRST_FAILURE=0` to continue past failures). If it stops with "did not reach the Quote step", open the ticket from the message
and check which step it sits on; see section 6.

## 4. The pass
```bash
APPLY=1 R=1 python3 scripts/agent-builder-dev-run.py run                   # 12 cases, about 2.4M tokens
APPLY=1 R=3 MAX_TOKENS=8000000 python3 scripts/agent-builder-dev-run.py run   # three repeats (resumable: saved runs are skipped)
python3 scripts/agent-builder-dev-run.py score                              # re-score what is saved, no login
```
Interrupted or failed? Run the same command again: a ticket that was started but not finished is **resumed on its saved instance id** (kept in `$OUT_DIR/started/`; no second ticket, the tokens already spent are not wasted; `FRESH=1` starts a new ticket instead). A failure prints the ticket number and instance id to open and the step it was at. Also: a saved `runs/<case>/run-<n>.json` is never re-run. Saved: `$OUT_DIR/runs/`, `failures/`, `score/quote-score.{json,md}`.

## 5. The hard-coded baseline and the side-by-side comparison
The same 12 dev cases through the **original hard-coded workflow** "RFQ Process" (not the generic clone), single run, resumable, same typed-login prompt (password never stored or printed).
It drives a ticket exactly like section 3/4 (start with the case's `.eml`, Submit on Enquiry, the human Qualify / Needs Review / DisQualify step pressed as in `SEND_LABELS`, wait) and then reads the
legacy Quote step's stored result from the ticket row (`GET .../locate` -> `quoteAgentResponse`), mapped to `$OUT_DIR/baseline/runs/<case>/run-1.json` (`output` = the agent's `quote_result`).
Read and start tickets only: no workflow is modified. `BASELINE_WORKFLOW` (name, default `RFQ Process`, or an id) must match exactly one workflow or the script stops.
```bash
python3 scripts/agent-builder-dev-run.py baseline                                    # dry run: cases, path, token estimate, no login
APPLY=1 ONLY=ftl-quote-001 python3 scripts/agent-builder-dev-run.py baseline        # smoke: one case
APPLY=1 MAX_TOKENS=3000000 python3 scripts/agent-builder-dev-run.py baseline        # the 12 cases, R=1 (cap stops before a run that would pass it)
python3 scripts/agent-builder-dev-run.py score baseline                              # score the hard-coded runs alone (offline)
python3 scripts/agent-builder-dev-run.py compare                                     # offline: hard-coded vs generic -> $OUT_DIR/compare/hard-coded-vs-generic.md
```
**Reading the result.** The stored response may be JSON or a Python-repr dict (single quotes; parsed with `ast.literal_eval`, never `eval`). The structured `quote_result` is looked up inside it; if absent, the ticket's
form data (label keys), and only then the markdown `reply` (best effort). The run file records `source` (`quote_result`, `form_data`, `markdown_reply`) and `source_note`: read a `markdown_reply` run with care.
To see what a ticket row holds, without any model call or change (shape only is printed; the full row is saved outside the repo): `INSTANCE=<instance id> python3 scripts/agent-builder-dev-run.py dump`.
Interrupted? Run the same command again: a started ticket is resumed on its saved instance id (`$OUT_DIR/baseline/started/`). The ticket also runs the legacy Document/Qualify agents, so it costs more than
a quote-only call (expect about 0.1M to 0.2M tokens per case; the saved response's `total_tokens` is recorded when present, otherwise 0).
**Optional direct call** (only where the agents service is reachable, e.g. a local one): `AGENTS_BASE=http://localhost:8010` (path `/api/ftl/quote`, or `BASELINE_PATH` / `BASELINE_URL`) posts the `.eml` straight to the
agents service, with no ticket. The public nonprod host does not route it (`/api/*` goes to the .NET API, 404).
`compare` needs the generic runs in `$OUT_DIR/runs` (section 4) and prints per case: line set vs the issued estimate, Quote 1 total and its difference to the issued total, Quote 2/3, hold counts, which side
matches the issued estimate (line set), and a "differences" column. Cases run on one side only show as waiting.

## 6. Reading the report (`score/quote-score.md`)
* **Critical pass** per case = runs where line set + quantities are exact against the issued estimate, every unit price equals the v1.1 price book, freight equals the controlled-freight
  rule for the quoted items, and the arithmetic of every variant is consistent (within 1 cent). Gate figures: the mean and the cases below 3/5.
* **Reported only:** Quote 2/3 presence and content (variant rule), parity with the hard-coded agent (line set, quantities, total delta, repeatability of the legacy agent itself), hold overlap, tokens.
* **`label_stale`** (in the JSON per run): an old estimate price that disagrees with v1.1 is the label's problem, not the agent's.
* **Known structural misses before any model runs:** some issued-estimate lines are codes that are in the inFlow reference table but **not in the price book** (new-construction door packages
  and landing doors, an OTIS panel adaptor and lock bracket, a spare DC motor). The agent can only hold such lines, so those cases fail the line set as class `data` until FTL decides to add the codes
  (five dev cases are affected). That is a book decision, not tuning.

## 7. What to do with a miss (failure class is a first guess: read the run first)
| Class | Meaning | Action |
|---|---|---|
| `data` | expected code is not in the price book | tell the owner; add the row to the price book (or accept the case as out of scope) |
| `retrieval` | an expected line was neither quoted nor held | read the run's tool calls: was the code searched? improve `search_table` keywords/aliases or the skill's lookup steps |
| `instruction` | held instead of quoted, extra line, or wrong Quote 2/3 | read the cited rule; fix the instruction or rule text; do not add a validator for a wording problem |
| `extraction` | a quantity read wrongly from the RFQ | check the prepared document (Document Preparation) for the count; then the instruction on counting |
| `model` | no quote, an invented code, a failed run | check the run status and error first; a repeat run tells if it is random |
| `validator_gap` | a price, freight or arithmetic error got through | add or fix a validator (V1 price book, freight, arithmetic) so the model is forced to repair |
Fix on dev only, re-run the affected cases with R=3, and never look at holdout cases. The holdout is opened once, on the owner's explicit command, for the gate.

## 8. Unverified (not tested against the live API)
The harness drives the ticket through endpoints read in the code but not exercised here: `start` (returns `instanceId`), `locate` (stage name and ids), `move-next` with the UI's payload
(`review` = the action label: Submit, then Send to Quote), `agent-runs` (node names and statuses). Action labels per human step are configurable (`SEND_LABELS`). The first smoke run is the test.
