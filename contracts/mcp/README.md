# MCP manifest

The reviewed list of what the EZOFIS MCP server may do: for **every** API route, whether coding assistants can call it (and as which tool, toolset and safety class) or why not. Design: [`docs/architecture/mcp-server-design.md`](../../docs/architecture/mcp-server-design.md) (sections 4.2 and 5). Since slice S2 this folder, not Appendix A of the design, is the source.

| Path | What | Edited by |
|---|---|---|
| `toolsets/<toolset>.yaml` | One file per toolset: its routes, in or out | People (reviewed in PRs) |
| `excluded.yaml` | Routes that belong to no toolset (sign-in, EZOFIS staff, payments, internal, anonymous): all out, with reasons | People |
| `generated/openapi.json` | Snapshot of the API's OpenAPI document (`/swagger/v1/swagger.json`) | `tools/mcp-manifest/scripts/openapi-snapshot.sh` |
| `generated/tools.json` | The MCP tool catalogue (read by `services/mcp`) | `npm run generate` in `tools/mcp-manifest` |
| `generated/routes.json` | The allow-list the API middleware checks for MCP keys (copied to `services/api/src/Api/Services/Mcp/routes.json`) | `npm run generate` |

Never edit `generated/` by hand. CI (`MCP manifest (matches the API)` in `.github/workflows/pr-checks.yml`, part of the CI gate) fails when they are out of date.

## Adding or changing an API route

Every new controller route fails CI until it has a decision here. That is the point: nothing reaches coding assistants by accident, and nothing is left out without a reason.

1. Change the controller as usual.
2. Refresh the OpenAPI snapshot (needs the .NET 10 SDK, or Docker):
   ```bash
   tools/mcp-manifest/scripts/openapi-snapshot.sh            # or: --docker
   ```
3. Run the generator. It lists every route without a decision:
   ```bash
   cd tools/mcp-manifest && npm ci && npm run generate
   ```
4. Add an entry to the toolset file the route belongs to (`excluded.yaml` if none), next to its controller's other routes:
   - **Out:** `include: false` and a `reason` people can check later ("Multipart; replaced by upload sessions (decision 7)").
   - **In:** `include: true`, a `tool` name and a `safety` class. In a **ready** toolset also a `title`, a plain `description`, and a `confirm_summary` for `live`, `live_if` and `destructive` tools.
   - **Public REST API:** an included route of a customer area (requests, workflow_design, documents, forms, connectors, reports, sign, portals, agents) is also public: it shows up in the API Playground Console and reference by itself, and API keys may call it. Add `public: false` to keep it to MCP only (internals, test tooling, app-only calls). A public route needs a `title`; it names the call in the Playground.
5. Run `npm run generate` again until it reports no problems, and commit the YAML and `generated/` together.

A route that is removed or renamed in the API also fails CI ("no such route in the API"): remove or fix its entry. Renaming a shipped tool keeps the old name for one release (design 5.2).

## Toolset file

```yaml
toolset: requests          # must match the file name
title: Requests
default: false             # on for new connections (account and agents only)
status: ready              # ready: generated into tools.json and routes.json; seeded: decisions only, not offered yet
summary: Start requests, work your inbox, ...
routes:
  # WorkflowsController     (comments group routes by controller)
  - route: POST /api/Workflows/{id}/start/json     # METHOD and path as in openapi.json (case and {constraints} do not matter)
    include: true
    tool: request_start                            # <noun>_<verb>, ^[a-z][a-z0-9_]*$, at most 64 characters, unique
    safety: live                                   # read | test | draft | draft_or_live | live_if | live | destructive
    title: Start a request
    description: Start a new request in a workflow, ...   # shown to MCP users and their AI provider
    confirm_summary: Start a request in workflow {id}. It goes to the first step's people at once.
    hide_params: [attachment]                      # never shown to the model
  - route: POST /api/repositories/{id}/items/upload
    include: false
    reason: Multipart; replaced by the upload session (decision 7)
```

