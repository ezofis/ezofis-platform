# Workflow copy API (edit scope of an agent step)

Decision (Seth, 2026-11-23): when a tenant edits an agent's **instructions, skills, tables or checks**, the agent step in the workflow builder offers a choice:
**All workflows that use this agent** or **This workflow only**. "This workflow only" is an **own copy** of the agent, kept per (shared agent, workflow).

## Model
- A copy is an ordinary agent in the same tenant (own slug `<shared>--<8 hex of the workflow id>`, own versions, tables, rule books, documents, runs, audit). Nothing
  else in the Agent Builder knows about copies. The workflow's agent steps for that agent point at the copy's slug (`agentNode.agentSlug`).
- Made from the shared agent's **live** version (else its head), published as the copy's own version 1, with the shared agent's **active** tables, rule books and
  documents copied (same revision numbers; the definition may pin them). Test sets and past runs are not copied.
- Link table `agents.agent_workflow_copy` (tenant database, migration `0007_agent_workflow_copy.sql`): `copy_agent_id`, `base_agent_id`, `workflow_id`,
  `base_version_number` (the shared live version the copy was made from or last updated to), `state` active|archived. One active copy per (shared agent, workflow).
- The shared agent changing later **never reaches the copy by itself**. `updateAvailable` = shared live version > `basedOnVersion`.
- **Update from shared**: writes the shared agent's live definition onto the copy as a **draft** (never live) for the tenant to review and Save. Edits that exist only in
  the copy are replaced in that draft. Tables of the copy are not touched.
- **Promote**: the copy's live content becomes a **new live version of the shared agent** (explicit action; Tenant Admin or EZOFIS staff); its active tables, rule
  books and documents become new active revisions there. This changes every workflow that uses the shared agent.
- **Clone**: a copy of a copy for another workflow (a copied or exported workflow gets its own).
- **Archive**: the copy's agent is archived (never deleted), the link is archived. Used when a workflow is deleted or the step goes back to the shared agent.
- Who: making, updating, cloning and archiving a copy need `edit`. Promote needs `manage` in the agents service and, in the .NET API, a Tenant Admin or EZOFIS staff on top (the .NET API sends every non-staff caller as `tenant_user` with their actions). Agents installed by EZOFIS staff (starter agents
  and bundles) can be edited in place by staff only once `AGENT_BUILDER_SHARED_AGENTS_READ_ONLY=true`; customers edit a copy (403
  `shared_agent_edit_in_copy` otherwise). That switch is **off by default**, so nothing changes until the web app offers the copy.
- Audit (`agents.agent_edit_audit`, who/role/when): `copy_create`, `copy_clone`, `copy_update`, `copy_promote`, `copy_archive`, plus the ordinary `save` rows.

## Agents service (internal), under `/internal/agent-builder/tenants/{tenant}`
| Route | Needs | Body | Answer |
|---|---|---|---|
| `GET /agents/{slug}/workflow-copies?workflow_id=` | edit | - | `{agent, copies: [copy]}` |
| `POST /agents/{slug}/workflow-copies` | edit | `{workflow_id}` | `{created, ...copy}` (the existing copy when there is one) |
| `GET /workflow-copies/{copy_slug}` | edit | - | copy |
| `POST /workflow-copies/{copy_slug}/update-from-shared` | edit | - | `{outcome: draft, draft_version, ...copy}` |
| `POST /workflow-copies/{copy_slug}/promote` | manage (.NET: Tenant Admin or staff) | `{note?}` | `{outcome, shared_version, ...copy}` |
| `POST /workflow-copies/{copy_slug}/clone` | edit | `{workflow_id}` | `{created, ...copy}` |
| `POST /workflow-copies/{copy_slug}/archive` | edit | `{reason?}` | copy (state archived) |
| `POST /workflow-copies/archive-for-workflow` | edit | `{workflow_id}` | `{archived: n}` (the workflow was deleted) |

copy = `{copy_slug, copy_name, base_slug, base_name, workflow_id, state, based_on_version, shared_live_version, copy_live_version, update_available, created_by, created_at}`.
Errors: 403 role/action/tenant, 404 unknown agent or copy, 409 `conflict` (plain-language `detail`) or `stale_etag`, 422 `invalid` (bad workflow id).
Editing the copy itself uses the ordinary draft and data routes with the copy's slug.

## .NET API (browser), `/api/agent-builder`
Same routes, camelCase, no internal ids (`created_by`/`created_at` are not passed on). Route keys in `AgentBuilder:RouteActions`: `copies.read` and `copies.write`
(default `edit`), `copies.promote` (default `edit`, plus Tenant Admin or staff, checked in code).

| Route | Body | Answer |
|---|---|---|
| `GET /agents/{slug}/workflow-copies?workflowId=` | - | `{copies: [{copySlug, copyName, baseSlug, baseName, workflowId, state, basedOnVersion, sharedLiveVersion, copyLiveVersion, updateAvailable}]}` |
| `POST /agents/{slug}/workflow-copies` | `{workflowId}` | one copy + `created` |
| `GET /workflow-copies/{copySlug}` | - | one copy |
| `POST /workflow-copies/{copySlug}/update-from-shared` | - | one copy + `outcome`, `draftVersion` |
| `POST /workflow-copies/{copySlug}/promote` | `{note?}` | one copy + `outcome`, `sharedVersion` |
| `POST /workflow-copies/{copySlug}/clone` | `{workflowId}` | one copy + `created` |
| `POST /workflow-copies/{copySlug}/archive` | - | one copy (state archived) |

## Web and workflow hooks
- Agent pickers (`GET /agents`, the agent-as-tool picker) never list a copy; a copy is reached through its workflow.
- Deleting a workflow (`DELETE /api/workflows/{id}`) calls `archive-for-workflow` best effort (the delete never fails because of it).
- The agent step panel (Basic Setup, "Changes apply to") makes a copy (`POST .../workflow-copies`), points every step of that agent in the workflow at the copy's
  slug, and goes back (archive + point back). The editors follow the step's agent slug, so they edit the copy without further wiring.
- **No path yet for copying or exporting a workflow**: the web app has none today. When one is added, it calls `clone` for each copy of the source workflow and
  rewrites the new workflow's `agentSlug`s.
