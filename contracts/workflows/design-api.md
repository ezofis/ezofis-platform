# Workflow design API (step level)

Plain, step-level changes to a workflow, for the MCP `workflow_design` toolset and any other client that should not write the editor's JSON.
Design: [`docs/architecture/mcp-server-design.md`](../../docs/architecture/mcp-server-design.md) 7.1 and 9.1. Code:
`Workflow.Application/Design/*`, `Api/Controllers/WorkflowDesignController.cs`. Tools: `services/mcp/src/guided/workflow.ts`.

All routes need a signed-in tenant user; every route except `step-types` needs the `Admin` policy. Bodies and answers are **snake_case**.

## Entity tag
`etag` is a hash of the stored designer JSON. `GET /api/workflows/{id}/design` answers it (body and `ETag` header); `GET /api/workflows/{id}`
sends the same `ETag` header. Every design write needs it as `If-Match` (without it: `422 invalid`, path `etag`). A stale one is
`409 stale_etag` with `current_etag`, and nothing is stored. `PUT /api/workflows/{id}`, `POST /api/workflows/{id}/publish` and
`POST /api/agent-builder/agents/{slug}/use/attach` (also body `etag`) accept it **optionally**.

Design writes to one workflow are serialized inside one API instance. Across instances, and against the editor's `PUT` without `If-Match`,
the last write wins.

## Routes
| Route | Body | Answer |
|---|---|---|
| `GET /api/workflows/design/step-types` | | `{types: [{type, title, what_it_does, ways_out, settings_schema, assignable, addable}], note}` |
| `POST /api/workflows/design` | `{name, description?, start: {kind: form\|document\|email\|manual, form_id?, repository_id?}}` | `201` the design (below), a **draft** with `start` -> `end` |
| `GET /api/workflows/{id}/design` | | `{workflow_id, name, state: draft\|published, live, etag, start: {initiate_using, form_id}, form_fields, steps, issues, open_requests, editor_url}` |
| `POST .../design/steps` | `{type: approval\|condition\|end, name, after_step_id, way_out?, settings?, assignees?}` | `{step, etag, issues, live}` |
| `PATCH .../design/steps/{stepId}` | `{name?, settings?}` | `{step, etag, issues, live}` |
| `DELETE .../design/steps/{stepId}?reconnect=true` | | `{removed, etag, issues, live}` |
| `POST .../design/steps/{stepId}/move` | `{after_step_id, way_out?}` | `{steps, etag, issues, live}` |
| `POST .../design/connections` | `{from_step_id, way_out, to_step_id}` | `{connection_id, etag, issues, live}` |
| `DELETE .../design/connections/{connectionId}` | | `{removed_connection_id, etag, issues, live}` |
| `PUT .../design/steps/{stepId}/assignees` | `{assignees: [{kind, id?, field?}], policy?}` | `{assignees, policy, etag, issues, live}` |
| `POST .../design/validate` | `{changes?: [{op, ...}]}` or none | `{ok, issues, etag, live, name, open_requests, refusal?}`; stores nothing |
| `POST .../design/preview` | `{sample?: {fields?, decisions?}}` | `{path: [{step_id, name, type, assignees_resolved, way_out_taken, why}], ends_at, warnings}`; creates nothing |

A step is `{step_id, type, name, settings, assignees, ways_out: [{way_out, to_step_id, connection_id}]}`.
`validate` `changes[].op`: `step_add`, `step_update`, `step_remove`, `step_move`, `connect`, `disconnect`, `assignees_set`, with the fields of
the matching route plus `step_id` / `connection_id`. `refusal` (`{status, error, message}`) is present when the stored workflow cannot be published.

## Errors
`{error, message, issues?: [{path, message}], current_etag?}`

| Status | `error` | When |
|---|---|---|
| 404 | `workflow_not_found`, `step_not_found`, `connection_not_found`, `form_not_found` | |
| 409 | `stale_etag`, `workflow_name_taken` | |
| 422 | `invalid` | The change is refused; nothing is stored |
| 422 | `no_design` | The workflow has no stored editor JSON |
| 422 | `has_issues` | Publish while the checks report errors (`issues` in the shape below) |

## Issues
`{step_id, code, text, fix, severity: error|warning}`. The same checks run for `design`, `validate`, every write and publish.
Codes: `unreadable`, `sla`, `step_id`, `bad_connection`, `start`, `no_end`, `no_way_out`, `no_path_to_end`, `unreachable`,
`duplicate_way_out` (warning), `no_assignees`, `assignees` (warning), `unknown_field`, `form_required`, `repository_required`,
`mailbox` (warning), `condition_way_out`, `condition_incomplete`, `agent_step`.

## Rules
* A draft may have errors. A **published** workflow may not gain one: such a write is `422 invalid` and nothing is stored.
* A write never publishes or unpublishes: the stored publish option is set from the workflow's real state.
* Form first: settings that read form fields (condition rules, a `form_field` assignee) are refused while the workflow has no form.
* Add: the new step goes on a way out of `after_step_id`; what that way led to follows the new step. An `end` goes only on a way out that is not connected.
* Condition ways out are `SATISFIED` and `NOT SATISFIED`; conditions live on condition steps, not on connections.
* Every design write lays the steps out left to right (hand-placed positions are replaced). `use/attach` never moves existing steps.
* Publish: `POST /api/workflows/{id}/publish` runs the checks first. A workflow without stored editor JSON publishes as before.

## Not supported
* Assignee kinds `role`, `initiator`, `manager_of_initiator`; policies `all` and `majority`; `escalate_*`. The workflow engine does not act on
  them today, so they are refused instead of stored.
* Adding agent steps here (use `agent_use_attach`) and adding or configuring other editor step types (they can be renamed, moved, removed and connected).
* The checks do not ask the agents service whether an agent step's agent is published, and cannot see an e-mail workflow's mailbox.
