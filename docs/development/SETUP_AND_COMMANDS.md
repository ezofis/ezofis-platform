# Setup and commands

Nothing here has been run during this analysis. Treat these as the documented commands.

## Web app — `apps/web/`
Copy `apps/web/.env.example` to `apps/web/.env` and set the values. `VITE_BASE_URL` is required by `apps/web/src/env.ts`. It can be a full address or a path such as `/`, which means "the site the page was opened on" (`apps/web/src/utils/origin.ts`), so one build works on every name it is served on (see `docs/devops/custom-domains.md`).

```bash
cd apps/web
npm install            # only package-lock.json is committed; Dockerfile uses `npm ci`
npm run dev            # Vite on http://localhost:3000
npm run build          # lingui extract + compile, vite build, tsc
npm run serve          # preview the production build
npm test               # vitest run (about 30 *.test.* files in src/)
npm run type-check     # tsc -b
npm run lint           # eslint . --fix   (note: this changes files)
npm run format         # prettier . --write (this changes files)
npm run pre-commit     # type-check + lint + format
```
Package manager: `apps/web/CLAUDE.md` says to use pnpm, and there is a `pnpm-workspace.yaml`. But only `package-lock.json` is committed, and `pnpm-lock.yaml` is git-ignored. Which one is correct: Unknown – needs confirmation.

Single test: `npx vitest run src/features/sub-workflow/subWorkflow.test.ts`

Capacitor: `npx cap sync android|ios` after `npm run build`. The exact release steps: Unknown – needs confirmation.

## API — `services/api/`
Requirements: .NET 10 SDK, PostgreSQL (for a scratch DB: `docker compose -f services/api/docker-compose.postgres.yml up -d`, port 5433).

```bash
cd services/api
dotnet restore SaaSApp.sln
dotnet build SaaSApp.sln
dotnet test SaaSApp.sln                  # xUnit: Workflow.Infrastructure.Tests, Reporting.Infrastructure.Tests
cd src/Api && dotnet run                 # https://localhost:5001/swagger, /health, /hangfire
```
Config: copy `services/api/src/Api/appsettings.example.json` to `appsettings.Development.json`.
Background jobs: a local run (`Development`) uses its own Hangfire schema, `hangfire_local`, created on first start. Jobs queued locally stay there and never reach the production server. The database login needs permission to create that schema once. The local Hangfire server is off by default; set `Hangfire:RunServerInApi=true` to run queued jobs locally. DB setup: see `services/api/scripts/00_MASTER_SETUP_README.md` and `services/api/scripts/SCRIPTS_INDEX.md`. `services/api/README.md` still describes the older SQL Server `CreateDatabase.ps1` flow, so it may be out of date.
Lint/format: no analyzer or `dotnet format` config was found. Unknown – needs confirmation.

## Agents — `services/agents/`
```bash
cd services/agents
docker compose up -d                              # app on :8010, Postgres+pgvector :5432, Redis :6379 (needs services/agents/.env)
docker compose --profile monitoring up -d         # also Prometheus + Grafana
pip install -r requirements.txt                   # local, Python 3.12
pytest                                            # tests/ (fakeredis; asyncio_mode=auto)
python -m app.evals.run                           # eval harness: calls REAL LLMs and costs money
```

## Mobile — `apps/mobile/`
See `apps/mobile/CLAUDE.md`: `npm install`, `npm run dev`, `npm run build`, `tests/e2e/run_all.sh`.

