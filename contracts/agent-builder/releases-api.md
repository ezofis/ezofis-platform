# Agent releases (agents service)

EZOFIS builds and tests an agent in its own tenant (the **release source**). A **release** copies one published version of that agent into a
client tenant, as published, under one fixed slug (for example `ap-invoice`) and name ("AP Invoice"), so v2, v3... land on the same agent in
every client. Every tenant keeps its own copy; tenant data never mixes. The .NET API runs the release for every client tenant, and for a new
tenant at signup (API part: a later PR). Code: `services/agents/app/agent_builder/releases.py`.

## Staff routes (gateway key only; the API checks platform staff first)

### `POST /internal/gateway/tenants/{client tenant}/agent-builder/releases/install`

```json
{"source_tenant_id": "<uuid>", "source_slug": "ap-invoice-2", "target_slug": "ap-invoice", "name": "AP Invoice",
 "version": null, "apply": false, "overwrite_tenant_edits": false, "released_by": "staff@example.com"}
```

- `version`: null = the source agent's published version; a number = that version (published or retired), for a roll-back.
- `apply: false` (default) is a dry run: nothing is written. The definition is read straight from the source tenant's database; it never travels
  through the API or the browser.
- Answer: `{tenant_id, slug, apply, release: {source_tenant, source_slug, source_version, content_hash}, state, action, published_version,
  released_version, draft_version?, issues: [], warnings: []}`.

| `state` | meaning | `action` (dry run / apply) |
|---|---|---|
| `missing` | no agent with `target_slug` | `would_create` / `created` (published) |
| `unpublished` | released before, nothing published | `would_publish` / `updated` |
| `up_to_date` | the published version has the released content | `none` |
| `update_available` | an earlier release | `would_update` / `updated` (the client's next version) |
| `tenant_edited` | the published version was changed after the release (staff) | `would_save_draft` / `draft_saved` (kept; the release waits as a draft). `overwrite_tenant_edits` publishes it |
| `kept_tenant_draft` | someone else saved a draft | `kept` |
| `slug_taken` | the client's OWN agent has this slug (never released) | `kept` (nothing written) |

When the static publish check refuses the version in the client, `issues` lists why and `action` is `draft_saved`.

Errors: `{"error": code, "detail": text}`: 404 `source_agent_not_found`, `source_version_not_found`; 422 `source_not_published` (no published
version, or a draft was named), `release_has_data` (the agent uses tables or rule books: not released yet), `same_tenant`.

### `GET /internal/gateway/tenants/{client tenant}/agent-builder/releases`

`{"agents": [{slug, name, status, published_version, matches_release, release: {source_slug, source_version, released_at, released_by}}]}`:
the released agents of that tenant (the staff status list).

## The client side

A released agent carries a marker (`agents.tenant_setting`, key `release:<agent id>`). For everyone except staff:

- open: list and read the agent (`agent_read`), its workflow copies list, runs (create, get, list), and the draft section `records` (the
  designer's "Master forms" dropdowns);
- refused with 403 `{"detail": {"error": "released_agent_read_only"}}`: every other route on the agent (draft and section reads and writes, data,
  settings, definition export and put, rename, archive, delete, rollback, publish policy, a new workflow copy, evaluation) and an import onto its
  slug; a run's full detail (`?detail=full`, which holds the prompt) answers 403 `released_agent_hidden`.

The client changes the agent's behaviour in the workflow step's settings (master forms, step note, check severity), which every release keeps.

### `GET` / `PUT /internal/gateway/tenants/{source tenant}/agent-builder/releases/current`

What the source tenant has released: `{"releases": [{source_slug, target_slug, name, version, released_at, released_by}]}` (GET). PUT
`{source_slug, target_slug, name?, version?, released_by}` records one (the version number of the published version when `version` is null;
a draft is refused like the install). A new client gets these at signup.

## .NET API (staff console; `PlatformStaff` policy)

Setting `AgentBuilder:ReleaseSourceTenantId` (`AgentBuilder__ReleaseSourceTenantId`): the EZOFIS tenant agents are built and released from.
Empty = releases off (409 `release_source_not_set`). Clients = active catalog tenants with Agent Builder (`AgentBuilder:TenantIds`), except the
source; one at a time, 200 ms apart.

- `GET /api/admin/agent-releases` -> `{sourceTenantId, releases}` (the current releases).
- `POST /api/admin/agent-releases/run` `{sourceSlug, targetSlug, name?, version?, apply, overwriteTenantEdits, onlyTenantIds?}` -> `{apply,
  sourceSlug, targetSlug, version, tenants, actions: {action: count}, failed, results: [{tenantId, tenantName, status, result, error}],
  unknownTenantIds}`. A dry run unless `apply`; with `apply` the release is recorded first (`PUT .../releases/current`), then installed in
  each client with that version number. One failing client does not stop the others; re-run with `onlyTenantIds`. A roll-back is a run with
  an earlier `version`.
- `GET /api/admin/agent-releases/status` -> `{tenants: [{tenantId, tenantName, agents, error}]}`.
- Signup: `TenantSignupService` queues `IAgentReleaseService.InstallCurrentAsync(tenantId)` (Hangfire; retried when the agents service fails).