Optional keys on an "in" entry: `rename_params` (`{apiName: toolName}`), `hide_params`, `open_world: true` (sends something outside: email, share link, signature invite), `idempotency` (`required` / `optional` / `none`), `confirm_facts` (read calls the server makes before asking), `lookup` (`{param: list_tool}`), `poll` (on a job status route: the job kind it reports on, for example `bulk_upload`; `job_wait` polls it and the API counts it as a tenth of a call), `tags` (extra words for the tool finder), `uses_model_tokens` (default: true for `test`).

Confirmation and content keys (slice S8a):
- `confirm_facts`: reads the MCP server makes before it asks, so the summary states real names and counts. Each is `"GET /api/..."` or `{as, route}`; also allowed are a read-only `POST` and a destructive route's dry run (`"DELETE /api/...?dry_run=true"`, design N-16). `{x}` in the route is filled from the tool's inputs (also in the query: `?ids={ids}`). The summary uses `{<as>.<field>}`, for example `{purge.documents}`; a plain route is named after its last fixed segment, singular (`GET /api/repositories/{id}` → `repository`), so prefer `{as, route}`.
- `live_check` (only `live_if` tools): `{route: "GET /api/...", field, live_values}`; the server asks only when the field's value is one of `live_values` (`[true, null]`: also when it is not known).
- `untrusted_paths`: answer paths holding text other people wrote or that comes from files (`comments[].body`, `[].itemName`); the server wraps them as `{untrusted: true, text}` (design 11.1). Mark every free-text field you know; say it in the description for answers without a fixed shape.
- Destructive routes with a dry run hide the switch from the model: `hide_params: [dry_run]`.

**Guided routes** (`source: guided`) are served by tools built by hand in `services/mcp/src/guided/<toolset>.ts` over a design API (design 7.2), so the generator makes no tool for them. The entry names the tools and their class; it still goes into `routes.json`, which is what the API enforces for MCP keys:

```yaml
  - route: POST /api/forms/{id}/design/fields
    include: true
    source: guided
    tools: [form_field_add]
    safety: live_if
```

The hand-built tool must match the entry (method, route, class); a test in `services/mcp` compares them. Add the toolset to `GUIDED` in `services/mcp/src/guided/index.ts`.

`etag_input: true` on an ordinary route adds an `etag` input to the generated tool; the MCP server sends it as `If-Match`.

