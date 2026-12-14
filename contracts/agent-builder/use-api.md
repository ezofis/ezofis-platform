# Use-it API: start a workflow with an agent, add it to a workflow, where it is used (slice A2)

What the agent's **Use it** tab (web slice W3) and, later, MCP tools call after an agent is published (design: "Agents module: screens, flows, APIs
and build slices", sections 3.3, 4 and 8; decision 8 of Seth, 2026-11-24; phase 4 plan addendum A1). Every action is one route with the same
permission check the MCP tool will use. Paths are under `/api/agent-builder` (the .NET API). The workflow is built and saved **in the .NET workflow
module** through the same create and update commands the workflow editor uses (`POST /api/workflows`, `PUT /api/workflows/{id}`), so a workflow made
here is stored, validated and synced exactly like one saved from the editor. JSON is **camelCase** (these are .NET answers, like the workflow-copy
routes). Fixtures: `fixtures/use/*.json`.

| Route | Route key (default action) | Also needs | MCP tool |
|---|---|---|---|
| `POST agents/{slug}/use/new-workflow` | `use.new-workflow` (`view`) | the workflow create right | `agent_use_new_workflow` |
| `POST agents/{slug}/use/attach` | `use.attach` (`view`) | the workflow edit right | `agent_use_attach` |
| `GET agents/{slug}/use/where-used` | `use.where-used` (`view`) | - | `agent_where_used` |

**Workflow rights.** The workflow create and edit routes need the tenant `Admin` role (policy `Admin`); the two write routes here check the same
policy for the signed-in user, so nobody can make or change a workflow here that they could not make or change in the editor. A caller with the
agent action but without the workflow right gets `403 workflow_forbidden`. Route actions are configuration like every Agent Builder route
(`AgentBuilder__RouteActions__use.attach=view,edit` tightens it).

**Audit.** Both write routes log one line (user id, tenant, route, agent, workflow id, step id, correlation id; never form values or agent output),
like every Agent Builder write. The workflow's own history is the ordinary workflow save.

## Errors
`{ "error": "<code>", "message": "<plain sentence>", ... }`. A refused attach or start never saves anything.

| Status | `error` | When |
|---|---|---|
| 403 | `forbidden` (+ `action`) | the caller lacks the agent action of the route |
| 403 | `workflow_forbidden` | the caller may not create or change workflows |
| 404 | `agent_builder_disabled` / `not_found` | module off for the tenant; unknown agent |
| 404 | `workflow_not_found` / `step_not_found` | attach: unknown or deleted workflow; `afterStepId` is not a step of it |
| 409 | `agent_not_published` | the agent has no live version yet: a workflow step always runs the live version ("latest"), so publish first |
| 409 | `workflow_name_taken` | `name` was given and another workflow already has it (nothing is renamed or overwritten) |
| 409 | `workflow_is_live` | attach to a published workflow without `confirmLive: true` (the new step would run on new requests at once) |
| 422 | `invalid` (+ `issues[{path, message}]`) | bad body, or the workflow that would be saved does not pass the checks below; `issues` say what and where in plain words |
| 503 | `workflows_unavailable` | the workflow module is not available in this API host |

