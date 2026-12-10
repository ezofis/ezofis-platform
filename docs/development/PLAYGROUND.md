# API Playground

The API Playground lets an EZOFIS user create an **API key** and call the EZOFIS API with it, from the playground
pages or from their own scripts. It replaced the separate `v6playground` app (Render host) in November 2026.

## Where it lives

| Part | Folder | Runs in |
|---|---|---|
| Pages (plain HTML, CSS and JS; no build step) | `apps/web/public/playground/` | `app` container (nginx), served at `/playground/` |
| Key storage and usage log | `services/api/src/Modules/Playground/Playground.Infrastructure/` | `api` container |
| Key check on every request | `services/api/src/Api/Middleware/PlaygroundApiKeyMiddleware.cs` + `Services/Playground/` | `api` container |
| Key endpoints (`/api/playground/*`) | `services/api/src/Api/Controllers/Playground/PlaygroundController.cs` | `api` container |
| SQL | `services/api/scripts/postgres/CreatePlaygroundApiKey{Schema,Catalog}.sql` (embedded in the module) | tenant DB / catalog DB |

No extra container, host or nginx route is needed.

## How a key works

1. **Create:** sign in to EZOFIS as usual and open `/playground/` (the API Keys page). It reuses the app's sign-in
   (see "Sign-in" below) and calls `POST /api/playground/keys` with `name` (required), `daysValid` (0 = never,
   max 365) and `scope` (`read` default, or `read-write`). No password is ever sent to the playground. The key is
   made for the signed-in user in the signed-in organization. The response holds the full key **once**.
   Only its SHA-256 hash is stored (`dbo."playgroundApiKeys"` in the tenant DB, `catalog."PlaygroundApiKeyRoutes"`
   pointing the hash at its tenant).
