# ADR-0001: One repository, grouped by kind

Date: 2026-10-31. Status: accepted.

## Context
EZOFIS V6 lived in three repositories (front end, API, orchestrator) kept in step by copy bots, plus two more for OCR and the office viewer. Teams waited on each other, the bots produced hundreds of noise commits, and each repo had its own conventions and (mostly no) CI.

## Decision
One repository, with every deployable in a folder named by kind:
- `apps/` for things users open (`web`, `mobile`)
- `services/` for things that run on a server (`api`, `agents`, `ocr`, `office-viewer`)
- `contracts/` for the agreed shapes between them
- `infra/` for deployment config, `docs/` for documentation, `.github/` for CI/CD

Each folder builds, tests and deploys independently (path-filtered pipelines, one image per service). Cross-area changes go through `contracts/`.

## Consequences
- One place for CI standards, code owners, secret scanning and dependency updates.
- A change to one folder does not run or redeploy the others.
- Git history from the old repos is not copied here (it holds old secrets and bot commits). The old repos are archived read-only and remain the place to look up history. Source commits are listed in `docs/devops/IMPORT_SOURCES.md`.
- Renaming a top-level folder later is expensive (workflows, Dockerfiles, docs). Treat the layout as stable.