The app calls `https://dev.ezofis.com/api` (every build, store releases included, since 6.2.1) unless `VITE_API_BASE` says otherwise. For local work, copy `apps/mobile/.env.example` to `apps/mobile/.env.development.local` (`VITE_API_BASE=/api`, `VITE_API_PROXY_TARGET=http://localhost:5000`). The Vite dev server (http://localhost:5173) then forwards `/api` to the local API, so sign-in works in the browser with no CORS problem. Vite reads that file only for `npm run dev`, so release builds and test APKs keep the default address.

## Run everything locally (auto-reload)
Use the dev servers, not IIS, Caddy or production Docker images. They reload by themselves when files change, so `git pull` updates the running stack.

| Part | Started by `dev-start.ps1` with | Reloads after a pull |
|---|---|---|
| Web app | `npm run dev` (Vite, http://localhost:3000) | Browser page reloads |
| API | `dotnet watch run` (http://localhost:5000) | Rebuilds and restarts |
| Agents | `docker compose up` (uvicorn `--reload`, http://localhost:8010) | Restarts in the container |
| Mobile (only with `-Only …,mobile`) | `npm run dev` (Vite, http://localhost:5173, `/api` → local API) | Browser page reloads |

```powershell
./scripts/dev-start.ps1            # checks settings, then opens one window per part
./scripts/dev-start.ps1 -Only app,api
./scripts/dev-start.ps1 -Only api,mobile   # mobile app against the local API (not started by default)
./scripts/dev-start.ps1 -DryRun    # checks only
./scripts/dev-pull.ps1             # switch to main, pull, and do only the extra steps needed
```

Local settings (all git-ignored). `dev-start.ps1` refuses to start if any of them points at production:

| File | Setting | Local value |
|---|---|---|
| `apps/web/.env` | `VITE_BASE_URL`, `VITE_V6_BASE_URL` | `http://localhost:5000/api` (the example file points at production) |
| `services/agents/.env` | `EZOFIS_API_BASE` | `http://host.docker.internal:5000/api` (the default is production) |
| `services/api/src/Api/appsettings.Development.json` | `ConnectionStrings:DefaultConnection` | the tester database login |
| same file | `Hangfire:SchemaName` | `hangfire_local` (never `hangfire`) |
| same file | `EzofisBlobStorage:ConnectionString` | empty (file storage off) or a **test** storage account. Never a placeholder: that makes every request fail |
| `services/agents/.env` | `EZOFIS_LOGIN_EMAIL`, `EZOFIS_LOGIN_PASSWORD` | the EZOFIS UAT test-tenant login |
| `services/agents/.env` | `EZOFIS_ENV` | `trial` (never `live`) |
| `apps/mobile/.env.development.local` | `VITE_API_BASE` | `/api` (unset means dev.ezofis.com) |
| same file | `VITE_API_PROXY_TARGET` | `http://localhost:5000` |

`dev-start.ps1` also refuses while required values (database login, UAT login, `CATALOG_DATABASE_URL`) still contain `REPLACE_ME` / `YOUR_…` placeholders, and shows a note for optional ones (LLM keys, file storage).

`dev-pull.ps1` runs `npm ci` when `apps/web/package-lock.json` (or, once you've installed it, `apps/mobile/package-lock.json`) changed (or tells you to stop the web app first if it's running), rebuilds the agents container when `services/agents/requirements.txt` or `services/agents/Dockerfile` changed, and warns when database schema code changed, because the first request then changes tables in the shared database. Files the dev server regenerates (`apps/web/src/routeTree.gen.ts`, `apps/web/tsconfig.tsbuildinfo`, locale `messages.*`) don't count as your changes: `dev-pull.ps1` resets them and continues.

## Whole stack with Docker
```bash
docker compose -f docker-compose.azure.yml up    # needs .env.azure (copy .env.azure.example)
```

## CI / deploy
- **`.github/workflows/pr-checks.yml`** runs on every PR into `main`, only for the parts that changed, plus an always-on secret scan. It deploys nothing. Its last job, **`CI gate`**, is the one check that must be green.
  - `services/api/`: `dotnet build` + `dotnet test`
  - `services/agents/`: `pytest`, skipping 4 tests that already failed when the repos were merged (listed in the workflow)
  - `apps/web/`: type-check, `vitest` (6 files excluded, listed in the workflow), `npm run build`
  - `apps/mobile/`: `npm run build`; `services/ocr/`: syntax check; `services/office-viewer/`: install + syntax check
- **`.github/workflows/deploy.yml`** builds and deploys `apps/web`, `services/api` and `services/agents` to Azure. Its push trigger is **off until cutover** (`docs/devops/CUTOVER.md`); it can be run manually by a person listed in `DEPLOY_APPROVERS`.
  - It builds only the services that changed (or are ticked on a manual run), pushes `:latest` and `:sha-<short>` to GHCR, pins those tags in the Azure compose with `.github/scripts/deploy-azure-compose.sh`, and smoke-checks the site.
  - Its first job, `Approved PR check`, blocks the build unless the commit came from a merged PR, the `CI gate` passed on the PR's final commit, and a `DEPLOY_APPROVERS` user approved that commit.
- **`.github/workflows/images-services.yml`** builds the OCR and office-viewer images into GHCR on a push to `main`. No deploy yet (they move to a VM).
- **`.github/workflows/guard-main.yml`** opens an issue for any commit on `main` that did not come from a merged PR.
- The JWT signing key is read only from the optional `EZOFIS_SIGNING_KEY` GitHub secret. When that isn't set, the deploy keeps the key already in Azure.
- The API smoke check accepts 200/401/404 from `/hangfire`, because the dashboard is password-protected.
