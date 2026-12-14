# Draft and Save API (Phase 4, package P4-0)

What the node panel (and later the Agents area) uses to read an agent's definition and to save its **instructions, skills and rules**. The rest of the definition is readable only in this slice. All bodies are JSON, **snake_case** (the .NET API passes the agents answers through unchanged, like publish and rollback). Fixtures: `contracts/agent-builder/fixtures/draft/*.json` (real answers of the agents service; `draft.get.web.json` is `draft.get.json` plus the `used_by` block the .NET API adds). A test (`services/agents/tests/agent_builder/test_p4_draft_pg.py`) pins the shape of the editor view and the audit entries to them.

## Starter update (section `starter_update`)

`GET .../draft/sections/starter_update` answers `{available, changes: [path], conflicts: [{path, yours, shipped}]}` for an agent installed from a starter whose shipped definition has changed. `PUT` takes `value: {take: [conflict paths]}` and saves the merge as a DRAFT (never published by this call): EZOFIS-only changes are taken, tenant-only changes kept, and in a conflict the tenant's value stays unless its path is in `take`.

## Agent type (section `kind`)

`GET .../draft/sections/kind` answers `"chat"` (fills a form with a person) or `"workflow"` (runs as a workflow step). `PUT` takes `value: "chat" | "workflow"`. Instructions, skills, rules and tables stay; output fields and inputs start afresh. The change is always saved as a draft and reaches the agent list and the pickers on publish (at once for an agent never published). The .NET API refuses it with 409 `agent_in_use` while a workflow uses the agent.

## Reading limit (section `limits`)

`GET .../draft/sections/limits` answers `{level, token_budget, levels: [{level, token_budget, allowed}]}`; `level` is `standard`, `large`, `very_large`, `custom` or `none`. `PUT` takes `value: {level}` and writes `model.params.token_budget`. A level above the server's `agent_builder_max_reading_level` (default `large`) is refused (422 `invalid`).

`GET .../draft/sections/data_tables` answers the shared tables of Settings > Tables the agent reads: `[{name, table_id, description, title, missing, columns}]`. `PUT` takes `[{name, table_id, description?}]` (an empty list unlinks all); the `find_rows` tool is added or removed with it. Adding a link needs an administrator, on every write path, because Settings > Tables limits who sees a table.

## 1. Decisions this implements (Seth, 2026-11-16)
* **Edits are agent-wide for the tenant** (one definition per tenant). The panel shows `used_by` (how many workflows have an Agent node on this agent) before Save. A **node-only** note stays the node setting `inputs.nodeNote` / `overrides.node_note` (1000 characters, appended to the instructions, recorded in the run); it is **not** part of this API.
* **Instructions, skills and rules are typed data**: there is no "publish data" step. Price books and rule books are document uploads (resource revisions); not here.
* **Save** validates (the loader every import uses, plus name and size checks) and stores a **new immutable version** with a note and who/when. By default that version becomes the **live** version at once (new runs use it). If the tenant's **evaluation gate** is on, Save keeps it as the **draft** until the evaluation passes and the existing publish endpoint publishes it. Every version can be listed, diffed against the previous one and rolled back.

## 2. Concepts
* **Head**: the agent's newest version (a draft when one is open, otherwise the live one). Editors always work on the head.
* **ETag**: `v<number>-<16 hex>` of the head. It changes on every save, rollback and import (and when an open draft is edited in place). A write must carry the ETag it read: header `If-Match` (quotes allowed) **or** body field `etag`. A stale ETag is **409 `stale_etag`** with `current_etag`: nothing is written; the panel reloads. (409, not 412, because the .NET proxy passes 404/409/422/429 through with their bodies.) A missing ETag is **422 `etag_required`**.
* **Expected save mode** (MCP gap G-14): a write may send `X-Expect-Save-Mode: draft`. When the save would be live (the gate is off) it is refused with **409 `save_would_be_live`** (+ `save`, the save mode) and nothing is written. `live` or no header changes nothing. It applies to every definition and data write: sections, formula, web-service and agent tools, the whole-definition `PUT agents/{slug}/definition`, and the data editor's table and rule-set saves and rollbacks. The API passes the header on to the agents service only for `draft` or `live`.
* **One open draft per agent** (database rule). With the gate on, a second Save edits that draft in place (same version number); the live version is never touched.
* **Unchanged**: saving content equal to the head writes no version and answers `outcome: "unchanged"` (so opening and saving a section is a no-op). A save that brings an open draft back to what is live (a change was undone, for example a table added and removed) deletes the draft and its Try it and evaluation runs, and also answers `unchanged`, with the live version and, on a section save, `live: true`.

