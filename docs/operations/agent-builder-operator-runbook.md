# Agent Builder: operator runbook (Phase 2)

For admins and the platform team. The generic Agent node runs any published Agent Builder agent as a workflow step. Legacy FTL/AP agent steps are unchanged and keep working beside it.

## Switch it on (per tenant, default OFF)
API settings (Azure App Settings, `__` for nesting):
- `AgentBuilder__Enabled=true`
- `AgentBuilder__TenantIds=<tenant guid>[,<guid>]` (empty list = every tenant, so always set it on nonprod)
- Gateway key: `AiGateway__AdminKey` (shared with the agents service; `AgentBuilder__GatewayKey` / `AgentBuilder__Run__GatewayKey` override). Never put the value in the repo.
- Agents address: `AgentBuilder__Run__BaseUrl` (default: origin of `Agents__ChatUrl`).
- Optional engine tuning: `AgentBuilder__Engine__PollIntervalMs` (2000), `PollTimeoutSec` (300), `MaxAttempts` (2), `TransientRetryEnabled` (true), `TransientMaxAttempts` (3, first run included), `TransientWaitSeconds` (20, doubles), `SmallFileBytes` (1 MB inline limit), `InlineBudgetBytes` (3 MB).
- Optional route to action table: `AgentBuilder__RouteActions__<route key>="view,edit"` (strings).
Agents service: `AGENT_BUILDER_MAX_FILE_BYTES` (100 MB), `AGENT_BUILDER_ENGINE_STALE_RUN_S` (900), `AGENT_BUILDER_ROUTE_ACTIONS`, `AGENT_BUILDER_ALLOW_LOCAL_PATHS` (keep false), `AGENT_BUILDER_SCHEMA_MODE`. Each tenant needs pgvector in its database (see the pgvector script).
With the flag off the Agent Builder routes answer 404 `agent_builder_disabled`, the editor hides the Agent node, and an Agent step that still exists fails visibly into its review route.

## Who may use it
Category **Agent Builder** with actions view / create / edit / delete / approve / export / manage, set per role in Settings > Roles. Today every role (built-in and custom) got all seven once; removing an action in the role editor denies it end to end, no deploy. Publishing and rolling back an agent needs any access plus the evaluation gate. Seeing or re-running the runs of a ticket also needs access to that ticket's workflow.

## Set up a tenant (Staff console)
Open `<site>/staff` (EZOFIS platform staff only) > **Tenants and models** > choose the customer.
- In the **Inference points** table, select the row *Agent Builder agents* (`agent-builder`) and set its model, fallback and 2nd fallback as for any other inference point ("Comes from": Set for this point / Customer default / System default).
- That row is the default for **all** Agent Builder agents of the customer. In the **Agent Builder models** card, give one agent its own model, or put it back on the default. The change applies from the next run; run the agent's evaluation again after it.
- In the same card, **Models the customer's admins may choose** opens models for the customer. None are open until you tick some, and then only staff can change models. The customer's admins change the model on the agent's **Overview** tab. Rules: `contracts/agent-builder/agent-model-api.md`.
- In the **Agent Builder setup** card: **Install starter agents** (Document Preparation published; FTL Qualify stays a draft with issues until its files are imported) and **Import FTL rule books and price book** (choose the rule book, written overrides and price book `.xlsx`; with all three FTL Qualify is published). Both are safe to repeat. Needs `AgentBuilder__Enabled` on for that customer.

## Create an Agent step
1. Install the starter agents once per tenant (Staff console, see above).
2. Workflow editor > Add node > **Agent**. Pick the agent (latest published, or pin a version; a banner offers newer versions).
3. Inputs: attachments (all, or selected), ticket or form fields, earlier agent steps (`steps.<key>` = the stored run of that node).
4. Form mapping: choose the workflow's own form, press **Suggest mapping**, fix the grid. Output paths go to form control ids; tables map columns. Mark protected fields (kept on re-run) and skip calculated ones.
5. Routing: connect the outcome ports (Qualify / Needs review / DisQualify for FTL Qualify) to the next steps. The rule id of each edge is what the engine follows, never the label text. Set the failure route and policy: `route_to_review` (default), `retry` (attempts, max 5; a timeout is never retried) or `stop` (ticket stays, comment, job fails).
6. Scoring: `reviewBelow` sends a successful run with low confidence to the failure route.
7. Use **Test run** with sample files: it never writes to a ticket. Validation errors block publishing the workflow; unmapped required fields are warnings.

## What happens on a ticket
Arrival on an AGENT step queues a Hangfire job (no automatic retry). The job runs the agent through the agents service (async, polled), writes a summary row (lists/inbox read it), maps the output into the form (first run: values go with the move; protected fields and calculated controls are left alone; a value that is not an option of a select field sends the ticket to the review route), adds a ticket comment and moves along the outcome's rule. A scanned PDF gives status `needs_ocr` (no OCR in Phase 2) and goes to review. Re-run: ticket page > the agent tab > Re-run (needs `edit` and workflow access); it never moves the ticket unless the box "Also move the request on" is ticked and the ticket is still on that step.

## Troubleshooting
| Symptom | Check |
|---|---|
| Ticket sits on the Agent step | Hangfire job for the instance (`Agent · tenant`); job progress row; agents `/internal/agent-builder/health`; `AgentBuilder__Enabled`/`TenantIds`; gateway key set |
| Ticket went to review at once | Comment on the ticket states why (disabled, unrouted outcome, deleted rule id, failed run, low confidence, invalid select value); run record in the Run details of the tab |
| 403 on the tab or Re-run | role lacks `view`/`edit`, or the user has no access to the workflow |
| Agent tab empty | no summary row yet (job not finished) or flag off |
| Run `failed` `service_unavailable`/`model_error` | gets one automatic extra attempt; check agents logs by correlation id (= Hangfire job id) |
| `timeout` | run exceeded `timeoutSec`; the agents' reaper ends it after `AGENT_BUILDER_ENGINE_STALE_RUN_S`; re-run by hand |
| Scanned documents | expected: `needs_ocr`; OCR is a follow-up for the platform team |
Logs: structured, `correlation_id` goes from the Hangfire job through the agents run record; audit lines name the user id for publish, rollback, test runs, re-runs and role action changes (never document content).
