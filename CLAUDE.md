# CLAUDE.md — EZOFIS Platform monorepo

Kept short on purpose: it loads into every session. Don't `@`-import docs here; read them only when the task needs them (see "Read on demand").

EZOFIS V6: multi-tenant SaaS for workflows, forms, DMS, e-sign, dashboards/reports and AI agents.

| Path | What | Stack |
|---|---|---|
| `apps/web` | Web SPA (+ Capacitor 8) | React 19, Vite 6, TS, Mantine 8, Tailwind 4, TanStack, Zustand, Lingui |
| `apps/mobile` | Separate mobile app | React 18, JS, Vite 5, Capacitor 7 |
| `apps/office-addin` | Outlook and Word add-in (task pane), served by the web image at `/office-addin/` | React 19, Vite 6, TS, Office.js, MSAL, Vitest |
| `services/api` | Modular monolith | .NET 10, PostgreSQL (EF Core/Npgsql), Hangfire, MediatR |
| `services/agents` | AI orchestrator | Python 3.12 FastAPI, litellm, pgvector, Redis |
| `services/ocr` | OCR + EML→PDF | Tesseract, PaddleOCR, Playwright |
| `services/office-viewer` | WOPI host for Collabora | Node |

Prod: nginx in `app` routes `/api/*` → `api`, and `/api/ezDataImport`, `/api/pdf/*`, `/api/report-agent/*` → `agents`. Sub-projects with their own CLAUDE.md (loaded when you work there): `apps/web`, `apps/mobile`, `services/ocr`.

## Rules (always)
- **No secrets or real data** in commits (`.env`, `appsettings.*.json` with real values). Test data uses `@example.com`. Secrets live only in Azure App Settings.
- **Never call write endpoints on `cloud.ezofis.com`** from scripts or tests. Never set `Hangfire:SchemaName` to `hangfire` locally (`hangfire_local` is the default).
- **Multi-tenant:** every API call is scoped to a tenant (`X-Tenant-Id` or JWT `tid`). Never mix tenant data.
- **Branch flow:** short-lived branch → PR into `main` → `CI gate` green → code-owner review → deploy-approver approval → squash merge. No `testing` branch. Merging to `main` deploys to **nonprod**; prod is manual (build → staging slot → swap). Direct pushes to `main` are flagged by `guard-main.yml`.
- Old repos (`ezofis-app-v6`, `v6api`, `AIorchestrator`, `ez-ocr`, `ezofis-office-viewer`) are frozen; change code only here.
- **Web:** thin routes in `src/routes` → UI in `src/pages/<feature>`; use `components/base`, not raw Mantine/HTML; new APIs in `src/api/v6` via `axiosV6`; strings via Lingui (`t`, `<Trans>`); Tailwind tokens only, no raw hex; AI features use `<AiBrandIcon />`; run `npm run lint` (it sorts things). Tests: `*.test.ts(x)` next to the code.
- **Request actions:** validate form settings before stage settings (`validateBeforeAction` in `src/pages/requests/components/request/Request.tsx`).
- **API:** `<Module>.Domain/.Application/.Infrastructure`, registered via `Add<Module>*()` in `Program.cs`. Controllers are `sealed`, `[ApiController]`, `[Route("services/api/…")]`; private fields are `_camelCase`; errors are `{ "error": "…" }`. Tenant schema changes need SQL in `services/api/scripts/postgres/` plus the `*SchemaEnsuringMiddleware`.
- **Public API:** `[PublicApi]` endpoints also need an entry in `ExpectedPublic` (`PlaygroundPublicApiTests.cs`); their XML summary is public text, so no internal details. No playground copies of endpoints. See `docs/development/PLAYGROUND.md`.
- **Agents:** unit tests must not call real LLMs (use `fakes.py`/fakeredis). `python -m app.evals.run` costs money; don't run it unasked.
- **Mobile:** no hard-coded per-workflow labels, never show technical IDs, no live writes from tests.

## Commands
```bash
cd apps/web && npm install && npm run dev        # :3000; also build | test | type-check | lint
npx vitest run <file>                            # single web test
cd services/api && dotnet build SaaSApp.sln && dotnet test SaaSApp.sln
cd services/api/src/Api && dotnet run            # /swagger, /health
cd services/agents && pytest                     # docker compose up -d → :8010
cd apps/mobile && npm install && npm run dev     # :5173 (copy .env.example → .env.development.local)
./scripts/dev-start.ps1 [-Only api,web]          # whole stack, auto-reload
```
CI (`pr-checks.yml`) runs only for changed parts; `CI gate` is the required check.

## Read on demand (not loaded automatically)
- Setup, local env files, CI/deploy details: `docs/development/SETUP_AND_COMMANDS.md`
- Code conventions in full: `docs/development/CONVENTIONS.md`, `CONTRIBUTING.md`
- Architecture and request flow: `docs/architecture/ARCHITECTURE.md`; product overview: `OVERVIEW.md`; versions: `TECH_STACK.md`
- Known risks, outdated deps, NuGet advisories: `docs/operations/risks-and-upgrades.md`
- Release flow: `docs/decisions/0002-branching-and-releases.md`, `docs/devops/CUTOVER.md`
- Avoid reading `docs/architecture/mcp-server-design.md` in full (~180 KB); grep it.
- Code graph (Graphify, code-only, local): `docs/development/GRAPHIFY.md`

## Saving tokens
- If `graphify-out/graph.json` exists, find code with the graph before Grep: `graphify def NAME`, `graphify callers NAME [--depth 2]`, `graphify outline FILE`, `graphify importers FILE`, `graphify tests NAME` (use `Class.Method` for common names; trust the lines before "rg found"). Then read only the lines they point to. If the graph is missing or has no answer, search as usual. Don't build or rebuild the graph yourself.
- Search with Grep/Glob before opening files; read line ranges of big files.
- Skip `node_modules`, `dist`, `graphify-out/`, `.tanstack/`, `.vite/`, `apps/web/src/routeTree.gen.ts`, locale `messages.*`, and the tracked logs in `apps/web` (`*-errors.txt`, `*.log`, `tsc_out.txt`).
