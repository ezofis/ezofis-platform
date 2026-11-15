# Agent Builder Phase 2, part 2: nonprod checklist

Do not start until the Phase 2 PR is merged and nonprod has deployed `main`. Tool: `scripts/agent-builder-nonprod-part2.py` (dry run by default, `APPLY=1` to write, refuses an address without "nonprod").

## Preconditions (Seth)
- [ ] PR merged, nonprod deploy green, nonprod API and agents on the new images.
- [ ] pgvector enabled in the nonprod tenant databases.
- [ ] App settings on `ezofis-nonprod-app`: `AgentBuilder__Enabled=true`, `AgentBuilder__TenantIds=<nonprod tenant>`, `AiGateway__AdminKey` (existing), agents reachable from the API.
- [ ] Decision: FTL Qualify install as draft + issues (default) or skip the publish check; FTL rule books and price book source for the nonprod tenant (`builtin.ftl_import`).
- [ ] Nonprod tenant, admin token file and gateway key file on the Mac that runs the script; evaluation cases directory (24 stored qualifier tickets incl. one scanned-PDF case), kept outside the repo.
- [ ] Confirm the source workflow name ("RFQ Process") and that creating one new workflow on nonprod is allowed.

## Setup from the Staff console
SSH is not enabled on nonprod, so the model assignment, the starter install and the FTL import are done in the Staff console (`https://dev.ezofis.com/staff` > **Tenants and models** > choose the customer): row *Agent Builder agents* in the Inference points table for the model, then the *Agent Builder setup* card for **Install starter agents** and **Import FTL rule books and price book**. `replay-eml` and `clone` use the public API: sign in with a user of the FTL tenant (typed password prompt, kept in memory only). `replay-eml` is dry-run by default, runs `BATCH` tickets per `APPLY=1` run, writes one result file per ticket to `OUT_DIR` (outside the repo), stops at `MAX_TOKENS` and on the first failure; `report` builds the markdown report from those files.

## What will be written on nonprod (and nothing else)
| Step | Writes | Command |
|---|---|---|
| 0 | nothing (read) | `preflight` |
| 1 | agents schema rows for the nonprod tenant: 2 agents (Document Preparation published, FTL Qualify draft or published) | `APPLY=1 ... install-starters` |
| 2 | one new workflow "RFQ Process (generic)" (unpublished); the original is untouched | `APPLY=1 ... clone` |
| 3 | after human rewiring/publish in the editor: test tickets started on the clone (stored real RFQ emails); summary rows, form values, comments, Hangfire jobs for those tickets | by hand |
| 4 | evaluation rows (`eval_run`/`eval_result`) and run records in the agents schema | `APPLY=1 ... replay` |
Also created lazily on first use in nonprod tenant DBs: `users."RoleCategoryActions"` (+ the one-time default grant to every role), `workflow.agent_ticket_summary`, `workflow.agent_number_series`/`_allocations`. Never touched: production, the legacy "RFQ Process", legacy agents.

## Budget and model calls
- Hard token cap for the replay: 1,000,000 (`MAX_TOKENS`, the approved ~1M). The script prints the estimate first (no model call) and only runs with `APPLY=1`. Ask Seth before any cap increase.
- Model calls happen only in: step 3 (each started ticket runs Doc Prep, which is mostly code, and Qualify, one model run per ticket, plus repairs) and step 4 (24 cases x 1 repeat). Test runs in the editor also call the model.
- The recorded-model/replay-through-fake path needs no tokens and is what the Phase 1 report used; the platform-era report is the real-model one.

## Verification once running (gates from the plan, section 8)
1. New ticket on the clone: Preparation -> Qualify -> human steps; each outcome routes by rule id; failure/retry/review tested; Test run writes nothing.
2. Scanned-PDF ticket: Document Preparation `needs_ocr` -> review route (no OCR).
3. Form 787372d8: fields and tables filled; re-run keeps protected fields; invalid select value goes to review; Confidence / AI insight / Deadline come from the run record.
4. Roles: remove one action in a role, confirm 403 end to end; client-supplied role headers ignored.
5. Replay report (agreement, classified differences; Phase 1 baseline about 59% exact) written to the notes folder.
6. Legacy regression: legacy RFQ and AP workflows and their lists unchanged.
7. Inbox latency on a large tenant, no secrets in traces, correlation ids from job to run, no production contact.

## Rollback
`docs/operations/agent-builder-rollback-runbook.md`: flag off, switch intake back to the original workflow, unpublish the clone.
