# MCP tools for the Agent Builder (Agents module, slice M0)

**Status: contract only (2026-11-24).** No MCP server exists yet. This document is what the later MCP server implements, so that coding
agents (Claude, Codex, Copilot and others) can build and configure EZOFIS agents the way a person does on the Agents screens: create an
agent, edit instructions, skills, rules, checks, tables and tools, change settings, use Try it, run evaluations, publish, go back to an
earlier version and attach the agent to a workflow.

Files:
* this document: rules for every tool (auth, tenant, permissions, confirmation, long-running calls, errors), the catalogue, a worked
  example and the backlog of API gaps;
* [`mcp-tools.json`](mcp-tools.json): the 84 tools in the shape of an MCP `tools/list` result (`name`, `title`, `description`,
  `inputSchema` as JSON Schema 2020-12, `annotations`) plus `_meta["ezofis/agent-builder"]` with the HTTP method and route, the route key,
  the Agent Builder action, the safety class, the confirmation rule and whether the call uses model tokens. **The two files change
  together.** Output shapes are the existing route contracts and fixtures, linked per group below; this contract adds none.

Design: "Agents module: screens, flows, APIs and build slices", sections 0 (rule: every UI action is one HTTP route), 4 (API per screen as
MCP-ready tools) and 5 (permissions). Every route below was checked against `origin/main` at 08cce7cc
(`services/api/src/Api/Controllers/AgentBuilder*.cs`, `AgentBuilderOptions.cs`, `AgentBuilderLifecycleRoutes.cs`).

## 1. Principles

1. **One tool, one route, the same check.** A tool calls the .NET API route the screen calls (`/api/agent-builder/...`), with the caller's
   own token. The API's flag, tenant allow-list and route-action check (`AgentBuilder:RouteActions` through `AgentBuilderAuthorizer`) decide
   what is allowed. The MCP server never calls the agents service directly and never holds a gateway key, so it cannot do more than the
   person could do in the browser.
2. **No logic only in the MCP server.** Readiness, plain-language reasons, validation, the gate and the admin-only filtering come from the
   API. The server adds only: the confirmation step (section 5) and the polling helper `job_wait` (section 6). Files never pass through the
   model: sample files come through the MCP server's upload sessions (`file_upload_start` / `file_upload_finish` with target
   `agent_test_file`; design `docs/architecture/mcp-server-design.md` section 8).
3. **Plain language by default.** Answers are passed through as the API gives them. The API already removes model names, tokens, cost
   and run ids for callers who are neither a Tenant Admin nor EZOFIS staff (`AgentRunVisibility`, the `admin` blocks of the evaluation
   API). The MCP server must not add them back from anywhere else.
4. **Drafts are safe, live changes are explicit.** Tools that change what live runs, workflows or other users get are marked and need a
   person's confirmation (section 5).

## 2. How a tool maps to its route

| Topic | Rule |
|---|---|
| Base path | `{EZOFIS base URL}/api/agent-builder/` + the route in the catalogue. `{slug}`, `{id}`, `{name}`, `{kind}` path parts come from the tool input of the same name (`kind: table` -> `tables`, `kind: rules` -> `rules`). Inputs listed under `query_params` in the JSON go to the query string; everything else, except `confirm`, `slug`/ids used in the path and `etag`, is the JSON body. An input named `body` is not nested: its fields are body fields, next to any other body input such as `note` |
| ETags | Definition writes need the head ETag (`v<n>-<hex>`, from `agent_draft_get` or the last save answer); table and rule-set writes need `r<n>`. The tool takes it as `etag` and the server sends it as `If-Match` (DELETE: also `?etag=` for data routes). The server **never** fetches a fresh ETag by itself to make a write go through: a `409 stale_etag` means someone else saved, and the client must re-read and merge |
| Casing | Answers are passed through unchanged. Most are snake_case (agents service bodies). camelCase: `agents_list`, `agent_versions`, `agent_test_run`, `agent_run_history`, the three `use` tools, and the workflow-copy routes. Tool **inputs** use the casing of the route body (so `agent_use_attach` takes `workflowId`) |
| Result | Success: MCP `structuredContent` = the API body, `content` = one short text line (the `headline`, `summary` or `ran.label` when the body has one, else "Done."). Error: `isError: true`, `structuredContent` = `{status, error, ...body}` (section 8). Errors are tool results, not protocol errors, so the coding agent can read and recover |
| Ids | The MCP client only ever sees ids the API returns (slugs, version ids, test set and case ids, evaluation ids, session ids, workflow ids). Run ids appear only for admins and staff |
| Tenant | Never a tool input (section 3) |

## 3. Authentication and tenant scoping

### What exists on main
| Credential | How it works | Usable by an MCP client today? |
|---|---|---|
| **User sign-in token** (Bearer JWT from `/api/auth/...`, issuer `Ezofis`, claims `tid`, role, optional `amr=mfa`) | What the browser uses. Short-lived, refreshed with a refresh token. `X-Tenant-Id` picks one of the user's organizations | Yes, technically: a local MCP server could sign in as the person. Not recommended: it means handling a password or a refresh token in a coding tool |
| **API key** (`X-API-Key: pg_...`, made on the API Playground page, `docs/development/PLAYGROUND.md`) | Per user and organization, `read` or `read-write`, expiry up to 365 days, revocable, 60 calls a minute, every call logged. `PlaygroundApiKeyMiddleware` swaps it for a normal short-lived token of the key owner and sets `X-Tenant-Id` to the key's organization, so roles and permissions are the owner's | **No.** Keys may call only `[PublicApi]` endpoints, and no `/api/agent-builder/*` route is public (403 "not part of the public API"). Read-only keys allow GET only, but several read-only Agent Builder calls are POSTs. Gap **G-01** |
| **Service token** (`svc=agents`, from `POST /api/internal/service-token` with `X-Service-Key`) | The agents service's own identity for calling back into the API, limited by `ServiceRouteGuard` | **Never** for MCP clients: it is not a person, has no Agent Builder actions and must stay internal |

### Target (what the MCP server implements)
* The MCP client holds an **API key with the new scope `agent-builder`** (read-write) or **`agent-builder:read`** (gap G-01 for the API
  change). The person creates it on the API Playground keys page, signed in, as today. The MCP server sends it as `X-API-Key`; the key is
  never logged and never forwarded further (as today).
* The key decides the **organization**: the middleware already replaces any `X-Tenant-Id` with the key's tenant. The MCP server has no
  tenant parameter on any tool and never takes a tenant id from model output. One MCP connection = one organization; a person working in
  two organizations configures two connections with two keys.
* The key acts **as its owner**: the same role actions (`view`, `create`, `edit`, `delete`, `approve`, `export`, `manage`), the same
  admin-only visibility (a Tenant Admin's key sees `admin` blocks; anyone else's does not), and the owner's name in every audit row
  (gap G-15 adds "via MCP key <hint>"). Revoking the key or changing the owner's role takes effect within a minute
  (`Playground:KeyCacheSeconds`).
* A remote MCP server hosted by EZOFIS may later use OAuth 2.1 as in the MCP authorization spec instead of keys (gap G-26). The rule stays
  the same: the token belongs to one person in one organization.
* The MCP server calls `agent_builder_status` when a session starts. If `enabled` or `tenantAllowed` is false, or
  `features.agentsModule` is false, it lists no other tool and says "Agents are not enabled for your account". Otherwise it may hide tools
  whose `action` the caller does not hold (`permissions`), to keep the tool list short. The API still checks every call.