**Agent Builder routes** (`agents.yaml`) do not define tools; they point at the tools of the Agent Builder contract ([`contracts/agent-builder/mcp-tools.json`](../agent-builder/mcp-tools.json), PR #616), which are copied into `tools.json` unchanged:

```yaml
  - route: PUT /api/agent-builder/agents/{slug}/draft/tools/http/{name}
    include: true
    source: agent-builder
    tools: [agent_tool_set]       # safety and confirmation come from mcp-tools.json
```

**Guided routes** (`source: guided`) are served by tools built by hand in `services/mcp/src/guided/<toolset>.ts` over a design API (design 7.2), so the generator makes no tool for them. The entry names the tools and their class; it still goes into `routes.json`, which is what the API enforces for MCP keys:

```yaml
  - route: POST /api/forms/{id}/design/fields
    include: true
    source: guided
    tools: [form_field_add]
    safety: live_if
```

The hand-built tool must match the entry (method, route, class); a test in `services/mcp` compares them. Add the toolset to `GUIDED` in `services/mcp/src/guided/index.ts`.

`etag_input: true` on an ordinary route adds an `etag` input to the generated tool; the MCP server sends it as `If-Match`.

### Text rules
`title`, `description` and `confirm_summary` are public text: they go to the person's AI provider. Plain words, the person's view ("your inbox"), no internal details. The check rejects: blob, schema, hangfire, tenantId, connection string, staff. Placeholders in `confirm_summary` (`{id}`) must be inputs of the tool; the MCP server adds the "outside your organization" warning for `open_world` tools itself (design 5.4).

### Safety classes (design 5.3)
| Class | Meaning | Confirmation | Read-only (`mcp-read`) keys |
|---|---|---|---|
| `read` | Reads, including read-only POSTs (queries, previews, estimates) | never | allowed |
| `test` | Uses model tokens or OCR, stores nothing others see | never | refused |
| `draft` | New things nobody acts on yet, or only the person's own items | never | refused |
| `draft_or_live` | Agent definition and data saves: draft with the gate on, live with it off | when the save is live | refused |
| `live_if` | Live only in some states (published, in use, folder starts a workflow) | when the facts say live | refused |
| `live` | Others see it or act on it, it leaves EZOFIS, or it changes a running process | always | refused |
| `destructive` | Cannot be brought back | always, "This cannot be undone." | refused |

## What the checks enforce (`npm run check`)
- Every operation in `generated/openapi.json` **and** every route in `services/api/src/Api/Controllers/**` (including ones hidden from Swagger with `[ApiExplorerSettings(IgnoreApi = true)]`) has exactly one entry; every entry names a route that exists.
- Out entries have a reason. In entries have a valid, unique tool name and a safety class.
- No anonymous (`[AllowAnonymous]`) or EZOFIS-staff (`PlatformStaff`) route, no route under the always-blocked prefixes (`/api/auth`, `/api/admin`, `/api/Signup`, `/hangfire`, `/swagger`, key creation), no multipart or file-bytes input is ever in (files use upload sessions, decision 7).
- In ready toolsets: title, description, `confirm_summary` for live/live_if/destructive tools, valid placeholders, no internal words.
- `generated/tools.json` and `generated/routes.json` are what the generator makes now; `generated/openapi.json` is what the API serves now.

## Outputs
**`routes.json`** (for `PlaygroundApiKeyMiddleware`, design 4.2 step 5): `{version: 1, routes: [{method, route, safety, toolset, tools, poll?, title?, description?, public?}]}`; `public: true` marks the routes of the public REST API (`PublicApiRoutes`). The API embeds a copy at `services/api/src/Api/Services/Mcp/routes.json` (Docker builds only see `services/api`); once that file exists, `npm run generate` keeps it equal and the check fails if it differs. Matching: the endpoint's method plus its route template, both normalized as in `tools/mcp-manifest/src/routes.js` (leading `/`, lower case, `{id:guid}` → `{id}`, `{x?}` → `{x}`, `{**rest}` → `{rest}`). A route serving several tools (the Agent Builder `data/{**rest}` routes) carries the strictest of their classes. Only ready toolsets are included.

**`tools.json`** (for `services/mcp`): `{version: 1, toolsets: [...], tools: [...]}`. Each tool is an MCP tool definition (`name`, `title`, `description`, `inputSchema` in JSON Schema 2020-12 with `$ref`s inlined, `annotations`) plus `_meta["ezofis/mcp"]`: `toolset`, `safety`, `confirm` (`never`, `when_save_is_live`, `when_target_is_live`, `always`), `source` (`openapi` or `agent-builder`), `method`, `route`, `params` (`name`, `in`, `api_name`), `body` (`mode: fields` with the flattened body fields, or `mode: whole` with the input named `body`), `uses_model_tokens`, `idempotency`, and the manifest's `confirm_summary`, `confirm_facts`, `lookup`, `poll`, `tags` when set. Header parameters, `tenantId` and share tokens never appear.

## Toolset status today
| Toolset | Status | Reviewed in |
|---|---|---|
| account, agents, requests, documents | ready | S2 (descriptions); S7 and S8 refine confirmation facts, idempotency and lookups |
| forms | ready | S10 (field tools: [`contracts/forms/design-api.md`](../forms/design-api.md)) |
| workflow_design | ready | S9 (step tools: [`contracts/workflows/design-api.md`](../workflows/design-api.md)) |
| portals | ready | S12 (guided tools over the portal API) |
| sign, connectors, reports, admin | ready | S13 |

To make a seeded toolset ready: add title, description and confirmation summaries, set `status: ready`, run `npm run generate`.
