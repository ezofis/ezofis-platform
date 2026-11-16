# .NET endpoints for the web (contract 4.3, owned by P2-D unless noted)

Controller `AgentBuilderController` (route `api/agent-builder`, policy `TenantUser` plus the Agent Builder permission check) and two routes on `WorkflowsController` (owner P2-B). JSON is camelCase (the web convention); bodies of agents-service responses that are passed through keep their snake_case under the property named in the table.
Responses: `fixtures/responses/*.json`, schemas `responses.schema.json`. The browser never talks to the agents service; the API calls it with `AgentBuilderClient` (gateway key, role/perms headers computed server-side, tenant from the JWT `tid`, correlation id = `X-Correlation-ID`).

## Permission check
Each route needs one Agent Builder action (column "Needs"). The effective actions come from `IAgentBuilderAuthorizer` (role data: category `agent-builder` x view/create/edit/delete/approve/export/manage; staff via `PlatformStaff`). **No role names in enforcement.** By default every profile, including the built-in TenantUser, holds all seven actions (decision 5); removing an action from a role in the admin UI denies the matching routes with no code change. The route -> action table is configuration (`AgentBuilder:RouteActions`), defaults below. A client-supplied `X-Actor-Role` / `X-Actor-Perms` / `X-Gateway-Key` is dropped, never forwarded.

Errors: 401 no token; 403 `{"error": "forbidden", "action": "edit"}` (missing action); 404 flag off or tenant not allowed (route does not exist for that tenant) except `GET status`; 409/422/429/503 pass through from the agents service with its `detail` (503 when the agents service is down: `{"error": "agents_unavailable"}`). Never any key, prompt or stack trace.

## Endpoints

| Method and route | Needs | Request | Response | Notes |
|---|---|---|---|---|
| `GET /api/agent-builder/status` | signed in | - | `status` (`status.json`) | Always 200. `enabled` = `AgentBuilder:Enabled`; `tenantAllowed` = tenant in `AgentBuilder:TenantIds` (empty list = all tenants when enabled); `permissions` = the caller's actions. The web hides the Agent node unless `enabled && tenantAllowed && view`. |
| `GET /api/agent-builder/agents` | view | `?status=published` | `{agents: [...]}` (agentsList, camelCased copy of `agents.list.json` fields: slug, name, description, kind, status, currentVersion, currentVersionId, icon, display.tabTitle, updatedAt) | picker in the node panel |
| `GET /api/agent-builder/agents/{slug}/versions` | view | - | `{versions: [{id, number, state, publishedAt, note, contentHash}]}` | pinned-version banner when a newer one exists |
| `GET /api/agent-builder/agent-versions/{id}/summary` | view | - | agents `versionSummary` (snake_case body under `summary`: `{summary: <versionSummary>}`) | output schema + display + routing outcomes + validators for the panel and the ticket view |
| `POST /api/agent-builder/test-files` | create | multipart `files[]` (<= 25 files, <= 50 MB each) | `{files: [{name, blobPath, size}]}` | stored under `agent-test/{yyyy}/{MM}/{dd}/{guid}_{safe name}` in the tenant container (same helper as static-metadata OCR); never reads client folders |
| `POST /api/agent-builder/test-runs` | create | `{agentSlug, versionId?, source: {kind: "sample_files", blobPaths: [..]} \| {kind: "ticket_readonly", workflowId, instanceId}, overrides?: {nodeNote?, validatorSeverity?: {id: "error"\|"warn"}}, fields?: {..}}` | `testRun` (`test-run.response.json`) | runs async with `source.kind=test`; **never writes to a ticket**, the form, the projection or the history; `ticket_readonly` reads attachments and fields only; version = `versionId`, else the published version |
| `GET /api/agent-builder/runs/{id}` | view | `?detail=summary\|full` | `{run, record, trace}` (agents `runRecord`, snake_case under those keys) | `full` additionally needs `manage` (shows prompts) |
| `POST /api/agent-builder/agent-versions/{id}/publish` | view (any access) | `{evaluationId?}` | agents publish body `{version, gate}` (`publish.response.json`); gate refusal = 409 `{error: "publish_gate_failed", reasons: [...]}` | decision 4: no extra permission; the evaluation gate still applies |
| `POST /api/agent-builder/agents/{slug}/rollback` | view (any access) | `{version}` | `{version}` | |
| `POST /api/agent-builder/mapping/suggest` | edit | `{formId, agentSlug, versionId?}` | `{mapping: [mappingEntry...], unmappedOutputPaths: [..], unmappedControls: [{controlJsonId, label, required}]}` | delegates to `IAgentOutputMapper.Suggest`; `mappingEntry` as in `node-settings.schema.json` |
| `POST /api/agent-builder/mapping/validate` | edit | `{agentNode: <node settings>}` | `{issues: [{severity: "error"\|"warning", code, path, message}]}` | codes: `unmapped_required_field`, `unknown_control`, `unknown_output_path`, `unrouted_outcome`, `missing_failure_route`, `unknown_rule_id`, `pinned_version_missing`, `scoring_thresholds_inverted`; delegates to `IAgentOutputMapper.Validate` (mapping) and engine-side checks (routing) |
| `GET /api/users/roles/{id}/agent-actions` | Admin policy | - | `roleAgentActions` (`role-agent-actions.response.json`) | owner P2-D (UsersController) |
| `PUT /api/users/roles/{id}/agent-actions` | Admin policy | `{actions: ["view", ...]}` (subset of `PermissionActions`) | same | role create/update payloads also accept `actions: {"agent-builder": [..]}` |
| `GET /api/workflows/{wf}/instances/{inst}/agent-runs` | view | `?activityId=` | `instanceAgentRuns` (`instance-agent-runs.response.json`; newest attempt per node, `run` = envelope) | owner P2-B (reads stored runs through `IAgentRunClient`/the stored run ids on the step); the ticket view polls it while a node is running |
| `POST /api/workflows/{wf}/instances/{inst}/agent/rerun` | edit | `{activityId, confirmMove?: false, overrides?}` | `rerun` (`rerun.response.json`) | new run, attempt+1; re-maps with protected-field rules; the step moves only when the ticket is currently on that node AND `confirmMove` is true |

## Default route -> action table (configuration)
`status`: none; list/versions/summary/runs/instance-agent-runs: `view`; test-files/test-runs: `create`; mapping suggest/validate, rerun: `edit`; `runs?detail=full`: `view`+`manage`; publish, rollback: `view`; roles `agent-actions`: Admin policy.

## Audit
Every write route (test-runs, publish, rollback, rerun, role action changes) logs `userId`, tenant, route, target ids and correlation id (never inputs, documents or outputs).
