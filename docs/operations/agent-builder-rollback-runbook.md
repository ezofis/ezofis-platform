# Agent Builder: rollback runbook (Phase 2)

Everything is behind a per-tenant flag and legacy agent steps are untouched, so rollback is configuration first.

## 1. Stop new Agent runs (seconds, no deploy)
Set `AgentBuilder__Enabled=false` (or remove the tenant from `AgentBuilder__TenantIds`) on the API and restart the app. Effects: agent API and editor entry 404 / hide; tickets arriving on an Agent step fail the run client with `disabled`, get a comment and move to the node's failure/review route (policy `stop` leaves them on the step); tickets already finished keep their summary rows and form values.

## 2. Send a workflow back to the legacy agents
"RFQ Process (generic)" is a clone; the original "RFQ Process" was never modified. Switch the intake (email ingest / start link / users' bookmarks) back to the original workflow and unpublish the clone. Tickets already on the clone finish there (or are moved by an admin with Forward).

## 3. Per-agent rollback
Agent Builder: roll an agent back to an earlier version (`POST /api/agent-builder/agents/{slug}/rollback`, any access); nodes pinned to a version are unaffected.

## 4. Roles
Removing the category or an action from a role in Settings > Roles takes effect immediately. The default grant ran once per role and is never re-added.

## 5. Code rollback (last resort)
Redeploy the previous image. Nothing is dropped by rollback: new tables stay (`workflow.agent_ticket_summary`, `workflow.agent_number_series`, `workflow.agent_number_allocations`, `users."RoleCategoryActions"`) and are ignored by old code. List/inbox rows are byte-identical for legacy tickets with or without them.

## Data notes
Tenant databases get the new tables lazily on first use (ensure pattern), SQL equivalents are in `services/api/scripts/postgres/` (`AddRoleCategoryActions.sql`, `Create_AgentTicketSummary.sql`). The agents schema (`agents.*`) is created per tenant lazily (schema gate, mode `lazy`).