### Tenant users and EZOFIS staff
| | Tenant user (any role) | EZOFIS staff |
|---|---|---|
| Who | A user of the organization, with the role actions of category `agent-builder` | `PlatformStaff` (named email or staff-tenant admin, tokens issued by EZOFIS, optionally two-step sign-in required) |
| Actions | The union of their roles' actions; defaults after the role split (`settings-api.md` section 6): admin roles all seven, `TenantUser` view, create, edit, export, approve | All actions, and the technical detail of runs |
| Through an MCP key | Supported (target above) | **Not supported in the first release.** A key token carries no `amr=mfa`, so with `PlatformStaff:RequireTwoFactor=true` the key owner is not staff; and the key pins one organization, so staff cannot act for a customer. Staff-only routes (`staff/role-split`, starter installs) have no MCP tool. Gap G-16 |

## 4. Permissions

The action each tool needs is the action of its route key (`_meta.action` in the JSON; defaults from `AgentBuilderRoutes.DefaultActions`
and `AgentBuilderLifecycleRoutes.DefaultActions`, configurable per tenant deployment with `AgentBuilder__RouteActions__<key>`). An unknown
route key needs `manage` (closed by default). Summary, matching design section 5:

| Action | Tools |
|---|---|
| signed in | `agent_builder_status` |
| `view` | `agents_overview`, `agent_get`, `agent_versions`, `templates_list`, `template_get`, `agent_run_get`, `agent_run_history`, `evaluations_list`, `agent_publish_readiness`, `settings_get`, `agent_where_used`; `agent_use_new_workflow` and `agent_use_attach` (plus the workflow `Admin` policy, checked in code: `403 workflow_forbidden`) |
| `create` | `agent_create`, `agent_import_check`, `agent_import`, `template_install`, `agent_test_run`, `agent_try`, `agent_try_turn`, `agent_try_get`, `agent_try_end` |
| `edit` | everything that reads or writes the definition, tables, rule sets, checks, tools, test sets and cases, evaluations (start, results, why), `agent_update`, `agent_rollback`, `agent_publish` (decision 2: anyone who may edit may publish once the gate passes) |
| `export` | `agent_export` |
| `delete` | `agent_archive`, `agent_restore`, `agent_delete` |
| `manage` | `agent_gate_set`, `agent_tool_settings_set`, `settings_set`, `agent_policy_get`, `agent_policy_set`; `agent_run_get` with `detail: full` (view + manage) |

`edit` is needed to **read** the definition (it contains instructions, skills and rules text); a `view`-only key sees the list, readiness,
results in plain words and where the agent is used, nothing more.

## 5. Safety: confirmation and the draft/publish gate

### Safety classes (`_meta.safety` and `_meta.confirm`)
| Class | Meaning | Confirmation | Tools |
|---|---|---|---|
| `read` | Reads only (some are POSTs that compute something: compile, test, estimate, import check) | never | 43 tools |
| `test` | Test runs, try sessions, evaluations: write run records, may use model tokens, never touch a ticket, a workflow or a live version | never (but see "Cost" below) | `agent_try`, `agent_try_turn`, `agent_try_get`, `agent_try_end`, `agent_test_run`, `evaluation_start`, `evaluation_cancel` |
| `draft` | Changes drafts, test data, names, or makes something new that is not live | never | `agent_create`, `agent_import`, `template_install`, `agent_update`, `agent_try_save_case`, test set and case writes (except set delete), `agent_policy_set` (can only make publishing stricter), `agent_use_new_workflow` (a **draft** workflow) |
| `draft_or_live` | A save of the definition or its data. **With the evaluation gate on it is a draft; with the gate off it is live at once** for every workflow that uses the agent | when the save would be live | `agent_section_set`, `agent_definition_put`, `agent_tool_set`, `agent_tool_delete`, `agent_data_create`, `agent_data_save`, `agent_data_rows`, `agent_table_paste` (with `apply`), `agent_table_rename`, `agent_data_delete`, `agent_data_rollback` |
| `live_if` | Live only when the target is live | when the workflow is published | `agent_use_attach` |
| `live` | Changes what live runs, workflows or the whole account do | always | `agent_publish`, `agent_rollback`, `agent_archive`, `agent_restore`, `agent_gate_set`, `agent_tool_settings_set`, `settings_set`, `agent_data_publish` |
| `destructive` | Removes something that cannot be brought back | always | `agent_delete`, `test_set_delete` |

### The confirmation protocol
(Amended by the MCP server design, section 5.4, in slice S7: `confirm` is a token string, no longer `true`.)
A tool that needs confirmation takes `confirm: string`. Without a valid token the server **changes nothing** and answers (not an error)
with:

```json
{ "needs_confirmation": true,
  "action": "agent_publish",
  "safety": "live",
  "summary": "Publish version 4 of Purchase request triage. Ready to publish. The 2 workflows that use it run this version at once.",
  "facts": { "agent": { "name": "Purchase request triage", "etag": "v4-1f2e...", "used_by": { "count": 2 } },
             "readiness": { "headline": "Ready to publish.", "version": { "id": "...", "number": 4 }, "etag": "v4-1f2e..." } },
  "confirm_token": "v1....",
  "expires_at": "2026-11-27T10:10:00Z",
  "how_to_confirm": "Show the summary to the person. Only if they agree, call agent_publish again with the same input and confirm: \"<confirm_token>\"." }
```

The token is an HMAC over the key, the tool, the exact arguments and the facts, valid 10 minutes. A changed argument answers
`409 confirmation_mismatch`, an old token `409 confirmation_expired`. At confirm time the server reads the facts again; if they changed
it answers a new `needs_confirmation` with `facts_changed: true` instead of acting.

Each confirming tool carries its summary and facts in `_meta["ezofis/agent-builder"]`: `confirm_summary` (placeholders are inputs or
`fact.path`), `confirm_facts` (`[{as, route: "GET /api/...", fields}]`: read calls the server makes first, keeping only `fields` so that
figures that move on their own, such as runs in the last 30 days, do not change the facts) and, for `agent_publish`, `if_match_fact`
(the `readiness.etag` the person was shown goes to the API as `If-Match`, gap G-13). Most tools read `GET agents/{slug}` (gap G-02: name,
`etag`, `save.mode`, `used_by.count`). Where the MCP client supports **elicitation**, the server asks the person directly instead of
returning `needs_confirmation`.

Rules for the server:
* `draft_or_live` tools: before the write, the server reads `GET agents/{slug}/draft/settings` (`mode`). `mode: draft` -> write without
  confirmation. `mode: live` -> confirmation, and the summary says "This saves straight to live: the evaluation gate is off for this agent".
  The read and the write are two calls, so an admin could switch the gate in between: the server sends `X-Expect-Save-Mode: draft` on a
  write it did not ask about, and the API then refuses a save that would be live (`409 save_would_be_live`, nothing stored; gap G-14). The
  server turns that refusal into a new `needs_confirmation`. The answer's `outcome` (`published`, `draft`, `unchanged`) is always shown.
* `agent_use_attach`: the API itself refuses a live workflow without `confirmLive: true` (`409 workflow_is_live`). The server sets
  `confirmLive` only from `confirm`; the coding agent never sends `confirmLive`.
* `confirm` is a speed bump for the person, not a security control: the model can set it. What protects the account is the permission
  check and the evaluation gate on the server. Clients should still show confirmation calls to the person (most MCP clients do for tools
  with `destructiveHint: true`, which every `draft_or_live`, `live_if`, `live` and `destructive` tool has).