2. **Use:** send `X-API-Key: pg_…` to a **public** API endpoint (see below). `PlaygroundApiKeyMiddleware` runs before
   sign-in and:
   - refuses a request that also has an `Authorization` header (400);
   - refuses blocked paths (403): `/api/auth`, `/api/admin`, `/api/Signup`, `/hangfire`, `/swagger`, and
     `POST /api/playground/keys` (a key can't make keys);
   - checks the key (401 when unknown, revoked, expired, or the owner can no longer sign in);
   - applies the per-key rate limit (429 + `Retry-After`; `Playground:RateLimitPerMinute`, default 60);
   - refuses endpoints that are not public (403 "not part of the public API"); the playground's own
     `/api/playground/*` endpoints are always allowed;
   - refuses writes with a read-only key (403: only GET/HEAD/OPTIONS);
   - swaps the key for a normal short-lived EZOFIS token of the key owner and sets `X-Tenant-Id` to the key's tenant.
   From there the request is an ordinary signed-in request: same permissions, tenant, and token forwarding.
3. **Log:** every key call writes a row to `dbo."playgroundApiUsageLog"` (method, path without query, status, time,
   key hint; never the key).

Key checks are cached for `Playground:KeyCacheSeconds` (default 60), so revoking a key or changing the owner's role
takes effect within a minute.

## The public API

Keys can call only public endpoints, and only those are listed in the playground reference (`/api/playground/endpoints`).
Normal signed-in calls are not affected. An endpoint is public when:

- it is marked `[PublicApi]` (`services/api/src/Api/Swagger/PublicApiAttribute.cs`), on the action or the controller; or
- it is one of the everyday calls listed by tool name in `services/api/src/Api/Swagger/PublicApiRoutes.cs` (`Tools`),
  taken from the MCP route catalogue (`contracts/mcp/toolsets/*.yaml`, generated into
  `services/api/src/Api/Services/Mcp/routes.json`): Workflows (requests, My Inbox, approve and move on, comments,
  attachments), Workflow builder (create, change, publish), Folders (repositories, documents, search, fields, versions,
  indexing), Forms (forms and entries), Integrations (connectors, mail, email intake), Reports (reports, AI reports,
  dashboards, PDFs), E-sign (signature requests), Portals (list, create, publish) and AI agents (agents, runs, templates).
  These take the catalogue's title and description as their name and its toolset as their group. Admin settings,
  retention, security, builder internals and agent test tooling stay private. A
  read-only key may also call a listed route whose catalogue safety is `read` (for example a POST search). Adding a tool
  name makes it public: review it as you would a `[PublicApi]` endpoint.

To make an endpoint public: add `[PublicApi]`, and add it to `ExpectedPublic` in
`services/api/tests/Api.Tests/PlaygroundPublicApiTests.cs` in the same PR (the test fails otherwise, so the public
list never changes by accident). Mark an endpoint only when it is ready to be supported: changing or removing it
later needs one release of warning. Sign-in, admin and playground endpoints are never public.

First public list (November 2026): workflows (list, get, start, start/json, inbox, move to the next step),
repositories (list, get, items, filter fields, query, facets, item, upload, upload-archive, download) and
`POST /api/uploadAndIndex/uploadForOcr`.

### Dropdown hints

`LookupOperationFilter` adds `x-ezofis-lookup` to inputs that take an id from a list, so the playground can show a
searchable dropdown of names and send the id, for example
`{ "list": "/api/workflows", "items": "items", "value": "id", "label": "name" }`. The rule goes by input name:

- `workflowId`, or `id` on `WorkflowsController`: the workflows list;
- `repositoryId`, or `id` on `RepositoriesController`: the repositories list;
- `itemId`: the files of the repository chosen in the same endpoint.

Use `[Lookup(...)]` on an action for anything else. Public operations also carry `x-ezofis-public: true`.

## Endpoints

| Endpoint | Auth | What |
|---|---|---|
| `GET /api/playground/info` | none | Key header, scopes, rate limit |
| `POST /api/playground/keys` | sign-in token only | Create a key (shown once) |
| `POST /api/playground/keys/{id}/rotate` | sign-in token only | New key with the same name, access and expiry date (shown once); the old key is revoked |
| `GET /api/playground/keys` | key or token | Your keys (hint only), with when each was last used |
| `DELETE /api/playground/keys/{id}` | key or token | Revoke one of your keys |
| `GET /api/playground/usage?days=7` | key or token | Your usage over the last 1–90 days (default 7): totals, calls and errors per day (`daily`), and the latest 500 calls |
| `GET /api/playground/endpoints` | key or token | The public part of the OpenAPI v1 document, with dropdown hints (works while Swagger is off) |
| `GET /api/playground/openapi.json` | none (public) | The public API description for anyone (AI tools, Postman): see "Public API description" |
| `GET /api/playground/llms.txt` | none (public) | A short plain-text guide to the public API for AI assistants |

## Pages

Since December 2026 the pages are **EZOFIS Developers**: one header (logo, "Docs for AI" menu, your initials) and one
left menu on every page, in the layout of the design "EZOFIS Developers — Live Screens".

| Page | Menu | What |
|---|---|---|
| `index.html` | Get started | Four steps, "With an AI agent" or "With my own code". Each step is marked done from real data: your keys, your calls (usage log) and what you did in this browser (copied the setup, opened Logs). Ends with your five latest calls. |
| `connect.html` | Connect an AI tool | MCP setup for Claude Code, Claude Desktop, Cursor, VS Code Copilot, Windsurf, OpenCode and Codex (`js/dev-mcp.js`), sign in with EZOFIS (only when the site answers `/.well-known/oauth-authorization-server`) or an MCP key made here, and a connection check that looks for an AI tool's call in your usage. |
| `console.html` | Console | Every public endpoint, grouped like the app's menus (Workflows, Folders, Documents). Fill it in, send it with your key, see the response, and copy code (cURL, Node, Python, C#) or a prompt for AI. Common tasks pick the endpoint. `?op=POST%20/api/...` opens one endpoint, `?task=start|move|upload|ocr` a common task, `?replay=GET%20/api/repositories/<id>/items` a logged call with its ids filled in. |
| `api-reference.html` | API reference | Basics (authentication, errors, rate limits) and each endpoint: parameters, responses with examples, code, and "Try it in Console". `?op=` opens one endpoint. |
| `keys.html` | Keys & access | Your keys (API and MCP): create, rotate, revoke, last used, expiry, a notice for keys never used, and today's calls and errors. `?create=api` or `?create=mcp` opens the form. |
| `logs.html` | Logs & usage | Your calls over 24 hours to 90 days: filters (app or AI tool, call, success or errors, apps or AI tools), totals, calls per day, and a drawer with one call's details and "Replay in Console". |

Old addresses (`usage-report.html`, `ai.html`, `workflow-start.html`, `move-next.html`, `upload-file.html`,
`playground-documentation.html`) are small redirects to their new page, so bookmarks and old links keep working.

**Sandbox and Live.** The header shows the organization with a Sandbox or Live badge (`GET /api/sandbox/status`); its menu
switches to the paired organization the same way the app does (`POST /api/sandbox/switch`), then reloads the page. Keys
belong to the organization they were made in. A Sandbox may always make and use keys. A Live App may only once it is paid
(`Tenants.SubscriptionStatus = paid`): until then the API refuses to create or rotate keys and refuses every call with an
existing key, API, MCP key or MCP sign-in alike, with 403 `code: live_needs_plan` (`PlaygroundPlanGate`, cached one
minute). `GET /api/playground/keys` returns `environment` and `keysAllowed` so Keys & access can show it.

**Connect an AI tool.** The server address comes from `GET /api/playground/info` (`mcpServerUrl`, from `Mcp:OAuth:Resource`
or `Mcp:PublicUrl`), then the OAuth metadata, then the host name (cloud.ezofis.com: `https://mcp.ezofis.com/mcp`; anything
else: `https://mcp-nonprod.ezofis.com/mcp`). On localhost there is no MCP server, so the page points at dev and says so.

Not built yet, because the API has nothing behind them: the "Ask EZOFIS AI" assistant, organization-wide token and
credit meters, the AI steps and approvals of an agent's call in Logs, choosing MCP tools per person, the organization
switcher and the header search.

**Name dropdowns.** An input with `x-ezofis-lookup` gets a searchable list in the Console: it calls the list endpoint with your key when you click the box, shows names and sends the id. Typing an id by hand always works. A list that needs another input (the files of a repository) waits until that input is filled.

**Your key in the pages.** The Console and "Run it" on Get started use the key you paste (or the one you just created on Keys & access). It is kept for this tab only (`sessionStorage`) and is gone when the tab closes. MCP keys are never kept: they only work through the MCP server. Older versions kept the key in `localStorage`; `js/playground-common.js` removes that copy.

**Files.** `css/dev.css` (the only stylesheet: plain CSS, no build step), `js/dev-shell.js` (header, menu, toast and small helpers), `js/dev-endpoints.js` (reads `/api/playground/endpoints` for the Console and the reference), `js/dev-mcp.js` (AI tool setup), `js/playground-session.js` (your EZOFIS sign-in, for keys and usage), `js/playground-common.js` (`apiFetch` sends only `X-API-Key`), `js/playground-codegen.js` (code samples; they read the key from `EZOFIS_API_KEY`, so they never contain it). CSS and JS links carry `?v=<date>`: change it when you change those files, so browsers load the new copy. `apps/web/src/utils/playgroundPages.test.ts` checks that every page uses the shared files, that every linked file exists and that the old addresses redirect.

The folder is excluded from the web ESLint/Prettier runs.

## Public API description

`openapi.json` and `llms.txt` are open to anyone, so they hold **only** the public API (`PublicApiDocument` in
`services/api/src/Api/Services/Playground/`):

- only `[PublicApi]` operations (the same filter as `/api/playground/endpoints`);
- no `X-Tenant-Id` header (a key decides the organization) and no other security scheme than the `X-API-Key` header;
- only the schemas those operations use (directly or through other schemas); every other schema is dropped;
- a short public title and description instead of the internal Swagger text (sign-in flows, tenant setup).

The site address (`servers`, links in `llms.txt`) comes from the request (`X-Forwarded-Proto` + `Host`) and is added
per request; only the address-free document is cached (30 minutes). `llms.txt` uses the first sentence of each
endpoint summary.

**Because these are public, the XML summaries of `[PublicApi]` endpoints are public text.** Write them for API users:
no storage paths, tenant ids, internal services or team notes. Put maintainer notes in a normal `//` comment.

## Sign-in

The playground runs on the same site as the app, so `js/playground-session.js` reads the app's sign-in from the
browser (`localStorage` `identity` and `session`, base64 JSON; see `apps/web/src/stores/authUserStore.ts`) and sends
`Authorization: Bearer …` and `X-Tenant-Id` for key management. Every sign-in method of the app therefore works
(password, two-factor, Google, Microsoft). An old Classic (V5) sign-in is ignored. When there is no sign-in, or it has
expired, the page shows **Sign in to EZOFIS**, which opens `/sign-in?redirect=/playground/…`; after sign-in the app
returns there with a full page load (`isStaticPagePath` in `apps/web/src/utils/returnTo.ts`). If the app changes how
it stores the sign-in, change `playground-session.js` only. Signing out of EZOFIS signs you out of the playground; it
does not turn keys off (revoke or expiry does).

## Not supported yet

- Agents paths that nginx sends straight to the agents container (`/api/pdf/*`, `/api/report-agent/*`,
  `/api/ezDataImport`): they never reach the API, so keys don't work there.
- The rate limit is counted per API container; a scaled-out API would need a shared (Redis) counter.

## Local run

1. API: `cd services/api/src/Api && dotnet run --urls http://localhost:5000` (or `./scripts/dev-start.ps1`).
2. Web app: `cd apps/web && npm run dev` (http://localhost:3000).
3. Open **http://localhost:3000/playground/**, click **Sign in to EZOFIS**, and sign in with a UAT test account (never a
   production login). You come back to the API Keys page.

The Vite dev server does what nginx does in production: it forwards `/api` to the local API (`vite.config.ts`; set
`VITE_API_PROXY_TARGET` for another local address, never production) and opens `playground/index.html` for
`/playground/`. The playground must run on the same address as the app (`localhost:3000`), because it reuses the
app's sign-in from the browser.

## Clean-up later

Keys made before the hash change still have their plain key in `"ApiKey"` (tenant and catalog). Once the release is
confirmed, a follow-up release empties those columns.
