# Agents module: lifecycle and templates API (slice A0)

Used by the Agents list, the New agent flow and the agent header menu (design: "Agents module: screens, flows, APIs and build slices", section 4). All paths are under `/api/agent-builder` (the .NET API; the browser never calls the agents service). JSON is `snake_case` and passed through from the agents service, like the draft API. Fixtures: `fixtures/lifecycle/`. Rule for the whole module: **no logic only in the browser**, every action here is one route an MCP tool can call with the same permission check.

Every write is audited by the agents service (`agents.agent_lifecycle_audit`: who, role, when, what, old and new values; never instructions text, secrets or documents) and logged by the .NET API (user id, tenant, route, target, correlation id).

## Errors

`{ "error": "<code>", ... }` with the existing codes plus the ones below. A 422 from validation carries `issues: [{ path, message }]`.

| Status | `error` | When |
|---|---|---|
| 403 | `forbidden` (+ `action`) | the caller lacks the action of the route |
| 404 | `not_found` / `agent_builder_disabled` / `template_not_found` | unknown agent or template; the module is off for the tenant |
| 409 | `slug_exists` (+ `suggested_slug`) | create, import or install would reuse a name; **nothing is ever overwritten** |
| 409 | `in_use` (+ `used_by.count`) | archive or delete while workflows use the agent (archive can be confirmed, see below) |
| 409 | `has_history` | delete of an agent that was ever live or has runs on record (archive it instead) |
| 403 | `shared_agent_edit_in_copy` | change, archive or delete of an agent EZOFIS installed, when the tenant has shared agents read-only (off by default) |
| 422 | `invalid` / `invalid_definition` | bad body; a definition the importer refuses |

## Permissions (route key -> default action, `AgentBuilder:RouteActions`)

| Route key | Routes | Action |
|---|---|---|
| `agents.overview` | `GET agents/overview`, `GET agents/{slug}` | view |
| `agents.create` | `POST agents` | create |
| `agents.import` | `POST agents/import` (also `?check=true`) | create |
| `agents.export` | `GET agents/{slug}/definition` | export |
| `drafts.write` | `PUT agents/{slug}/definition` | edit |
| `agents.update` | `PATCH agents/{slug}` | edit |
| `agents.archive` | `POST agents/{slug}/archive`, `POST agents/{slug}/restore` | delete |
| `agents.delete` | `DELETE agents/{slug}` | delete |
| `templates.list` | `GET templates`, `GET templates/{id}` | view |
| `templates.install` | `POST templates/{id}/install` | create |
| `publish`, `rollback` | existing routes | **edit** (was view; decision 2). The evaluation gate still applies |

## `GET status` (extended)

`features.agentsModule` is true when the module is on for the tenant (flag `AgentBuilder:Enabled` and the tenant allow-list) and the caller holds `view`. The Agents menu item follows it. Fixture: `status.get.json`. (camelCase, like the other `features` keys.)

## `GET agents/overview?filter=all&q=`

Needs `view`. One row per agent for the list page. `filter`: `all` (everything except archived, the default), `live`, `draft`, `needs_attention`, `archived`. `q` is a case-insensitive search in name and purpose. Newest change first.

| Field | Meaning |
|---|---|
| `status` | `live`, `live_changes_waiting` (live and an open draft), `draft` (never published), `archived` |
| `current_version`, `draft_version` | live version number, open draft's number (each or null) |
| `changes_waiting` | an open draft exists on a live agent |
| `last_run_at`, `last_run_outcome` | newest run that is not a test; null when none |
| `runs_30d` | runs of the last 30 days that are not tests |
| `review_rate` | share (0 to 1) of those runs that ended with a person's review step; null when there were none. Computed on the server from the run store; `review_rate_basis` names the rule (`review_step`: the run ended in the review state or its outcome sends it to a person) |
| `needs_attention` | `review_rate` above `attention_threshold` (0.3) |
| `owner` | user id as stored; the web resolves the name from its user directory |
| `managed` | the agent was released into this tenant by EZOFIS (`releases-api.md`); it can be read and changed like any other agent, and a later release keeps those changes (`tenant_edited`) |

No cost, token or model figure is ever in this answer. `counts` feeds the filter chips (every filter's size for the current `q`). Fixture: `overview.get.json`.

## `GET agents/{slug}` (one agent; MCP gap G-02)

Needs `view`. One agent without its section text: the overview row above (also for a workflow's own copy), plus `kind`, `etag` (the head's,
as in `draft-api.md`), `head` and `live` (version views as in the editor view, or null), `pending_draft`, `save` (the save mode: `mode`
`draft` or `live`) and `used_by: {count}` (workflows with an agent step on it, counted by the API; null when it could not be read).
404 for an unknown slug. Agents service route: `GET agent-overview/{slug}`.

## `PUT agents/{slug}/definition` (whole-definition save; MCP gap G-06)

Needs `edit` (route key `drafts.write`). Body `{ definition, format?, etag, note? }` (`etag` may come as `If-Match`): a whole definition
as `import` takes it, for a coding agent that keeps the definition in a file. The definition's `agent` must be this agent (else 422
`invalid` with path `agent`). The same checks as import (422 `invalid` with every issue and its path), formula expressions and web-service
or agent tools as their own saves check them, the head's ETag (409 `stale_etag` + `current_etag`; 422 `etag_required`), then the same
save as a section (`draft-api.md` section 5): a draft with the evaluation gate on, live at once with it off. `X-Expect-Save-Mode: draft`
refuses a save that would be live (409 `save_would_be_live`, nothing stored). Answer: the section save answer plus `found` (counts per
section). An archived agent is 409 `archived`.