### How the gate applies to MCP calls
* Agents created, imported or installed through these tools start **gated** (`settings-api.md` section 5): every save stays the one open
  draft (edited in place, so history does not fill up) until an evaluation passes and someone publishes. The coding agent can iterate
  freely; nothing reaches live requests.
* `agent_publish` is refused (`409 publish_gate_failed`) unless the newest evaluation of exactly this content passed the account's rules
  (correct decisions, important cases, minimum cases for a first version, tightened per agent). Any later edit makes the evaluation out of
  date. The MCP server explains a refusal with `agent_publish_readiness` (plain reasons and the next action), not with the technical
  reasons of the 409.
* Agents that were live before the module (gate off for them) save straight to live: that is exactly the `draft_or_live` case above.
  The server should suggest `agent_gate_set` to an admin when `gate_off_for_agent` is true.
* Table and rule-set **publish** (`agent_data_publish`) is not evaluation-gated today (gap G-17), so it is always `live` with confirmation.

### Cost
`agent_try`, `agent_try_turn`, `agent_test_run`, `evaluation_start` and `agent_tool_test` (with `run: true` for agent tools) use model
tokens of the account (`_meta.uses_model_tokens`). The server calls `evaluation_estimate` before `evaluation_start` and puts its
`time_text` (and, for admins, the token estimate and cap) in the answer. The API's own limits stay in force: one evaluation per agent at a
time, `429 too_many_evaluations`, `429 too_many_tries`, the account's token cap. `agent_tool_test` with `live: true` makes one real call to
an outside web service and works only when an administrator switched live testing on.

## 6. Long-running calls and polling

| Call | Behaviour | MCP pattern |
|---|---|---|
| `evaluation_start` | `202 {evaluation: {id, state: "running", progress}}`; a background job in the agents service | `job_wait {kind: "evaluation", id, params: {slug}}`, or poll `evaluation_get` (every 5 to 10 s) |
| `job_wait` | MCP-server core tool (design 5.6, 10.2), no route of its own: polls the job's status route every 5 s for up to `max_seconds` (default 60, max 120), sends MCP progress notifications (`progress: done`, `total`), returns the job when it ends, or the current state with `state: running` when time is up (call again). `evaluation_wait {slug, id}` of the first contract is kept as an alias (not listed) | Keeps each tool call short; no call blocks longer than 2 minutes |
| `agent_test_run` | Async: answers `{runId, status: "running", location}` | `job_wait {kind: "test_run", id}`, or poll `agent_run_get` |
| `agent_try`, `agent_try_turn` | A quick run answers at once; one slower than about 20 s answers `status: running` (stopped after 15 minutes) | Read it with `agent_try_get` every 5 to 10 s; on a client timeout do **not** retry blindly: read `agent_run_history` |
| Try sessions | Kept in the agents service's memory: 30 minutes after the last turn, at most 20 turns, owned by the person who started it; a restart ends them (`404 session_expired`) | Start a new session with `agent_try` |

Retries: `evaluation_start` takes `Idempotency-Key` (the MCP server sends one on every write): the same key from the same person within
10 minutes answers the evaluation it started (`replayed: true`), and `409 evaluation_running` names the running one in `evaluation:
{id, state, progress}` (gap G-04). Other writes are not retried by the server.

## 7. Tool catalogue

Columns: **Route** under `/api/agent-builder/`; **Action** as in section 4; **Safety** as in section 5. Input schemas are in
`mcp-tools.json`; the output is the route's answer as defined in the linked contract and its fixtures. Errors listed per tool are the
specific ones; every tool can also return the common errors of section 8.

### 7.1 Discovery (outputs: [`dotnet-endpoints.md`](dotnet-endpoints.md), [`lifecycle-api.md`](lifecycle-api.md), fixtures `responses/status.json`, `lifecycle/overview.get.json`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_builder_status` | `GET status` | signed in | read | - | `{enabled, tenantAllowed, features: {agentsModule, ...}, permissions}` | none (always 200) |
| `agents_overview` | `GET agents/overview` | view | read | `filter?`, `q?` | `{window_days, review_rate_basis, attention_threshold, counts, agents: [row]}`; row: slug, name, purpose, status, versions, `changes_waiting`, last run, `runs_30d`, `review_rate`, `needs_attention`, owner | - |
| `agent_get` | `GET agents/{slug}` (G-02) | view | read | `slug` | the list row (`slug, name, purpose, status, current_version, draft_version, changes_waiting, last_run_at, runs_30d, review_rate, needs_attention, owner, icon, updated_at`) + `kind, etag, head, live, pending_draft, save` + `used_by: {count}` (null when it could not be read); no section text | 404 |
| `agent_versions` | `GET agents/{slug}/versions` | view | read | `slug` | `{versions: [{id, number, state, publishedAt, note, contentHash}]}` | 404 |

### 7.2 Lifecycle and templates (outputs: [`lifecycle-api.md`](lifecycle-api.md), fixtures `lifecycle/*`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_create` | `POST agents` | create | draft | `name`, `purpose?`, `accepts?`, `kind?` | `201 {agent, version, etag}` | 409 `slug_exists` (+ `suggested_slug`), 422 `invalid` |
| `agent_import_check` | `POST agents/import?check=true` | create | read | `definition`, `format?` | `{ok, found, slug_taken, suggested_slug, issues, warnings}` | 422 `invalid` (bad body only) |
| `agent_import` | `POST agents/import` | create | draft | `definition`, `format?` | `201 {agent, version, etag, warnings}` | 409 `slug_exists`, 422 `invalid_definition` (+ `issues`) |
| `agent_export` | `GET agents/{slug}/definition` | export | read | `slug`, `version?`, `format?` | `{slug, version, format, filename, content}` | 404 |
| `agent_update` | `PATCH agents/{slug}` | edit | draft | `slug`, `name?`, `purpose?` | `{agent}` | 403 `shared_agent_edit_in_copy`, 422 |
| `agent_archive` | `POST agents/{slug}/archive` | delete | live | `slug`, `confirm_in_use?`, `confirm` | `{agent}` | 409 `in_use` (+ `used_by.count`), 403 `shared_agent_edit_in_copy` |
| `agent_restore` | `POST agents/{slug}/restore` | delete | live | `slug`, `confirm` | `{agent}` | 404 |
| `agent_delete` | `DELETE agents/{slug}` | delete | destructive | `slug`, `confirm` | `{deleted: true, slug}` | 409 `has_history` (archive instead), 409 `in_use` |
| `templates_list` | `GET templates` | view | read | - | `{templates: [{id, title, summary, category, accepts, gives_back}]}` | - |
| `template_get` | `GET templates/{id}` | view | read | `id` | template + `what_it_does`, `instructions`, `counts`, `suggested_slug` | 404 `template_not_found` |
| `template_install` | `POST templates/{id}/install` | create | draft | `id`, `name?`, `slug?` | `201 {agent, version, etag, template}` | 404 `template_not_found`, 409 `slug_exists` |

