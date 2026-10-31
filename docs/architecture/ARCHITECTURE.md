# Architecture

## Runtime picture (production)

```
Browser / Capacitor app
        │  HTTPS (TLS ends at Azure)
        ▼
┌──────────── app container (nginx :80, apps/web/nginx.conf) ────────────┐
│  serves the SPA (apps/web/dist)                                         │
│  /api/ezDataImport, /api/pdf/*, /api/report-agent/*  ─► agents:8000 │
│  /api/*                                              ─► api:5000    │
└────────────────────────────────────────────────────────────────────┘
        │                                   │
        ▼                                   ▼
  api (ASP.NET Core)  ◄── HTTP ──  agents (FastAPI)  (EZOFIS_API_BASE=http://app/api)
   │  Hangfire server in-process     │
   ├─ PostgreSQL catalog + tenant DBs ├─ PostgreSQL orchestrator DB (+ pgvector), catalog DB
   ├─ Redis (optional cache)          ├─ Redis (sessions, rate limit, cache)
   └─ Azure Blob Storage              └─ Azure OpenAI / Qwen LLMs, Azure Blob
```

Compose files: `docker-compose.yml` (simple app+api) and `docker-compose.azure.yml` (full stack). CI rewrites the live compose in `.github/scripts/deploy-azure-compose.sh`.

## Web front end — `apps/web/`
Detailed notes are already in `apps/web/CLAUDE.md`. Key points:
- Entry: `apps/web/src/main.tsx` sets up the providers: Mantine, TanStack Query, MSAL, Google OAuth, Lingui and PostHog. The router tree is generated in `apps/web/src/routeTree.gen.ts`.
- `apps/web/src/routes/` contains thin file-based routes (`_app/` = signed-in shell, `_auth/`, `embed/`, `portal/`, `sign-request/`, `stories/`, `form-builder/`, `workflow-builder/`, `playground/`). The real UI lives in `apps/web/src/pages/<feature>/`.
- `apps/web/src/api/`: `axios.ts` has the V5 legacy clients (`_axios`, and `axiosCrypto` which AES-encrypts bodies). `axiosV6` (Bearer token) calls `VITE_V6_BASE_URL`. New work goes in `apps/web/src/api/v6/` and `apiRouter.ts`.
- State: Zustand. The global session store is `apps/web/src/stores/authUserStore.ts`. Feature stores sit next to their feature.
- Shared UI: `apps/web/src/components/base` (wrapped Mantine components), `apps/web/src/components/common`.
- `apps/web/src/pages/mobile/` holds mobile screens, picked with `<AdaptiveScreen>`.

## Back-end API — `services/api/` (modular monolith, `services/api/SaaSApp.sln`)
- Entry: `services/api/src/Api/Program.cs`. It loads config (`appsettings*.json` + env vars) and sets up Serilog, multi-tenancy and the catalog, and Redis or in-memory cache. It configures JWT auth with three schemes (Entra ID, Auth0, Ezofis) and registers each module. It also sets up Hangfire (PostgreSQL storage, optional in-process server), controllers, MediatR, Swagger, health checks and CORS.
- `services/api/src/Api/Controllers/`: 35 REST controllers (Workflows, Form, Repositories, Dms, Dashboard, ReportBuilder, ReportAiBuilder, SignRequests, Connector, EmailIngest, BillingCredits, Branding, Users, Tenant, Signup, Admin/, Auth/, …).
- `services/api/src/Api/Middleware/`: tenant connection resolution, "schema ensuring" middlewares (these create or upgrade tenant tables on first use), activity/event/performance logging, repository share context.
- `services/api/src/BuildingBlocks/`: `Catalog` (tenant registry), `MultiTenancy` (tenant from the `X-Tenant-Id` header or the JWT `tid` claim), `Security` (JWT and policies), `Logging` (Serilog, correlation ID), `SharedKernel` (base entities, domain events).
- `services/api/src/Modules/<Name>/{Domain,Application,Infrastructure}`: Users, Workflow (the largest: designer, instances, forms, AP agent, SAP/HANA, end-sync), Repository, Dms, BlobStorage, Billing, Reporting, ActivityLog.
- `services/api/src/Workers/HangfireWorker`: a standalone Hangfire worker. Production runs the Hangfire server inside the API instead (`Hangfire__RunServerInApi=true`).
- `services/api/scripts/` and `services/api/scripts/postgres/`: SQL and PowerShell scripts for catalog and tenant schema. Some services load these at runtime (see the comment in `services/api/Dockerfile`).

Request flow: nginx → controller → service or MediatR handler → EF Core / Npgsql on the **tenant DB** chosen by `TenantConnectionMiddleware` → domain events are dispatched after `SaveChanges` → background work goes to Hangfire.

## AI agents — `services/agents/`
- Entry: `services/agents/app/main.py` (FastAPI). Main endpoints: `POST /chat`, `POST /actions/{id}/confirm`, `/health`, `/metrics`, `/console` (an admin UI for LLM config and agent packs), `/api/pdf/*`, `/api/report-agent/*`, `/api/ezDataImport`, `/api/agents/form-sync`, `/api/packaging/*`, plus the FTL router.
- Pipeline: guardrails (content filter → Redis rate limiter → permission check) → intent classification → dispatcher → agent. Every request writes a PII-redacted audit row to Postgres. See `services/agents/README.md`.
- Code layout: `services/agents/app/agents/` (agent implementations), `*_skills/` (prompt and skill packs), `ap_pipeline/`, `report_agent/`, `ftl/`, `llm/`, `control/` (guardrails, metrics), `integrations/`. `services/agents/skills/` holds the skill content files.
- DB migrations: `services/agents/db/migrations/*.sql`. They are applied by Postgres init scripts in `services/agents/docker-compose.yml`.
- Settings: `services/agents/app/config.py` (pydantic-settings, read from env / `.env`).

## Mobile — `apps/mobile/`
This is a standalone React app. It calls the V6 API directly with a Bearer token and `X-Tenant-Id` (`apps/mobile/src/api.js`, `wf.js`, `repo.js`). Details are in `apps/mobile/CLAUDE.md`.

## External services
Azure OpenAI, a self-hosted Qwen endpoint, Google Gemini (called from the browser), Microsoft Entra ID, Google OAuth, Auth0, Azure Blob Storage, Application Insights, Azure Key Vault, PostHog, Collabora/WOPI office viewer, SAP/HANA, QuickBooks, WatchFox (webhook), Jira gateway (`services/api/tools/jira-gateway`), and the legacy EZOFIS V5 API (`eztapi.ezofis.com`).