## 3. .NET endpoints (web, `/api/agent-builder/...`)
Flag, tenant allow-list and caller action are checked as for the other routes (`AgentBuilder:RouteActions`; route keys below). Writes are audited (log line) and by the agents service (database rows).

| Method and path | Route key (default actions) | Body | Answer |
|---|---|---|---|
| `GET agents/{slug}/draft` | `drafts.read` (`edit`) | | editor view (`fixtures/draft/draft.get.web.json`) with `used_by` |
| `GET agents/{slug}/draft/sections/{section}` | `drafts.read` | | `{section, writable, etag, head, value}` (`section.skills.get.json`) |
| `PUT agents/{slug}/draft/sections/{section}` | `drafts.write` (`edit`) | `{value, note?, etag}` or header `If-Match` | save result (`section.put.response.published.json` / `.draft.json`) |
| `GET agents/{slug}/draft/history` | `drafts.read` | | `{versions:[...]}` newest first |
| `GET agents/{slug}/draft/diff?from=&to=` | `drafts.read` | | diff; default: the head against the version before it |
| `POST agents/{slug}/draft/rollback` | `drafts.write` | `{version, note?, etag, discard_pending_draft?}` | `rollback.response.json` |
| `GET agents/{slug}/draft/settings` | `drafts.read` | | `{evaluation_gate, source, mode, tenant_value, server_default, gate_off_for_agent, gate_scope}` |
| `PUT agents/{slug}/draft/settings` | `drafts.settings` (`manage`) | `{evaluation_gate: true\|false\|null}` | same as GET |
| `GET agents/{slug}/draft/audit?limit=` | `drafts.read` | | `{entries:[{id, at, action, section, version_number, actor, actor_role, note, outcome, detail}]}` newest first |

`edit` (not `view`) is required to **read** the draft, because it returns instructions, skills and rules text (the catalog routes never do). A view-only user sees the read-only summary routes that exist today.

The agents service serves the same paths under `/internal/agent-builder/tenants/{tenant}/agents/{slug}/draft...` with the usual actor headers (route keys `draft_read`, `draft_write`, `draft_settings_write` in `api_common.DEFAULT_ROUTE_ACTIONS`; override with `AGENT_BUILDER_ROUTE_ACTIONS`).

## 4. Editor view (`GET .../draft`)
`agent {slug,name,kind}`, `etag`, `head` and `live` (version views, `live` null when never published), `pending_draft` (head is a draft), `save` (see 6), `writable_sections` (`instructions, skills, rules, checks, formula_tools, output`), `sections`:
* `instructions`: `{text, chars, tokens_estimate}`
* `skills`: `[{name, mode: always|on_demand|example, enabled, description, body, chars, tokens_estimate}]` (list order = prompt order)
* `rules`: same without `enabled`
* `knowledge` (read): `{rulebooks:[{name, revision, active_revision}], documents:[{name, kind, revision, active_revision}]}`; `tables` (read): `[{name, kind, revision, active_revision}]`; `checks` (writable since P4-4, see `checks-api.md`): the definition's validators; `tools` (read): `{enabled, required}`; `formula_tools` (writable since P4-6a, see `tools-api.md`): the definition's `custom_tools`; `output` (writable): `{json_schema, routing, display, inputs, fields}`, saved as `{fields: [{path, type, description?}]}` (the whole list of plain fields: `string`, `number`, `integer` or `boolean`, at the top or in one group such as `rfq.po_number`). Lists, groups and fixed choices are never changed. A field that routing, the ticket headline or a check uses has `locked` set to the reason and cannot be removed or retyped (422); `records` (read): `[{name, description, form, form_id}]`, the master forms the agent reads with `find_record` (a workflow step may point each at its own form with `recordSources`).