### 7.3 Definition: instructions, skills, rules, checks, formula tools, versions (outputs: [`draft-api.md`](draft-api.md), fixtures `draft/*`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_draft_get` | `GET agents/{slug}/draft` | edit | read | `slug` | editor view: `etag`, `head`, `live`, `pending_draft`, `save`, `writable_sections`, `sections`, `used_by` | 404 |
| `agent_section_get` | `GET agents/{slug}/draft/sections/{section}` | edit | read | `slug`, `section` | `{section, writable, etag, head, value}` | 404 unknown section. Sections: instructions, skills, rules, checks, formula_tools, output, limits, chat, starter_update (all writable), knowledge, tables, tools, records (read only) |
| `agent_section_set` | `PUT agents/{slug}/draft/sections/{section}` | edit | draft_or_live | `slug`, `section`, `value`, `note?`, `etag`, `confirm?` | `{etag, outcome: published\|draft\|unchanged, version, live, save, needs?, publish_blocked?, warnings?}` | 409 `stale_etag` (+ `current_etag`), 422 `etag_required`, 422 `section_read_only`, 422 `invalid` (+ `issues[{path, message}]`); `outcome: draft` + `needs: fixes` + `publish_blocked` is a stored edit that cannot be published yet |
| `agent_definition_put` | `PUT agents/{slug}/definition` (G-06) | edit | draft_or_live | `slug`, `definition` (YAML or JSON text, or an object), `format?`, `note?`, `etag`, `confirm?` | the section save answer + `found` (counts per section) | 409 `stale_etag` (+ `current_etag`), 409 `save_would_be_live`, 409 `archived`, 422 `etag_required`, 422 `invalid` (+ `issues[{path, message}]`; also when the definition's `agent` is another agent) |
| `agent_history` | `GET agents/{slug}/draft/history` | edit | read | `slug` | `{versions: [...]}` | - |
| `agent_diff` | `GET agents/{slug}/draft/diff` | edit | read | `slug`, `from?`, `to?` | diff per section | 404 `no_previous_version` |
| `agent_audit` | `GET agents/{slug}/draft/audit` | edit | read | `slug`, `limit?` | `{entries: [...]}` | - |
| `agent_rollback` | `POST agents/{slug}/draft/rollback` | edit | live | `slug`, `version`, `etag`, `note?`, `discard_pending_draft?`, `confirm` | `{etag, outcome, live, version}` (`draft/rollback.response.json`) | 409 `stale_etag`, 409 `pending_draft_exists`, 409 already live, 404 unknown version. With `discard_pending_draft` and the live version, only the draft is discarded (no new version) |
| `agent_gate_get` | `GET agents/{slug}/draft/settings` | edit | read | `slug` | `{evaluation_gate, source, mode, tenant_value, server_default, gate_off_for_agent, gate_scope}` | - |
| `agent_gate_set` | `PUT agents/{slug}/draft/settings` | manage | live | `slug`, `evaluation_gate`, `confirm` | same as get | 422 `invalid` |

The legacy `POST agents/{slug}/rollback` (no ETag) has no tool: `agent_rollback` always carries the ETag.

### 7.4 Checks (outputs: [`checks-api.md`](checks-api.md), fixtures `checks/*`)
Saving checks is `agent_section_set` with `section: checks` and the whole list (builder form preferred: the server recompiles it).

| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_checks_editor` | `GET agents/{slug}/draft/checks/editor` | edit | read | `slug` | `{etag, head, checks: [check + plain], fields, templates, operators, tables, rule_ids, ...}` | - |
| `agent_check_compile` | `POST agents/{slug}/draft/checks/compile` | edit | read | `slug`, `builder` | `{ok, when, expect, summary, applies_to, issues}` (200 even when not ok) | - |
| `agent_check_test` | `POST agents/{slug}/draft/checks/test` | edit | read | `slug`, `check`, one of `run_id`, `test_case_id`, `output` | `{valid, outcome, passed, explanation, plain, evidence, sample, ...}` | `valid: false` + `issues`, `sample_problem` (both 200) |
| `agent_check_samples` | `GET agents/{slug}/draft/checks/samples` | edit | read | `slug`, `limit?` | `{runs, test_cases}` | - |

### 7.5 Own tools: formula, web service, other agent (outputs: [`tools-api.md`](tools-api.md))
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_tools_get` | `GET agents/{slug}/draft/tools` | edit | read | `slug` | `{etag, head, builtin, formula, http, agent, other_kinds, settings, editor}` | - |
| `agent_tool_set` | `PUT agents/{slug}/draft/tools/{kind}/{name}` | edit | draft_or_live | `slug`, `kind`, `name`, `tool`, `required?`, `note?`, `etag`, `confirm?` | the section save answer + `tool` | 422 `invalid` (shape, sandbox refusal, unknown secret, unpublished or circular agent), 409 `stale_etag`, 422 `etag_required` |
| `agent_tool_delete` | `DELETE agents/{slug}/draft/tools/{kind}/{name}` | edit | draft_or_live | `slug`, `kind`, `name`, `etag`, `confirm?` | the section save answer | 404, 409 `stale_etag` |
| `agent_tool_test` | `POST agents/{slug}/draft/tools/{kind}/test` | edit | read (uses tokens with `run`; outside call with `live`) | `slug`, `kind`, `tool`, `inputs?`, `live?`, `run?` | formula: `{valid, ran, ok, result, error, steps, explanation, ms}`; http: + `preview` (never a secret), `blocked: live_test_disabled`; agent: `preview` or `{ran, ok, result, child_status, ...}` | always 200 for a bad tool or bad inputs |
| `agent_tool_settings_get` | `GET agents/{slug}/draft/tools/settings` | edit | read | `slug` | `{allow_insecure_http, live_test_enabled}` | - |
| `agent_tool_settings_set` | `PUT agents/{slug}/draft/tools/settings` | manage | live | `slug`, `allow_insecure_http?`, `live_test_enabled?`, `confirm` | same | - |

Built-in tools (`read_document`, `load_skill`, ...) cannot be switched on or off by any route: the `tools` section is read-only (gap G-05).

### 7.6 Tables, rule sets and documents (outputs: [`data-api.md`](data-api.md), fixtures `data/*`)
All go through the .NET catch-all `agents/{slug}/data/{**rest}` with its allow-list (`AgentBuilderDataController`). `kind: table` ->
`tables/...`, `kind: rules` -> `rules/...`. Rule **sets** here (rows with id, when, then, severity) are not the `rules` **section** of
7.3 (prompt text items).

| Tool | Route (`agents/{slug}/data/...`) | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_data_overview` | `GET overview` | edit | read | `slug` | `{tables, rule_sets, documents, templates, save}` | - |
| `agent_data_get` | `GET tables/{name}` / `rules/{name}` | edit | read | `slug`, `kind`, `name` | editor model with `etag` `r<n>` | 404 |
| `agent_data_create` | `POST tables` / `rules` | edit | draft_or_live | `slug`, `kind`, `body`, `confirm?` | the created table or rule set, and the definition save | 422 `invalid` (+ `issues` with row/column) |
| `agent_data_save` | `PUT tables/{name}` / `rules/{name}` | edit | draft_or_live | `slug`, `kind`, `name`, `body`, `note?`, `etag`, `confirm?` | `{outcome, revision, etag, ...}` | 409 `stale_etag`, 422 `etag_required`, 422 `invalid` |
| `agent_data_rows` | `POST tables/{name}/rows` / `rules/{name}/rows` | edit | draft_or_live | `slug`, `kind`, `name`, `ops`, `note?`, `etag`, `confirm?` | same | same |
| `agent_table_paste` | `POST tables/{name}/paste` | edit | draft_or_live (read with `apply: false`) | `slug`, `name`, `text`, `mode?`, `apply?`, `header?`, `note?`, `etag`, `confirm?` | counts and problems; a revision when applied | same |
| `agent_table_rows_search` | `GET tables/{name}/rows` | edit | read | `slug`, `name`, `q?`, `offset?`, `limit?` | rows page | - |
| `agent_table_rename` | `POST tables/{name}/rename` | edit | draft_or_live | `slug`, `name`, `new_name`, `confirm?` | `{..., still_mentioned_in}` | 409, 422 |
| `agent_data_delete` | `DELETE tables/{name}` / `rules/{name}` | edit | draft_or_live | `slug`, `kind`, `name`, `etag`, `confirm?` | removal answer (revisions kept) | 409 `stale_etag` |
| `agent_data_history` | `GET {tables\|rules}/{name}/history` | edit | read | `slug`, `kind`, `name` | revisions | - |
| `agent_data_diff` | `GET {tables\|rules}/{name}/diff` | edit | read | `slug`, `kind`, `name`, `from?`, `to?` | column and row changes | - |
| `agent_data_rollback` | `POST {tables\|rules}/{name}/rollback` | edit | draft_or_live | `slug`, `kind`, `name`, `revision`, `note?`, `etag`, `confirm?` | new revision | 409 `stale_etag` |
| `agent_data_publish` | `POST {tables\|rules}/{name}/publish` | edit | live | `slug`, `kind`, `name`, `revision`, `confirm` | published revision | 404, 409 |
| `agent_documents_list` | `GET documents` | edit | read | `slug` | documents with revision status | - |
| `agent_document_get` | `GET documents/{name}` (+ `revisions/{n}/chunks` with `revision`) | edit | read | `slug`, `name`, `revision?` | revisions, extracted text | 404 |
| `agent_variant_rules_test` | `POST variant-rules/{preview\|test}` | edit (route key `drafts.write`, writes nothing) | read | `slug`, `mode`, `body` | preview or derive result | 422 |

### 7.7 Try it, sample files and test runs (outputs: [`evaluation-api.md`](evaluation-api.md) "Try it", [`run-panel-api.md`](run-panel-api.md), [`run-visibility.md`](run-visibility.md))
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_try` | `POST agents/{slug}/draft/try` | create | test (tokens) | `slug`, `message?`, `fields?`, `files?`, `target?`, `form?` (chat agents, see chat-api.md) | `{try: {session, turn, ran: {target, version, label}, status, summary, output, checks, steps, follow_up_allowed, expires_in_minutes, admin?}}` | 409 `no_draft`, 409 `no_published_version`, 422 `invalid`, 429 `too_many_tries` |
| `agent_try_turn` | `POST agents/{slug}/draft/try/{session}/turns` | create | test (tokens) | `slug`, `session`, `message?`, `fields?`, `files?` | `{try}` | 404 `session_expired` |
| `agent_try_get` | `GET agents/{slug}/draft/try/{session}` | create | test | `slug`, `session` | `{try}` (`running`, or the answer) | 404 `session_expired` |
| `agent_try_end` | `DELETE agents/{slug}/draft/try/{session}` | create | test | `slug`, `session` | `{ended: true}` | 404 `session_expired` |
| `agent_try_save_case` | `POST agents/{slug}/draft/try/{session}/save-case` | edit | draft | `slug`, `session`, `name`, `test_set?`, `turn?`, `expected?`, `important?`, `notes?` | `201 {test_set, case}` | 409 `case_exists`, 404 `session_expired` |
| `agent_test_run` | `POST test-runs` | create | test (tokens) | `agentSlug`, `source`, `versionId?`, `message?`, `fields?` | `{runId, status, mode: async, location, ...}` | 404 `ticket_or_node_not_found`, 422 `bad_input`, 503 `engine_unavailable` |
| `agent_run_get` | `GET runs/{id}` | view (`full`: + manage) | read | `id`, `detail?` | `{run, record, trace}`, restricted (`restricted: true`, narrative only) for non-admins | 404 |
| `agent_run_history` | `GET agents/{slug}/run-history` | view | read | `slug`, `limit?` | `{runs: [...]}` | - |

Sample files never pass through the model (slice S7, closes G-08; the first contract's `agent_test_file_upload` with base64 is gone):
`file_upload_start {file_name, size_bytes, purpose: "agent_test_file"}` answers an upload URL and a `curl` line the client runs, then
`file_upload_finish {upload_id, target: {kind: "agent_test_file"}}` stores the file where `POST test-files` would (`agent-test/...`) and
answers `test_file: {name, path, size}`; `agent_try`, `agent_try_turn`, `agent_test_run` and `test_case_add` take `test_file.path` in
`files[].blob_path`. Up to 50 MiB a file; the finish checks the same Agent Builder gate as `test-files`. The upload-session routes are
`contracts/files/upload-sessions.md` (`FilesController`, slice S5, #700).

### 7.8 Test sets and cases (outputs: [`evaluation-api.md`](evaluation-api.md), fixtures `evaluation/*`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `test_sets_list` | `GET agents/{slug}/test-sets` | edit | read | `slug` | `{agent, test_sets: [{id, name, case_count, cases: [names]}]}` | - |
| `test_set_create` | `POST agents/{slug}/test-sets` | edit | draft | `slug`, `name`, `description?` | `201 {test_set}` | 409 `set_exists` |
| `test_set_update` | `PATCH test-sets/{id}` | edit | draft | `id`, `name?`, `description?` | `{test_set}` | 404 |
| `test_set_delete` | `DELETE test-sets/{id}` | edit | destructive | `id`, `confirm` | `{deleted: true, cases_deleted}` | 409 `set_in_use` |
| `test_set_cases` | `GET test-sets/{id}/cases` | edit | read | `id` | `{test_set, cases: [case]}` | 404 |
| `test_case_add` | `POST test-sets/{id}/cases` | edit | draft | `id`, `name`, `inputs`, `expected?`, `tags?`, `important?`, `notes?` | `201 {case}` | 409 `case_exists`, 422 `invalid` |
| `test_cases_import` | `POST test-sets/{id}/import` | edit | draft (read with `check`) | `id`, `format`, `content`, `check?` | `{check, created, skipped, problems, cases?}` | 422 `invalid` |
| `test_case_get` | `GET test-cases/{id}` | edit | read | `id` | `{case}` | 404 |
| `test_case_update` | `PATCH test-cases/{id}` | edit | draft | `id`, fields to change | `{case}` | 422 |
| `test_case_delete` | `DELETE test-cases/{id}` | edit | draft | `id` | `{deleted: true}` | 409 `case_in_use` |

### 7.9 Evaluation and publishing (outputs: [`evaluation-api.md`](evaluation-api.md), fixtures `evaluation/*`, `responses/publish.response.json`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `evaluation_estimate` | `POST agents/{slug}/evaluations/estimate` | edit | read | `slug`, `sets?`, `repeats?`, `version_id?` | `{cases, runs, version, time_text, cases_need_files, ready, problems, admin?}` | 422 |
| `evaluation_start` | `POST agents/{slug}/evaluations` (`Idempotency-Key`, G-04) | edit | test (tokens) | `slug`, `sets?`, `repeats?`, `version_id?` | `202 {evaluation: {id, state, progress}}`; a repeat with the same key: the same evaluation and `replayed: true` | 409 `evaluation_running` (+ `evaluation: {id, state, progress}`), 422 `no_cases`, 422 `cases_need_files`, 429 `too_many_evaluations` |
| `evaluations_list` | `GET agents/{slug}/evaluations` | view | read | `slug`, `limit?` | `{evaluations: [summary]}` | - |
| `evaluation_get` | `GET agents/{slug}/evaluations/{id}` | edit | read | `slug`, `id` | `{evaluation: {state, progress, version, out_of_date, meters, cases, admin?}}` | 404 |
| `evaluation_wait` | alias of the MCP server's `job_wait {kind: evaluation}` (not listed) | edit | read | `slug`, `id`, `max_seconds?` | as `evaluation_get` | as `evaluation_get` |
| `evaluation_cancel` | `POST agents/{slug}/evaluations/{id}/cancel` | edit | test | `slug`, `id` | `{evaluation}` | 404, 409 |
| `evaluation_case_why` | `GET agents/{slug}/evaluations/{id}/cases/{case_id}` | edit | read | `slug`, `id`, `case_id` | `{case, expected, got, result, summary, reasons, steps, suggestion: {text, tab}, admin?}` | 404 |
| `agent_publish_readiness` | `GET agents/{slug}/publish-readiness` | view | read | `slug` | `{state, can_publish, headline, version, reasons: [{code, text, action}], meters, evaluation, gate_enabled}` | 404 |
| `agent_publish` | `POST agent-versions/{version_id}/publish` (`If-Match`, G-13) | edit | live | `slug`, `version_id`, `evaluation_id?`, `etag?`, `confirm` | `{version, gate}` | 409 `publish_gate_failed` (+ technical `reasons`; show readiness instead), 409 `stale_etag` (+ `current_etag`: the agent changed after the person was shown it), 404 |

`slug` on `agent_publish` is for the confirmation facts (readiness, where used); the route itself takes the version id. The server
refuses to publish when `version_id` differs from `agent_publish_readiness.version.id` at confirmation time (content changed since).

### 7.10 Account settings and per-agent pass rules (outputs: [`settings-api.md`](settings-api.md), fixtures `settings/*`)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `settings_get` | `GET settings` | view | read | - | `{gate, thresholds, can_change, updated_at, updated_by, recent_changes?}` | - |
| `settings_set` | `PUT settings` | manage | live | `gate_enabled?`, `correct_decisions?`, `important_cases?`, `min_cases?`, `confirm` | same as get | 422 `invalid` |
| `agent_policy_get` | `GET agents/{slug}/publish-policy` | manage | read | `slug` | `{policy, tenant_defaults, effective}` | - |
| `agent_policy_set` | `PUT agents/{slug}/publish-policy` | manage | draft | `slug`, `min_critical_pass_rate`, `min_overall_match` | same as get | 422 `looser_than_tenant` (+ `field`, `minimum`) |

### 7.11 Use it (outputs: [`use-api.md`](use-api.md), fixtures `use/*`, camelCase)
| Tool | Route | Action | Safety | Input | Output | Specific errors |
|---|---|---|---|---|---|---|
| `agent_use_new_workflow` | `POST agents/{slug}/use/new-workflow` | view + workflow `Admin` | draft | `slug`, `name?` | `201 {workflowId, workflowName, formId, formName, editorUrl, published, agent, agentStepId, steps, inputs, outputs, notes}` | 403 `workflow_forbidden`, 409 `agent_not_published`, 409 `workflow_name_taken`, 422 `invalid`, 503 `workflows_unavailable` |
| `agent_use_attach` | `POST agents/{slug}/use/attach` | view + workflow `Admin` | live_if | `slug`, `workflowId`, `afterStepId`, `ruleId?`, `stepName?`, `confirm?` | `{workflowId, workflowName, stepId, stepName, afterStepId, ruleId, editorUrl, live, agent, inputs, outputs, unmappedInputs, notes}` | 403 `workflow_forbidden`, 404 `workflow_not_found` / `step_not_found`, 409 `agent_not_published`, 409 `workflow_is_live`, 422 `invalid` (for example "choose a rule": the ways out are named) |
| `agent_where_used` | `GET agents/{slug}/use/where-used` | view | read | `slug` | `{count, steps: [...], truncated?}` | - |
| `agent_copy_list` | `GET agents/{slug}/workflow-copies` | edit | read | `slug`, `workflowId?` | `{copies}` ([`workflow-copy-api.md`](workflow-copy-api.md)) | 400 `workflow_required` |
| `agent_copy_create` | `POST agents/{slug}/workflow-copies` | edit | draft | `slug`, `workflowId` | the copy | same |
| `agent_copy_update_from_shared` | `POST workflow-copies/{copySlug}/update-from-shared` | edit | draft | `copySlug` | the copy | 404 |
| `agent_copy_clone` | `POST workflow-copies/{copySlug}/clone` | edit | draft | `copySlug`, `workflowId` | the copy | 404 |
| `agent_copy_archive` | `POST workflow-copies/{copySlug}/archive` | edit | draft | `copySlug` | the copy | 404 |
| `agent_copy_promote` | `POST workflow-copies/{copySlug}/promote` | edit + Tenant Admin | live | `copySlug`, `note?`, `confirm` | the copy | 403 `forbidden` |
| `agent_mapping_suggest` | `POST mapping/suggest` | edit | read | `formId`, `agentSlug`, `versionId?` | `{mapping, unmappedOutputPaths, unmappedControls}` | 400 `form_and_agent_required` |
| `agent_mapping_validate` | `POST mapping/validate` | edit | read | `agentNode` | `{issues}` | 400 `agent_node_required` |

`agent_use_attach` also takes `etag?` (the workflow's, sent as `If-Match`; 409 `stale_etag`) and answers the new `etag`.

### 7.12 Routes with no tool in the first release
| Routes | Why not yet |
|---|---|
| `GET workflow-copies/{copySlug}` | Covered by `agent_copy_list` |
| Mapping editor screen: `mapping/form-schema`, `mapping/preview`, `GET runs?agentSlug=` | Only the editor needs them; see `agent_mapping_*` |
| `POST agents/{slug}/rollback` (no ETag) | Replaced by `agent_rollback` |
| `GET agents` (picker list) | `agents_overview` gives more |
| `GET agent-versions/{id}/summary` | Covered by `agent_draft_get` and `agent_export`; can be added as `agent_version_summary` (view) |
| `users/roles/{id}/agent-actions`, `staff/role-split` | Role administration and staff-only migration; never through a coding agent in the first release |

## 8. Common errors

The API's error body is passed through in `structuredContent` with the HTTP status added; `content` gets the plain sentence when the body
has one (`detail`, `message`, `headline`), else a sentence from this table.

| Status | `error` | Meaning for the client | What the client should do |
|---|---|---|---|
| 400 | (key middleware) | `X-API-Key` and `Authorization` both sent | MCP server bug |
| 401 | - | Key unknown, revoked, expired, or its owner can no longer sign in | Ask the person for a new key |
| 403 | `forbidden` (+ `action`) | The key owner lacks the action | Say which action is missing; never retry |
| 403 | "not part of the public API" / "read-only" (key middleware) | Gap G-01 not done yet, or a read key used for a write | Ask for an `agent-builder` read-write key |
| 403 | `workflow_forbidden`, `shared_agent_edit_in_copy` | See the tool | Explain; never retry |
| 404 | `agent_builder_disabled` | Module off for the organization | Stop; tell the person |
| 404 | `not_found`, `template_not_found`, `session_expired`, ... | Unknown or gone | Re-list; start a new try session |
| 409 | `stale_etag` (+ `current_etag`) | Someone saved in between | Re-read (`agent_draft_get` / `agent_data_get`), merge, write again with the new ETag. Never overwrite blindly |
| 409 | `slug_exists` (+ `suggested_slug`) | Name taken | Use the suggestion or ask |
| 409 | `publish_gate_failed` | The gate refused | Call `agent_publish_readiness`, follow `reasons[].action` |
| 409 | `evaluation_running` | One already runs (named in `evaluation`) | `job_wait {kind: evaluation, id: evaluation.id}` |
| 409 | other (`in_use`, `has_history`, `pending_draft_exists`, `workflow_is_live`, ...) | A rule of the route | Read `detail`; may need confirmation |
| 413 | - | Body too large | Split (for example import cases in parts) |
| 422 | `invalid` / `invalid_definition` (+ `issues[{path, message}]`) | Nothing was stored | Fix the named paths |
| 422 | `etag_required`, `section_read_only`, `looser_than_tenant`, `no_cases`, `cases_need_files`, `bad_input` | See the tool | Fix the input |
| 429 | `too_many_tries`, `too_many_evaluations`, key rate limit (`Retry-After`) | Limits | Wait `Retry-After` (or 60 s) |
| 503 | `agents_unavailable`, `engine_unavailable`, `workflows_unavailable` | A service is down; live workflows keep running on their published versions | Try again later |

Never in an error: keys, tokens, prompts, stack traces (the API already guarantees this; the MCP server adds nothing).

## 9. Worked example: the purchase-request triage agent, end to end

Synthetic data only. The person asked their coding agent: "Build an agent that triages purchase requests: approve small ones within
the category limit, reject what is not allowed, send the rest to a person; then put it in a workflow." The key belongs to a user with
view, create, edit and export (an editor), plus the workflow `Admin` role for the last step. When the purchase-triage template of slice W4
is merged, steps 2 to 4 can be `template_install` instead; this example builds it with tools to show them.

1. **Check access.** `agent_builder_status` -> `features.agentsModule: true`, `permissions` include `create`, `edit`.
2. **Write the definition and check it.** The coding agent writes YAML like `builtin/templates/message-triage.yaml`: `agent:
   purchase-request-triage`, `kind: decide`, inputs `fields: [amount, category, description]`, output `decision` (`approve`, `reject`,
   `needs_review`) plus `reason` and `limit`, routing `approve -> APPROVED`, `reject -> REJECTED`, `needs_review -> NEEDS_REVIEW`,
   instructions, one skill "tone" and one rule "when-unsure", tools `[submit_output]`.
   `agent_import_check {definition, format: "yaml"}` -> `ok: true`, `found: {skills: 1, rules: 1, ...}`, `slug_taken: false`.
3. **Create it.** `agent_import {definition, format: "yaml"}` -> `201`, `agent.slug: purchase-request-triage`, `version.number: 1`
   (`state: draft`), `etag: v1-...`. Nothing is live. (The output and inputs can only be set this way today: gap G-05.)
4. **Add the limits table.** `agent_data_create {slug, kind: "table", body: {name: "limits", key_columns: ["category"], text:
   "category\tlimit\ntravel\t5000\nsoftware\t1200\noffice\t800"}}` -> table created and declared in the definition. The save mode is
   `draft` (the agent was created through the module, so it is gated): no confirmation needed. Rule set "blocked categories"
   (`kind: "rules"`, row `{id: "R1", category: "purchase", when: "category is weapons or gift cards", then: "reject", severity: "block"}`)
   the same way.
5. **Add the budget tool.** `agent_draft_get` for the new `etag`. `agent_tool_test {kind: "formula", tool: budget_check, inputs:
   {amount: 6000, category: "travel"}}` -> `result: {status: "over", limit: 5000}`; with 4000 -> `ok`; with `yachts` -> `over` (no row).
   Then `agent_tool_set {kind: "formula", name: "budget_check", tool, required: true, etag}` -> `outcome: draft`, new `etag`.
   (`budget_check` is the tool of `tools-api.md` section 5.)
6. **Instructions and checks.** `agent_section_set {section: "instructions", value: "...call budget_check first; approve only when status
   is ok and no blocked rule applies...", etag}`. `agent_checks_editor` -> fields and templates; `agent_check_compile {builder: {v: 1,
   template: "value_in_list", params: {field: "output.decision", values: ["approve", "reject", "needs_review"]}}}` -> `ok: true`;
   a second check `required_when` (a reason is required when the decision is reject); `agent_section_set {section: "checks", value:
   [both], etag}`.
7. **Try it.** `agent_try {slug, message: "3 office chairs", fields: {amount: 450, category: "office", description: "3 office chairs"}}`
   -> `ran.label: "Running your draft (version 1), not live yet."`, `output.decision: "approve"`, checks passed. A second try with
   amount 6000 travel -> `needs_review`. `agent_try_save_case {session, name: "Chairs within limit", expected: {decision: "approve"}}`.
8. **Add test cases.** `test_set_create {name: "Purchase triage"}`; `test_cases_import {format: "csv", check: true, content:
   "name,amount,category,description,expected,important\nChairs,450,office,3 office chairs,approve,no\n..."}` -> 12 rows, no problems;
   the same call with `check: false` stores them (3 marked important).
9. **Evaluate.** `evaluation_estimate {}` -> `cases: 13`, `time_text: "about a minute"`, `ready: true`. `evaluation_start {}` -> `202`,
   `id`. `job_wait {kind: evaluation, id}` -> `state: completed`, `meters.correct_decisions.value: 0.85` (threshold 0.9). `evaluation_get` shows two
   cases `different`; `evaluation_case_why` on one -> "It answered *approve* where you expected *needs_review*", suggestion `{tab:
   "instructions", text: "Say what to do when the category has no limit."}`. The coding agent edits the instructions
   (`agent_section_set`), which makes the evaluation out of date, and runs `evaluation_start` + `job_wait` again -> 13 of 13 right.
10. **Publish.** `agent_publish_readiness` -> `state: passing`, `version.id`. `agent_publish {slug, version_id}` without `confirm` ->
    `needs_confirmation` ("Publish version 1 of Purchase request triage. No workflow uses it yet."). The person agrees; the call is repeated
    with `confirm: "<confirm_token>"` -> version 1 is live (the server sends the readiness `etag` it showed as `If-Match`).
11. **Use it.** `agent_use_new_workflow {slug, name: "Purchase requests"}` -> a **draft** workflow with a start form (Amount, Category,
    Description), the agent step, a review step, end, and `editorUrl` for the person to open and publish in the workflow editor.
    Later changes go through steps 5 to 10 again: drafts while editing, publish only after a passing evaluation and a confirmation.

## 10. Gap list (backlog for the MCP server and the API)

Each gap names what is missing, why an MCP client needs it, and a concrete proposal. "API" gaps need a change in `services/api` or
`services/agents` (with a contract update); "MCP" gaps are work in the MCP server only.

| # | Kind | Gap | Proposal |
|---|---|---|---|
| G-01 | API (blocker) | API keys cannot call `/api/agent-builder/*` (not `[PublicApi]`), and read-only keys allow only GET although several read calls are POSTs (`checks/compile`, `checks/test`, `tools/*/test`, `evaluations/estimate`, `agents/import?check=true`) | Add key scopes `agent-builder` and `agent-builder:read` to the Playground keys. `PlaygroundApiKeyMiddleware` lets a key with such a scope call `/api/agent-builder/**` without marking the routes `[PublicApi]` (which would publish their XML summaries in `llms.txt` and freeze them). For `agent-builder:read`, allow by route key: every route whose key's action is `view` or `export`, plus the read-only POSTs listed, never a write. The key-creation page explains the scope |
| G-02 | API | No single-agent read: `agents/overview?q=` is a text search in name and purpose, so `agent_get` has to filter | **Done (S7)**: `GET agents/{slug}`; `agent_get` calls it. `GET agents/{slug}` -> the overview row + `head`/`live` versions + `etag` + `save.mode` + `used_by.count` (view; no section text) |
| G-03 | API | "Improve instructions" (design section 4) has no route | `POST agents/{slug}/draft/instructions/improve {goal?}` -> `{proposed_text, diff}`, applies nothing, counted in usage (edit) |
| G-04 | API | `evaluation_start` has no idempotency key, and `409 evaluation_running` does not name the running evaluation | **Done (S7)**: as proposed; only a hash of the key and the person's id is stored. Accept `Idempotency-Key` (same key within 10 minutes answers the same evaluation); add `evaluation: {id, state, progress}` to the 409 body |
| G-05 | API | `inputs`, `output` (schema, routing, display), built-in `tools` (on/off, required), `model.params` and `on_failure` are read-only sections. An existing agent cannot get a new decision value, input field or `read_document` except by importing a new agent | Make `inputs`, `output`, `tools` writable sections with the same save rules (validated by the import loader; an output change marks every evaluation out of date and every workflow mapping is re-validated, warnings listed in the answer) |
| G-06 | API | A coding agent keeps the definition in a file; there is no "save this whole definition as the next draft" | **Done (S7)**: `PUT agents/{slug}/definition`, tool `agent_definition_put`. `PUT agents/{slug}/definition {definition, format, etag, note}` (edit): same check as import, stored as the open draft (gated) or a new version; `409 stale_etag`; refused fields as `issues` |
| G-07 | API | No single-case run; `evaluation_start` takes `sets` only (noted by W2b) | `case_ids` on `evaluations/estimate` and `evaluations`; such a run is marked partial and never counts for publishing |
| G-08 | API | `test-files` is multipart only (the server converts base64, capped at 10 MB a call) | **Done (S7)**: replaced by upload sessions (`file_upload_finish` target `agent_test_file`, section 7.7). Either a JSON upload route with a short-lived upload URL (`POST test-files/upload-url` -> `{url, blob_path, expires_at}`) for large files, or accept the MCP cap as final |
| G-09 | API | Cases with a ticket, or a file that is not a saved sample file, cannot be evaluated (`422 cases_need_files`) | Evaluate ticket cases (saved sample files are evaluated) |
| G-10 | API | Uploading a rule book or document (resource revision) has no Agent Builder route; it goes through the existing ingest | `POST agents/{slug}/data/documents` (multipart or upload URL), with the same revision states as today |
| G-11 | API | Error bodies differ: `{error, detail}` (agents), `{error, message}` (use, camelCase), `{error: "<sentence>"}` (key middleware), `{error, issues}` (validation) | One envelope everywhere: `{error: <code>, message: <plain sentence>, ...}`; keep old fields one release. Until then the MCP server maps all of them (section 8) |
| G-12 | API | `POST agents/{slug}/draft/try` checks only `create` (route key `test-runs`), although it runs the draft and its answer reflects the draft text the screen hides from users without `edit` | Own route keys `try.start`, `try.turn` with default `create,edit` |
| G-13 | API | `agent_publish` cannot pin what was confirmed: it takes a version id; with the gate on the draft is edited in place (same id), so content can change after the person said yes (the gate then needs a new evaluation, but another person could run it) | **Done (S7)**: as proposed; without `If-Match` (the web) nothing changes. The MCP server sends the `readiness.etag` the person was shown. Accept `If-Match: <etag>` on publish and refuse with `409 stale_etag` when the head changed |
| G-14 | API | `draft_or_live` writes cannot say "only if this stays a draft"; the server has to read `save.mode` first (two calls, a race) | **Done (S7)**: as proposed, on section, tool, whole-definition and data writes; `live` or no header changes nothing. Header `X-Expect-Save-Mode: draft` on every definition and data write; when the save would be live the API answers `409 save_would_be_live` and stores nothing |
| G-15 | API | Audit rows cannot tell a key or MCP call from a browser call (actor = key owner) | Add `via: "api_key"` and the key hint to the actor headers and to `agent_edit_audit`, `agent_lifecycle_audit` and the .NET write log (from `PlaygroundKeyPass` in `HttpContext.Items`) |
| G-16 | Decision + API | EZOFIS staff cannot use MCP: key tokens have no `amr=mfa` and pin one organization | Decide whether staff need MCP. If yes: staff keys carry `amr=mfa` when created after a two-step sign-in, and a staff key may name the organization per connection (never per tool) |
| G-17 | API | Table and rule-set publish (`data/.../publish`) is not evaluation-gated, and a draft data revision is not evaluated with the draft definition | Gate data publish with the same `judge()`; evaluations of a draft use its draft data revisions; readiness already has `data_changed` |
| G-18 | API | Account-wide switches are reached through an agent's routes (`agents/{slug}/draft/tools/settings`), so a client needs some slug to change them | `GET/PUT settings/tools` next to `GET/PUT settings` |
| G-19 | API | Attach needs a step id and a way out, but no Agent Builder route lists a workflow's steps and ways out; the client must parse the workflow JSON from `/api/workflows/{id}`. A2 also noted no concurrency guard on attach | `GET agents/{slug}/use/attach-targets?workflowId=` -> steps with ids, names, ways out, whether live; and an ETag/version check on attach |
| G-20 | API | No cost or budget figures beyond the evaluation estimate (the usage slice is not built) | When the usage slice lands, add `usage_get` (manage) |
| G-21 | API | Key rate limit is 60 calls a minute per key; one build session with polling can reach it | Polling of `evaluations/{id}` and `runs/{id}` does not count, or a higher limit for `agent-builder` keys (`Playground:RateLimitPerMinute` per scope) |
| G-22 | API | No push when an evaluation or test run ends; polling only | SSE `GET agents/{slug}/evaluations/{id}/events` later; MCP server turns it into progress notifications |
| G-23 | MCP | Confirmation protocol, elicitation, `job_wait` (`evaluation_wait` alias), upload sessions, error mapping, tool filtering by permission | Build in the MCP server (sections 2, 5, 6, 8) |
| G-24 | MCP | Prompts and resources: definitions and contracts as MCP resources (`ezofis://agents/{slug}/definition`, this document), and a "build an agent" prompt following section 9 | Add with the server; read-only, same permission checks |
| G-25 | Template | The purchase-triage template (W4) is not on `main` yet | Section 9 works without it; when merged, `template_install {id: "purchase-request-triage"}` replaces steps 2 to 4 |
| G-26 | Later | OAuth 2.1 for a hosted remote MCP server (MCP authorization spec) instead of pasted keys | After the key-based first release; same rule: one person, one organization |

## 11. Changing this contract

* A new Agent Builder route that a screen uses gets a tool here and in `mcp-tools.json` in the same PR (design rule: no UI action without
  a route an MCP tool can call).
* Tool names are stable once the MCP server ships: renaming one needs one release with both names.
* The JSON file is checked by hand today (names unique, every `inputSchema` a valid JSON Schema 2020-12, every tool named in this
  document). A test can be added with the MCP server.
