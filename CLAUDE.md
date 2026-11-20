# CLAUDE.md — EZOFIS Platform monorepo

EZOFIS V6 is a multi-tenant SaaS platform for workflow automation, forms, document management (repository/DMS), e-signatures, dashboards and reports, with AI agents (AP invoice processing, OCR, summaries, chat/RAG). The repo holds six deployable parts:
- `apps/web`: React 19 + Vite web SPA, also packaged with Capacitor
- `apps/mobile`: a separate React 18 + Capacitor 7 app
- `services/api`: ASP.NET Core .NET 10 modular monolith on PostgreSQL, with Hangfire
- `services/agents`: Python FastAPI AI orchestrator
- `services/ocr`: OCR and EML-to-PDF HTTP service (Tesseract, PaddleOCR, Playwright)
- `services/office-viewer`: Node WOPI host for Collabora Online

Shared: `contracts/` (API contracts), `infra/` (deploy config), `docs/`.

In production, nginx in the `app` container routes `/api/*` to `api` and a few paths to `agents`. `app`, `api` and `agents` run on Azure App Service as multi-container Docker. `ocr` and the office viewer are being moved from Azure Container Apps to a VM.

## Read first
- `README.md` (map of the repo) and `CONTRIBUTING.md` (how we work).
- `apps/web/CLAUDE.md`, `apps/mobile/CLAUDE.md`, `services/ocr/CLAUDE.md` have detailed per-project rules.
- Layout decision: `docs/decisions/0001-monorepo-layout.md`. Release flow: `docs/decisions/0002-branching-and-releases.md`.
- This repo was created on 31 Oct 2026 from the old `ezofis-app-v6`, `ez-ocr` and `ezofis-office-viewer` repos. Production still deploys from the old repo until `docs/devops/CUTOVER.md` is complete.

## Branch flow
Work from **`main`** with short-lived branches: `feature/…` → PR into `main` → CI gate green → code-owner review → approval by a deploy approver → squash merge. There is no `testing` branch. Open PRs from your own GitHub account. Details: @docs/development/CONVENTIONS.md

## Key commands
```bash
# Whole stack locally, with auto-reload (checks that nothing points at production)
./scripts/dev-start.ps1
./scripts/dev-pull.ps1                     # update from main
# Web app
cd apps/web && npm install && npm run dev      # http://localhost:3000
npm run build | npm test | npm run type-check | npm run lint

# API
cd services/api && dotnet build SaaSApp.sln && dotnet test SaaSApp.sln
cd services/api/src/Api && dotnet run               # /swagger, /health

# Agents
cd services/agents && docker compose up -d          # :8010
cd services/agents && pytest

# Mobile (local API: copy apps/mobile/.env.example to apps/mobile/.env.development.local)
cd apps/mobile && npm install && npm run dev    # http://localhost:5173
./scripts/dev-start.ps1 -Only api,mobile
```
More details: @docs/development/SETUP_AND_COMMANDS.md

## Important rules
- **Never commit secrets**, real customer data, or `.env` / `appsettings.*.json` with real values. Use `@example.com` test data. The repo is private; treat it as if it could leak.
- **A merge to `main` deploys to nonprod** (`.github/workflows/deploy-nonprod.yml`, web app `ezofis-nonprod-app`), only if the commit came from a merged PR and the `CI gate` check passed on its final commit. **Production is manual**: `Build images (prod)` → `Deploy to prod staging slot` → `Swap prod`, run by a person in the `DEPLOY_APPROVERS` variable (the swap is the approval step, and swapping again is the rollback). See `docs/devops/release-flow-for-approvers.pdf`. The older `deploy.yml` (old production app) stays off until `docs/devops/CUTOVER.md` is complete. A direct push to `main` opens an issue (`guard-main.yml`) and is never deployed.
- Secrets live in Azure App Settings only: `EzofisAuth__SigningKey`, `Hangfire__DashboardUser` / `Hangfire__DashboardPassword` (API) and `CONSOLE_USER` / `CONSOLE_PASSWORD` (agents). The deploy script never copies keys from files.
- Local API runs use their own Hangfire schema: in `Development`, `Hangfire:SchemaName` defaults to `hangfire_local` (production keeps `hangfire`), so jobs queued on a laptop never reach the production server. Never set it to `hangfire` locally. See `services/api/src/Api/Configuration/HangfireStorageSchema.cs`.
- Never call write endpoints on `cloud.ezofis.com` from scripts or tests.
- Multi-tenant: every API call is scoped to a tenant (`X-Tenant-Id` header or JWT `tid`). Never mix tenant data.
- Web: thin routes in `src/routes`, UI in `src/pages`; use `components/base`; new APIs in `src/api/v6`; strings via Lingui; run `npm run lint`, which auto-sorts.
- Request actions: always validate form settings before stage settings (`validateBeforeAction`).
- API: Domain/Application/Infrastructure per module, registered through `Add<Module>*()` in `Program.cs`. Tenant schema changes need SQL in `services/api/scripts/postgres/` plus the schema-ensuring middleware.
- Agents: unit tests must not call real LLMs. `python -m app.evals.run` costs money.
- API Playground keys (`X-API-Key`) work on the **public** endpoints (marked `[PublicApi]`) through `PlaygroundApiKeyMiddleware`, as the key owner. Making an endpoint public also means adding it to `ExpectedPublic` in `PlaygroundPublicApiTests.cs`, and its XML summary becomes public text (`/api/playground/openapi.json`, `llms.txt`): no internal details there. Don't add playground copies of endpoints. Details: `docs/development/PLAYGROUND.md`.

## Reference docs
@docs/architecture/OVERVIEW.md
@docs/architecture/TECH_STACK.md
@docs/architecture/ARCHITECTURE.md
@docs/development/CONVENTIONS.md
@docs/operations/risks-and-upgrades.md
