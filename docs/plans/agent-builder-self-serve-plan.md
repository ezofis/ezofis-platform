# Agent Builder: change, test and publish without the staff page

Status: steps 1 and 2 merged (PR 873, PR 874); step 3 merged (PR 875); step 4 in progress. Step 2 uses one server-wide maximum (`agent_builder_max_reading_level`), not a per-tenant cap. Written 2026-12-03 from `main` at 44e9079.

## Goal

A tenant user can handle a large document end to end inside Agent Builder: raise the reading limit, try the agent on the files, save a test case, evaluate, publish.

## What blocks this today

| Gap | In the code |
|---|---|
| No setting for the token limit | `model.params.token_budget` exists (`definition/schema.py`); no draft section writes it (`draft_api.py` `WRITE_SECTIONS`) |
| Try it fails on slow runs | `try_api.py` runs the agent inside the request; the API waits `AgentBuilder:TimeoutSeconds` (default 30, max 120). Cause of the 2026-12-03 failure is inferred from this, not from logs |
| Evaluation skips cases with files | `eval_jobs.py` `needs_files`; `eval_api.py` runs only cases without files |
| Shipped agent updates need the staff page | `catalog_api.install_starters`, staff only, publishes without the evaluation gate |

The third gap matters most for publishing: a saved test case with the SilverCity PDFs would be stored but never run.

## Work, in order

### 1. Try it runs in the background (medium)
- Starting a try returns at once with a session id; the screen polls until the run ends.
- Show progress (the step sentences) and allow cancel.
- Limit running tries per tenant.
- Sessions stay in process memory, as now. A restart ends the test; running more than one instance would need them stored.
- Done when: a 167-page spec finishes in Try it and can be saved as a case.

### 2. Reading limit setting (small to medium)
- Agent settings: **Standard** (120k), **Large documents** (300k), **Very large** (600k). No raw token fields.
- Saved to the draft, published through the normal gate, shown in version history.
- Platform staff set the highest level each tenant may pick.
- When a run stops on the limit, say so in plain words and point to the setting.
- Show that a higher level can cost more per run.

### 3. Evaluation runs cases with files (medium to large)
- Keep a saved case's files with the case, tenant scoped, deleted with the case.
- Evaluation passes them to the run; raise the 300s per-case time limit if large specs need it.
- Show the expected cost before an evaluation that includes large files.
- Done when: the SilverCity case runs in an evaluation and counts toward publishing.

### 4. Shipped agent updates appear in Agent Builder (medium)
- An agent that came from a starter shows "Update available".
- It creates a draft with the differences listed; the tenant's own edits are never overwritten silently.
- The user tests and publishes it through the normal gate.
- The staff page keeps only first-time setup of a tenant.

## Decisions needed

1. Who may raise the reading limit? Proposed: anyone who may publish the agent, up to the tenant's cap.
2. Default cap per tenant? Proposed: Large (300k); Very large only when staff allow it.
3. Include step 4 now, or after 1 to 3? Proposed: after.

## Not covered here

- FTL Quote reading only page 1, brand choice, customer details and tax: separate fixes.
- Checking FTL Qualify v3 on the full spec does not need to wait: submit a new request, which runs in the background.

## Risks

- Cost: larger limits and file evaluations spend more tokens.
- Contracts under `contracts/agent-builder/` (Try it, evaluation) change with steps 1 and 3.
- Production deploys need explicit approval each time.
