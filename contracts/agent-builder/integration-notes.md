# Integration notes: seams between the Wave-1 packages (P2-0)

Everything a package needs to know about another package's side, so no brief needs a question. Contract details live in the other files here; this file fills the gaps.

## 1. Two .NET clients, two identities
* **`IAgentRunClient`** (engine, P2-B): role `workflow_engine`, runs only (create async / get / list). Used from Hangfire jobs, no user. `X-Actor` = `workflow-engine`, `X-Tenant-Id` = the job's tenant.
* **`AgentBuilderClient`** (web proxy, P2-D, class in `Api/Services`): user context. Computes `X-Actor-Role` (`staff` for `PlatformStaff`, else `tenant_user`; `tenant_admin` is not used by this client), `X-Actor` = user id, `X-Actor-Perms` from `IAgentBuilderAuthorizer`, `X-Tenant-Id` from the JWT `tid`. Never copies a client header.
Both reach the agents service the way `AiGatewayAdminClient` does: base URL from the same agents chat URL resolution (`ResolveChatUrl()` -> strip to the origin), key `AiGateway:AdminKey` (= agents `GATEWAY_ADMIN_KEY`), timeouts from options. Point both at `contracts/agent-builder/fake-agents` (port 8011) in tests.

## 2. Configuration keys (API)
| Key | Owner | Default |
|---|---|---|
| `AgentBuilder:Enabled` | P2-D | `false` |
| `AgentBuilder:TenantIds` | P2-D | empty = every tenant when enabled |
| `AgentBuilder:RouteActions` | P2-D | route -> action table from `dotnet-endpoints.md` |
| `AgentBuilder:Engine:PollIntervalMs` / `PollTimeoutSec` | P2-B | 2000 / the node's `timeoutSec` (default 300) |
| `AgentBuilder:Engine:MaxAttempts` | P2-B | 2 (the node's `onFailed.maxAttempts` wins) |
| `AgentBuilder:Engine:TransientRetryEnabled` / `TransientMaxAttempts` / `TransientWaitSeconds` | automatic re-run | true / 3 attempts in all / 20 s (doubles, max 120 s) |
Disabled flag: `AGENT` steps are not enqueued (the ticket stays on the node, a comment says why); web routes answer as in `dotnet-endpoints.md`.

## 3. Engine facts (P2-B)
* **Workflow JSON typing**: `WorkflowBlockSettingsDto` (in `Workflow.Application/Workflows/Commands/CreateWorkflow/WorkflowJsonDto.cs`) is a typed record; the node settings travel in `Settings.agentNode`. P2-B adds `JsonElement? AgentNode` there (or reads the raw JSON like `WorkflowApAgentJson`); keep unknown block settings round-tripping unchanged. Connections are the workflow JSON's `Rules[] {Id, FromBlockId, ToBlockId, ProceedAction}`; `WorkflowStepSyncService.BuildActionsJsonForBlock` turns them into `ActionsJson [{Id, ProceedAction, ToBlockId}]`. Fixture: `fixtures/node-settings/rfq-generic.workflow-excerpt.json`.
* **Route by rule id, not label.** `outcomes` maps outcome -> rule id. `MoveToNextStepCommand` takes the `Review` LABEL and finds the first action with that `ProceedAction`; two rules with the same label would pick the wrong one. Therefore P2-B must resolve the rule id to its `ToBlockId` and move there directly (or extend the command with an optional target rule id, P2-B owns those files); passing only the label is not acceptable when labels repeat. The sample excerpt has distinct labels; a test with duplicate labels is required (plan P2-B tests).
* **Attachments -> `inputs.files`**: for each ticket attachment send `{"name": "<file name>", "blob_path": "<path in the tenant container>"}`; use `content_b64` only for files under 1 MB. The engine never sends `path`.
* **`inputs.fields`**: values from `ticket.subject|body|from|receivedAt` and `form.<controlJsonId>` as strings.
* **`inputs.steps.<key>`**: `{status, outcome, output}` from the stored run of the named earlier node (read through `IAgentTicketSummaryReader` -> `run_id` -> `IAgentRunClient.GetAsync`). A missing upstream run is a failure of this node (`bad_input`), not a silent empty.
* **Stored run link**: the summary row (`run_id`, per ticket and node) is the pointer to the latest run; history lives in `agents.run`. `GET .../instances/{inst}/agent-runs` reads the rows then fetches envelopes (one `GetAsync` each, parallel).
* **Attempts**: first run `attempt=1`; after `failed` with a temporary error (kind `abandoned|interrupted|model_timeout|model_error|service_unavailable`, or a database/gateway shortage such as Postgres 53300 in the message) the engine waits (20 s, then 40 s) and starts `attempt+1` (idempotency key changes), up to `TransientMaxAttempts` attempts in all, and writes "Run again automatically N times …" on the ticket comment. Never retried by itself: `bad_config|bad_input|rejected|model_resolution|no_tool_support|unsupported_tool|output_schema|validators_unavailable|resource_missing|round_limit|no_output|validation` and a client `timeout` (the first run may still be running). A failed lookup of the tenant's model selection is `service_unavailable`, not `model_resolution`. Rerun by a user = next attempt too. Policy `retry` allows `onFailed.maxAttempts` for any other kind.
* **Order on success**: `BuildAsync` (mapper) -> `UpsertAsync` (summary) -> comment from `commentTemplate` -> move with the mapped fields. On `review`/`failed` no mapping is written; the summary row is still written (status `review`/`failed`, outcome per the contract) so the inbox shows it.
* **Comment placeholders**: see `display.schema.json` (`{{summary}}`, `{{insight}}`, `{{outcome}}`, `{{status}}`, `{{confidence}}`, `{{agent}}`, `{{version}}`, `{{output.<path>}}`); unknown placeholders render empty; the template is plain text (no HTML).
* **Test runs** (`source.kind=test`) go through `AgentBuilderClient`, not the engine, and never touch tickets.
* Node display path overrides (`display.insightPath`, `scorePath`, ...) are applied by the engine on the run `output` when it writes the summary row; the envelope's `display` is the default.

## 4. Mapper facts (P2-C)
* Input is the accepted `output` only. Paths are dotted into the output (`matched_items`, `rfq.project_name`); arrays of objects map to a TABLE/DYNAMIC_TABLE control with `columns[].path` relative to each item.
* `BuildAsync` returns values; it does not write. `WriteAsync` is the rerun path (`ApplyFormDataToEzfbAsync`), honouring `protectedFields` (non-empty user values stay) and replacing agent-owned tables.
* Single-select with a value that is not an option: leave empty, add an `AgentMapWarning(path, message)` (the engine adds it to the ticket comment), never write an invalid option.
* Number series: `IAgentNumberSeries.AllocateAsync(series, runId, field, variant)`; the mapper calls it for `form.numberSeries` before building the values.

## 5. Roles (P2-D)
* Category key `agent-builder`, display name "Agent Builder", all seven `PermissionActions`. Defaults: every built-in profile holds all actions; existing custom roles get them once.
* Authorization reads role data only; `PlatformStaff` maps to `AgentPermissions.IsStaff`.
* The agents service enforces the same table again (defence in depth) from `X-Actor-Perms`; both sides read the default table from `agents-service-additions.md` section 2.

## 6. Projection (P2-E)
* Exactly the columns of `summary-table.sql`. The writer upserts; readers: `GetManyAsync` for list pages (one query). Legacy tickets have no row (LEFT JOIN, null columns); output for legacy tickets must stay byte-identical.
* `insight` is clipped to 120 characters, `score` is 0..1, nothing else from the run is stored.

## 7. Web (P2-F, P2-G)
* Develop against `fake-agents` through the .NET shapes of `dotnet-endpoints.md` (fixtures under `fixtures/responses/*.response.json` are the camelCase .NET bodies; `agents.*`/`version-summary.*`/`run-record.*` are the agents-service snake_case bodies that the .NET API passes through under `summary`, `run`, `record`, `trace`).
* The output renderer reads `output_schema` + `x-display` from `version-summary` and the values from `run.output` (`display.schema.json` is the full hint vocabulary). A missing hint falls back to the property order, humanised names and a generic table/kv/list by JSON type.
* States the ticket view must render (one fixture each): succeeded (`ftl-qualify.qualify`), review (`ftl-qualify.needs_review`, outcome NEEDS_REVIEW), disqualify, review after repairs (`status: review`, no output, `review.errors`), failed (`error`), running/no result yet (`ftl-qualify.running`), Document Preparation partial / `needs_ocr` (documents table + attention chips), and "empty" = no run yet (the endpoint returns `{runs: []}`).
* Scanned documents are not read in Phase 2: the editor shows a hint, the ticket view shows `needs_ocr` documents as a warning list.

## 8. Things deliberately NOT in Phase 2
OCR, mobile, an Agent Builder menu/admin page, activity credits for agent runs, the Quote agent, durable run queue.