## Checks (the same for both write routes)
The workflow that would be saved is checked **before** anything is stored; any error is a `422 invalid` with plain-language `issues`:
* it reads as a workflow definition (the editor's format) and passes the workflow SLA settings check the save runs;
* block and rule ids are unique, every rule joins two existing steps, there is one start and at least one end, every step except an end has a way out,
  every step can be reached from the start;
* every Agent step passes the Agent-step checks of the editor (`validateAgentNode` in the web app): an agent is chosen, every outcome and the failure
  route point to a way out of that step, inputs have a name and a source (`ticket.*` or `form.<control>`), the confidence thresholds are in order,
  every form mapping row has an output and a control that is on the form (table columns included);
* **attach only**: nothing that was there before changes. Every step keeps its settings, every rule keeps its id, label and start; the one rule the
  new step is put on keeps its id and label and now ends at the agent step; every step that could be reached before still can; checks that already
  failed before the attach are not counted against it (an existing problem never blocks adding a step, and the attach never adds one).

## `POST agents/{slug}/use/new-workflow`
Body (`fixtures/use/new-workflow.request.json`): `{ "name"?: string }`, 1 to 120 characters. Without `name` the server uses "<agent name> workflow"
and, when that is taken, the first free "<agent name> workflow (2)", "(3)", ...

What it makes (decision 8; nothing is published):
1. **A start form** "<workflow name> form" (published, so the workflow can use it), with one panel **"Request"**: one text field per input the
   agent declares (`inputs.fields` of the live version; a field is usable when it is a simple name, letters, digits and `_`, not `files`,
   `steps` or `documents`; at most 30), plus a **file upload** "Documents" when the agent reads documents. When no declared field is usable the
   panel has a **file upload** "Documents" and a **long text** "Request" (the agent gets it as `message`). A second panel **"Agent result"** has one
   field per top-level text, number or yes/no output of the agent (at most 30), each filled by the agent step.
2. **A workflow** in **draft** (`publishOption: DRAFT`), started by that form, with four steps:
   `Start` (form submission) → **the agent step** (`agentSlug`, `versionPolicy: latest`, inputs mapped from the form fields, files from the
   upload, output mapped to the "Agent result" fields) → **`Review`** (a person: the caller, with Approve and Reject) → `End`.
   Every agent outcome and the failure route (`onFailed.policy: route_to_review`) go to Review, so a person sees every result.
3. If the workflow save refuses (for example a name taken a moment ago), the start form made for it is removed again and the answer is
   `422 invalid`.
4. Answer `201` (`fixtures/use/new-workflow.response.json`): the workflow and form ids, `editorUrl` (`/workflow-builder/{workflowId}`, the editor
   opens it), the steps, the agent step's id and the input and output mapping in plain words, and `notes` for anything the user should check.

## `POST agents/{slug}/use/attach`
Body (`fixtures/use/attach.request.json`): `{ "workflowId": guid, "afterStepId": string, "ruleId"?: string, "stepName"?: string, "confirmLive"?: bool, "etag"?: string }`.
  `etag` (or an `If-Match` header) is the workflow's entity tag ([`../workflows/design-api.md`](../workflows/design-api.md)): when given and no
  longer current the answer is `409 stale_etag` with `current_etag` and nothing is saved. The answer carries the new `etag`.
* The agent step is put **on the way out of `afterStepId`**: the rule `ruleId` (or the step's only way out when it has one) now ends at the new
  agent step, and a new rule "Continue" goes from the agent step to where that rule went. When the step has several ways out and no `ruleId` is
  given the answer is `422 invalid` naming them (`fixtures/use/attach.error.choose_rule.json`). An end step has no way out: `422 invalid`.
* The agent step: `versionPolicy: latest`; **input mapping suggested** from the workflow's start form (a declared input whose name matches a form
  field's label or id, ignoring case and punctuation) and, for e-mail workflows, `ticket.subject|body|from`; when `afterStepId` is itself an Agent
  step its result is passed as `inputs.steps.previous`. **Output mapping suggested** onto the workflow's form by the same suggestion the editor uses
  (`mapping/suggest`). Every outcome continues on the new rule. Failure: `onFailed.policy: stop` (the request stays on the agent step with a comment
  and can be run again), or, when the agent has no decision field, `route_to_review` on the "Continue" rule so finished runs go on.
* A **published** workflow is changed live (new requests run the step at once): the request must say `confirmLive: true`, else `409 workflow_is_live`
  (`fixtures/use/attach.error.live.json`). Requests already in the workflow keep moving on their current steps.
* Answer `200` (`fixtures/use/attach.response.json`): `workflowId`, `stepId`, `ruleId` (the new "Continue" rule), `editorUrl`, `live`, the input and
  output mapping, `unmappedInputs` (declared inputs nothing was found for, in plain words) and `notes`.

## `GET agents/{slug}/use/where-used`
Answer (`fixtures/use/where-used.response.json`): `{ count, steps: [...] }` with one row per **agent step** (not per workflow) that runs this
agent or a workflow's own copy of it (edit scope, `workflow-copy-api.md`): `workflowId`, `workflowName`, `workflowLive`, `stepId`, `stepName`,
`versionPolicy` (`latest` or `pinned`), `pinnedVersion`, `scope` (`shared`: the step runs the agent everyone shares; `own_copy`: the step runs this
workflow's own copy, `copySlug` says which). `count` is the number of workflows. Deleted workflows are not listed. At most 1000 workflows are read
and 200 rows returned (`truncated: true` then).

A workflow whose start form has the Conversational layout and names the agent also counts, here and in `used_by` (so such an agent cannot be deleted while in use): one row with `stepId: "chat-form"`, `stepName: "Conversational form"`, `versionPolicy: "latest"`, `scope: "shared"`. That row also carries `formId`, the start form, so Try it can fill the same one.