Version view: `id, number, state (draft|published|retired), content_hash, note, saved_by, saved_at, published_at, live, rolled_back_from, section (which section the save edited), source (import|save|rollback)`.

`used_by` (added by .NET): `{count, items:[{workflow_id, workflow_name, node_name, version_policy, pinned_version}]}` or `null` when it could not be read. `count` is the number of **workflows**, not nodes. A workflow whose node is **pinned** to an older version is not changed by a Save (it shows `version_policy: "pinned"`).

## 5. Save (`PUT .../sections/{instructions|skills|rules}`)
Request `value`: instructions: a string; skills / rules: the **whole list** (add, edit, reorder, enable/disable, mode and description are all "send the new list"). Skill item: `{name, mode, enabled?, description?, body}`; rule item: `{name, mode, description?, body}`; modes `always | on_demand | example` for both. Limits: instructions 100,000 characters; 100 items; body 100,000 characters; description 500; note 300; **name** 1 to 64 characters of letters, digits, space, `_`, `.`, `-` (no line breaks or backticks, not starting with a blank, unique ignoring case).

Answer 200: `{etag, outcome: published|draft|unchanged, version, live, save, needs?, publish_blocked?, warnings?}`.
* `published`: a new version is live. `draft`: stored as the open draft; `needs: "evaluation"` (gate on) or `needs: "fixes"` with `publish_blocked: {error: "definition_check_failed", issues: [...]}` (the static publish check refused it, for example a check reads a table the tenant does not have; the edit is kept, the live version is unchanged).

Refusals (agents bodies are under `detail`; the .NET API sends the `detail` object as the body, so the browser sees `{error, ...}`):

| Status | `error` | When |
|---|---|---|
| 404 | | unknown agent or unknown section |
| 409 | `stale_etag` (`current_etag`) | the head changed since the ETag was read |
| 422 | `etag_required` | no ETag |
| 422 | `section_read_only` | knowledge, tables, tools, records |
| 422 | `invalid` (`issues:[{path, message}]`) | bad name, mode, empty text, size, an on-demand skill without the `load_skill` tool, unknown field; **nothing is stored and no audit row is written** |
| 403 | `forbidden` | missing action |

## 6. Save = live: how it is configured
`save` in every view and save answer: `{evaluation_gate, source: tenant|server, mode: live|draft, tenant_value, server_default, gate_off_for_agent, gate_scope: tenant|agent|default}` (the last two added by the Agents module, see `settings-api.md`: the gate is per agent, an agent made through the module starts gated). Default (no setting): `AGENT_BUILDER_SAVE_REQUIRES_EVALUATION=false` (agents service environment variable, default false) so **Save is live**. A tenant switches the gate with `PUT .../draft/settings {"evaluation_gate": true}` (stored in the tenant database, `agents.tenant_setting`, audited; `null` returns to the server default). The existing publish gate (`AGENT_BUILDER_PUBLISH_GATE`) is independent: it still guards `POST agent-versions/{id}/publish` for drafts.

## 7. History, diff, rollback, audit
* `history`: every version with who/when/note/state. `diff`: `{from, to, changed, instructions:{changed, diff (unified text)}, skills|rules:{changed, added, removed, changed_items:[{name, fields, body_diff}], reordered}, other_sections_changed:[...]}`; 404 `no_previous_version` for the first version.
* `rollback`: re-publishes an earlier version as a **new** version (history stays linear), not gated again (it passed before). 409 `stale_etag`; 409 `pending_draft_exists` while a draft is open unless `discard_pending_draft: true` (the draft is deleted); 409 when the version is already live and no draft is open. With a draft open and `discard_pending_draft: true`, naming the **live** version only deletes the draft: no new version is made. 404 unknown version. (The older `POST agents/{slug}/rollback` stays for callers without an ETag.)
* `audit`: one row per save (including `unchanged`), rollback and setting change: who, role, when, section, version, note, outcome (`published|draft|unchanged|rolled_back|settings`), before/after content hash, detail. Refused saves (stale, invalid, forbidden) write no row.
