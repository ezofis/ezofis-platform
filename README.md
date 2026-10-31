# EZOFIS Platform

One repository for the whole EZOFIS V6 platform: web and mobile apps, the API, the AI agents, OCR and the office viewer.

## Map

| Path | What it is | Stack | Owner team |
|---|---|---|---|
| [`apps/web`](apps/web) | Web app (also packaged with Capacitor) | React 19, Vite, TypeScript | web-team |
| [`apps/mobile`](apps/mobile) | Mobile app | React 18, Capacitor 7 | web-team |
| [`services/api`](services/api) | Core API, multi-tenant, background jobs | .NET 8, PostgreSQL, Hangfire | api-team |
| [`services/agents`](services/agents) | AI orchestrator (chat, AP, report agent, OCR calls) | Python 3.12, FastAPI | ai-team |
| [`services/ocr`](services/ocr) | OCR and EML-to-PDF HTTP service | Python 3.11, Tesseract, PaddleOCR | ai-team |
| [`services/office-viewer`](services/office-viewer) | WOPI host for Collabora Online | Node 20, Express | platform-team |
| [`contracts`](contracts) | API contracts shared between teams | OpenAPI | api-team + consumers |
| [`infra`](infra) | Compose files, Azure and VM deployment config | Docker, Azure | platform-team |
| [`docs`](docs) | Architecture, development, operations, decisions, DevOps plan | Markdown | everyone |
| [`.github`](.github) | CI/CD, templates, code owners | GitHub Actions | platform-team |

## Start here
- New to the repo: [`docs/development/SETUP_AND_COMMANDS.md`](docs/development/SETUP_AND_COMMANDS.md), then `make help`.
- How we work (branches, PRs, releases): [`CONTRIBUTING.md`](CONTRIBUTING.md).
- How the system fits together: [`docs/architecture/ARCHITECTURE.md`](docs/architecture/ARCHITECTURE.md).
- Why the repo looks like this, and the roadmap: [`docs/decisions`](docs/decisions) and [`docs/devops/PLAN.md`](docs/devops/PLAN.md).
- Moving production deploys to this repo: [`docs/devops/CUTOVER.md`](docs/devops/CUTOVER.md).

## The rule that keeps teams independent
Each folder under `apps/` and `services/` builds, tests and deploys on its own. A pull request only runs the checks for the folders it changes. Teams talk to each other through the files in [`contracts/`](contracts), not through each other's code. See [ADR-0001](docs/decisions/0001-monorepo-layout.md).
