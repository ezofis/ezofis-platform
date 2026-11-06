# Conventions

Each sub-project has its own conventions. Read its notes first: `apps/web/CLAUDE.md`, `apps/mobile/CLAUDE.md`, `services/agents/README.md`, `services/api/README.md`.

## Repo-wide
- **The repo is private, but treat it as if it could leak.** Use only fake data (`@example.com`) and never commit secrets.
- A PR merged to `main` deploys to nonprod automatically. Production is a manual release by deploy approvers (build, staging slot, swap).

## Branch flow
Short-lived `feature/…` branches → PR into `main` → CI gate → code-owner review → deploy-approver approval → squash merge. Full rules: [`CONTRIBUTING.md`](../../CONTRIBUTING.md). Why: [ADR-0002](../decisions/0002-branching-and-releases.md).

## Where code changes go
- Everything is changed in this repo: `apps/`, `services/`, `contracts/`, `infra/`, `.github/` and docs.
- The old repositories (`ezofis-app-v6`, `v6api`, `AIorchestrator`, `ez-ocr`, `ezofis-office-viewer`) are not changed any more. See `docs/devops/CUTOVER.md`.

## Web app (`apps/web/`)
- TypeScript + React function components. The `@` import alias maps to `apps/web/src`.
- Route files in `src/routes/` only call `createFileRoute` and render a `src/pages/<feature>/…Page` component.
- Use the components in `src/components/base` instead of raw Mantine or HTML. Check `src/routes/stories/*` to see how each is meant to be used.
- New back-end calls go in `src/api/v6/*` through `axiosV6`. Use TanStack Query for fetching and Zustand for state.
- User-facing strings use Lingui macros (`t`, `<Trans>`). ESLint enforces this.
- ESLint `perfectionist` sorts imports, keys and JSX props, and Prettier sorts Tailwind classes. Run `npm run lint` and `npm run format` instead of ordering things by hand.
- Tailwind classes should use project tokens (`bg-surface-*`, `text-accent-*`), with no raw hex. AI features use `<AiBrandIcon />`.
- Request-action validation order (form settings first, then stage settings) lives in `validateBeforeAction` (`src/pages/requests/components/request/Request.tsx`). See `apps/web/CLAUDE.md`.
- Tests: Vitest, `*.test.ts(x)` next to the code (for example `src/features/sub-workflow/subWorkflow.test.ts`).

## API (`services/api/`)
- Clean Architecture per module: `<Module>.Domain` / `.Application` / `.Infrastructure`. Each layer registers itself with an `Add<Module>Application()` or `Add<Module>Infrastructure(config)` extension method that `Program.cs` calls.
- Namespaces: `SaaSApp.<Area>…`. Controllers are `sealed`, use `[ApiController]` and `[Route("services/api/…")]`, and get services through constructor injection. Private fields are named `_camelCase`.
- Both patterns are used: MediatR commands/queries (with `TransactionBehavior`) and direct service classes (`services/api/src/Api/Services/*Service.cs` behind `I*Service` interfaces). Most newer controllers call services directly.
- Multi-tenancy: every tenant-scoped call needs a resolved tenant (`X-Tenant-Id` or JWT `tid`). Tenant tables are created or upgraded lazily by the `*SchemaEnsuringMiddleware` classes and the SQL in `services/api/scripts/postgres/`.
- Config is through the options pattern (`services/api/src/Api/Options`) and env vars use `__` (for example `Hangfire__RunServerInApi`).
- Error handling: controllers often `try/catch (Exception ex)` and return `BadRequest(new { error = ex.Message })`. Responses use the shape `{ "error": "…" }`. Logging uses Serilog with a correlation ID (`X-Correlation-ID`).
- Tests: xUnit projects in `services/api/tests/<Module>.Infrastructure.Tests`.

## Agents (`services/agents/`)
- FastAPI, Pydantic models, and settings in `apps/web/config.py` (pydantic-settings, env-driven).
- Prompts and skills are data, kept in `services/agents/skills/` and the `apps/web/*_skills/` packages, and can also be loaded from the DB (`AGENT_PACKS_FROM_DB`, `AP_PIPELINE_FROM_DB`).
- Structured JSON logs carry a `correlation_id`. Guardrail rejections return generic messages only.
- Tests: pytest in `services/agents/tests/test_*.py` with fakes (`fakes.py`, fakeredis). Tests must not call real LLMs. The eval harness is separate.

## Mobile (`apps/mobile/`)
- Plain JS/JSX. Rules are in `apps/mobile/CLAUDE.md`: don't hard-code per-workflow labels, never show technical IDs, and never make live writes from tests.
