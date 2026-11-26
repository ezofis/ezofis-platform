# Contracts

The agreed shape of every call that crosses an area boundary. Teams build against these files, not against each other's code.

| File (to be added) | Provider | Consumers |
|---|---|---|
| `api.openapi.json` | `services/api` (exported from Swagger on build) | `apps/web`, `apps/mobile`, `services/agents` |
| `agents.openapi.json` | `services/agents` (exported from FastAPI) | `services/api`, `apps/web` |
| `ocr.openapi.json` | `services/ocr` | `services/agents` |

Rules:
1. The provider updates the file in the same PR as the code change.
2. Additive changes are free. Removing or renaming a field needs one release of overlap.
3. Consumers generate their client from the file (web: `openapi-typescript`). A breaking change turns their type-check red in the same PR.
4. CI will diff the file against `main` and flag breaking changes (planned, Phase 4 of `docs/devops/PLAN.md`).

The files are not generated yet. First task for the api-team and ai-team: export the current Swagger and FastAPI specs here.

## MCP manifest
`contracts/mcp/` holds the reviewed decision for every API route about the EZOFIS MCP server (toolset files, the OpenAPI snapshot and the generated `tools.json` / `routes.json`). See [`contracts/mcp/README.md`](mcp/README.md).
