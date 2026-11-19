# API Playground

The API Playground lets an EZOFIS user create an **API key** and call the EZOFIS API with it, from the playground
pages or from their own scripts. It replaced the separate `v6playground` app (Render host) in November 2026.

## Where it lives

| Part | Folder | Runs in |
|---|---|---|
| Pages (plain HTML/JS, no build step) | `apps/web/public/playground/` | `app` container (nginx), served at `/playground/` |
| Key storage and usage log | `services/api/src/Modules/Playground/Playground.Infrastructure/` | `api` container |
| Key check on every request | `services/api/src/Api/Middleware/PlaygroundApiKeyMiddleware.cs` + `Services/Playground/` | `api` container |
| Key endpoints (`/api/playground/*`) | `services/api/src/Api/Controllers/Playground/PlaygroundController.cs` | `api` container |
| SQL | `services/api/scripts/postgres/CreatePlaygroundApiKey{Schema,Catalog}.sql` (embedded in the module) | tenant DB / catalog DB |

No extra container, host or nginx route is needed.

## How a key works

1. **Create:** `POST /api/playground/keys` with `userName` + `password` (JSON body), optional `tenantId`,
   `daysValid` (max 365) and `scope` (`read` default, or `read-write`). The response holds the full key **once**.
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

Keys can call only endpoints marked `[PublicApi]` (`services/api/src/Api/Swagger/PublicApiAttribute.cs`), on the
action or on the whole controller. Only those are listed in the playground reference (`/api/playground/endpoints`).
Normal signed-in calls are not affected.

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
| `GET /api/playground/info` | none | Social sign-in client ids, rate limit, scopes |
| `POST /api/playground/keys` | password in body | Sign in and create a key (shown once) |
| `GET /api/playground/keys` | key or token | Your keys (hint only) |
| `DELETE /api/playground/keys/{id}` | key or token | Revoke one of your keys |
| `GET /api/playground/usage` | key or token | Your usage summary and last 500 calls |
| `GET /api/playground/endpoints` | key or token | The public part of the OpenAPI v1 document, with dropdown hints (works while Swagger is off) |

## Pages

`index.html` (create a key), `my-api-keys.html` (list, revoke), `usage-report.html`, `try-api.html` (the public endpoints
from `/api/playground/endpoints`), guided pages that call the real endpoints (`workflow-*.html`, `inbox.html`,
`move-next.html`, `upload-file.html`, `download-file.html`, `repository-filter.html`), `examples.html`,
`playground-documentation.html`. Shared helpers: `js/playground-common.js` (`apiFetch` sends only `X-API-Key`).
The folder is excluded from the web ESLint/Prettier runs.

## Not supported yet

- Google/Microsoft sign-in on the create page (the pages don't send an id token yet).
- Accounts with two-factor sign-in.
- Agents paths that nginx sends straight to the agents container (`/api/pdf/*`, `/api/report-agent/*`,
  `/api/ezDataImport`): they never reach the API, so keys don't work there.
- The rate limit is counted per API container; a scaled-out API would need a shared (Redis) counter.

## Local run

Run the API (`cd services/api/src/Api && dotnet run`) and serve `apps/web/public` with `/api` proxied to the API
(the Vite dev server does this; or any static server with a proxy). Open `http://localhost:<port>/playground/`.
Use a UAT test account, never a production login.

## Clean-up later

Keys made before the hash change still have their plain key in `"ApiKey"` (tenant and catalog). Once the release is
confirmed, a follow-up release empties those columns.
