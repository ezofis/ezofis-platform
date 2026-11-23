# Run panel API (Phase 4, P4-10)

Used by the Run tab of the agent node panel: run an agent from a typed message, sample files or a real ticket, read the trace, save a run as a test case, see the agent's recent runs. All paths are under `/api/agent-builder` (the .NET API; the browser never calls the agents service). Additive: no existing field or route changes.

Nothing here writes to a ticket, a form, the ticket summary or the ticket history. A run started here is a **test run** (`source.kind = "test"` in the run record).

## POST `test-runs` (extended)

Needs `create`. New and changed request fields:

| Field | Meaning |
|---|---|
| `source.kind` | `sample_files` (as before), **`message`** (typed message, files optional), **`ticket_readonly`** (was 501) |
| `message` | Typed message, up to 20 000 characters, sent to the agent as `inputs.message`. With `sample_files`/`message` at least one of message and files is required |
| `source.workflowId`, `source.instanceId`, `source.activityId` | `ticket_readonly` only: the ticket and the Agent node. All three are required, the ids are GUIDs |
| `agentNode` | `ticket_readonly` only, optional: the node as the builder has it open (field mappings, attachments, upstream steps). Used to resolve the inputs and then dropped; never stored. Without it the saved node is used |
| `versionId` | The version to run: the draft head or the published one (ids come from `GET agents/{slug}/draft`: `head.id`, `live.id`) |

For `ticket_readonly` the inputs are built by the same code the workflow node uses (`IAgentStepService.BuildTestInputsAsync`): attachments (by blob path, small ones inline), `ticket.*` and `form.*` field mappings, upstream agent steps. The caller must be able to open the ticket's workflow (same check as the ticket's agent endpoints) or the answer is 403. Answers: 404 `ticket_or_node_not_found`, 422 `bad_input` (with the reason, for example a missing upstream agent step), 503 `engine_unavailable`.

The run record carries no workflow, ticket or node id, so it never shows in a ticket's own agent view or live progress.

## GET `agents/{slug}/run-history?limit=20`

Needs `view`. Newest first, at most 50, any status, tests and ticket runs.

```json
{ "runs": [ { "id": "…", "status": "succeeded", "outcome": "qualify", "startedAt": "…", "finishedAt": "…", "version": 3,
              "isTest": true, "onTicket": false, "mine": true } ] }
```

`id` is only the handle that opens the run (`GET runs/{id}`); the panel never shows it. `mine` is true when the caller started the run. `actor` (the user id) is added **only for a Tenant Admin or EZOFIS staff**. Opening a run uses the existing `GET runs/{id}`, whose answer is already reduced to plain language for everyone else (`trace.narrative`, `trace.steps[].sentence`); the raw JSON, model, tokens and cost are only in the full answer for admins and staff (see `run-visibility.md`).

## GET `agents/{slug}/test-sets`

Needs `edit`. `{ "agent": "…", "test_sets": [ { "id", "name", "description", "case_count", "cases": [ { "id", "name", "source", "tags", "has_expected", "created_at" } ] } ] }`. Never carries a case's inputs or expected output.

## POST `agents/{slug}/test-cases`

Needs `edit`. Body:

```json
{ "test_set": "Saved from the run panel", "name": "Small order",
  "inputs": { "message": "…", "files": [ { "name": "po.pdf", "blob_path": "agent-test/…" } ], "ticket": { "workflow_id": "…", "instance_id": "…", "activity_id": "…" } },
  "expected": { "decision": "approve" }, "tags": ["smoke"], "notes": "…" }
```

`test_set` defaults to `Saved from the run panel` and is created by name when missing. `inputs` may only hold `message`, `files`, `ticket`, `fields` and must not be empty. A case with the same name in the set answers 409 `case_exists`. `expected` is the output the builder edited (optional). Stored in `agents.test_case` with `source = "run_panel"`; the evaluation runner reads the same table.