**Import a new version** (the app's "Manage this agent"): the same route, body field `adopt: true`. A file made for another agent (or an
older export) is saved into this agent, which keeps its own `agent` id and its definition's `name` (no 422 for another `agent`). The
answer's `warnings` then say which agent the file was for, that the name is kept, and which tables or rule sets the definition names
that have no data yet (`Table 'x' has no data yet …`). The version note defaults to "Imported a new version".

**Check** (`?check=true`, needs `edit`, no ETag): stores nothing and always answers 200
`{ ok, slug, name, found, changes, issues, warnings }`. `issues` are path and message (empty when ok; another `agent` without `adopt`,
an archived agent and the formula and connector checks are reported here too). `changes` (null when the file could not be read):
`{ tools, tables, rule_sets, skills }` each `{ added, removed }` by name, `instructions_changed`, and `changed` (false when the file is
the same as the newest version).

## `POST agents` (create blank)

Needs `create`. Body `{ name, purpose, accepts }`: `name` 1 to 80 characters; `purpose` up to 500 (may be empty; it becomes the agent's description and the start of its instructions); `accepts` any of `documents`, `text` (default `["text"]`). The server builds a small valid definition (instructions from the purpose, a decision plus a short reason, routing to "needs a person" when unsure) and saves it as a **draft**. Nothing is live. Slug comes from the name; a taken slug is `409 slug_exists` with a free `suggested_slug`. 201 answer: `{ agent, version, etag }`. Fixtures: `create.request.json`, `create.response.json`.

## `POST agents/import?check=true` and `POST agents/import`

Needs `create`. Body `{ definition, format? }`: YAML or JSON text (or a JSON object), `format` `yaml` or `json`, up to 500 000 characters.

* **Check** (`?check=true`): stores nothing and always answers 200 with `ok`, what was found (`found` counts), `slug_taken` (+ `suggested_slug`), `issues` (path and message; empty when ok) and `warnings`. Fixtures: `import.check.ok.json`, `import.check.invalid.json`.
* **Create**: the same check, then a draft. 201 `{ agent, version, etag, warnings }` (`import.response.json`); 422 `invalid_definition` lists the issues; 409 `slug_exists` when the definition's agent name is taken (the importer never adds a version to an existing agent from this screen).

## `GET agents/{slug}/definition?version=&format=yaml`

Needs `export`. The definition of version number `version` (default: the newest) as `yaml` or `json`: `{ slug, version, format, filename, content }`. Fixture: `export.get.json`.

## `PATCH agents/{slug}`, `POST agents/{slug}/archive`, `POST agents/{slug}/restore`, `DELETE agents/{slug}`

* **Update** (edit): `{ name?, purpose? }`, at least one. Answer `{ agent }` (`agent.response.json`). It changes the agent's display name and purpose only; versions are untouched.
* **Archive** (delete): `{ confirm_in_use?: true }` optional. Archived agents refuse new runs. If workflows use the agent the answer is `409 in_use` with the number of workflows, unless `confirm_in_use` is true. Answer `{ agent }`.
* **Restore** (delete): back to `active` when it has a live version, else `draft`. Answer `{ agent }`.
* **Delete** (delete): only an agent that was never live (all its versions are drafts), has no runs on record and no workflow using it (`has_history`, `in_use`). Published versions are immutable, so anything with history is archived instead. Removes the agent with its drafts, tables and tests. Answer `{ deleted: true, slug }`. The audit row stays.

## `GET templates`, `GET templates/{id}`, `POST templates/{id}/install`

* **List** (view): `{ templates: [{ id, title, summary, category, accepts, gives_back, installed? }] }`. `installed: true` appears when an agent already has the template's own short name. Templates are EZOFIS-written generic samples (sample data only, no customer content). Fixture: `templates.get.json`.
* **Preview** (view): the same plus `what_it_does`, `instructions` (sample text), `counts` of what it brings, `suggested_slug`. `sample_content` is always true. Fixture: `template.get.json`.
* **Install** (create): `{ name?, slug? }` (defaults: the template's title). Makes a **draft copy owned by the tenant**; later template updates are offered with a diff, never pushed. A template's invented sample data comes with it: its sample tables (stored active, because the agent cannot run without the tables it declares) and its sample test cases (test set "Examples"). 201 `{ agent, version, etag, template: { id, samples: { tables: [names], test_cases: n } } }`; `409 slug_exists` when the slug is taken (never overwrites); 404 `template_not_found`. Fixtures: `template.install.request.json`, `template.install.response.json`.

## Fixtures (`fixtures/lifecycle/`)

`status.get.json`, `overview.get.json`, `create.request.json`, `create.response.json`, `import.request.json`, `import.check.ok.json`, `import.check.invalid.json`, `import.response.json`, `export.get.json`, `update.request.json`, `agent.response.json` (the answer of update, archive and restore), `delete.response.json`, `templates.get.json`, `template.get.json`, `template.install.request.json`, `template.install.response.json`, and one `error.<code>.json` per error code above. Timestamps are ISO 8601 (UTC). The agents service tests compare every answer's keys and types with these files, so a change to either side fails CI.

## Not in this slice

Test-set and evaluation routes and `publish-readiness` (slice A1a); tenant settings, the role-action split and gate defaults (slice A1b); start-a-workflow and attach (slice A2). `evaluation_state` will be added to the overview rows by A1a (additive).
