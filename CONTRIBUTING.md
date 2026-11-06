# Contributing

## Flow
```
feature/short-name ──PR──► main ──(approved PR, CI gate green)──► nonprod (automatic) ──► prod (manual, by approvers)
```
1. `git switch main && git pull && git switch -c feature/short-name` (also `fix/…`, `chore/…`, `docs/…`).
2. Keep the branch small and short-lived (aim for under 2 days). Commit often.
3. Open a PR **from your own GitHub account** into `main`. Fill in the template.
4. The **CI gate** must be green. It runs only the checks for the folders you changed, plus a secret scan.
5. A code owner of each changed folder reviews (see `.github/CODEOWNERS`). Going live in production is a separate, manual step by a deploy approver (see `docs/devops/release-flow-for-approvers.pdf`); a developer guide is in `docs/devops/developer-guide-visual.pdf`.
6. Merge with **squash**. Delete the branch.
7. Never push directly to `main`. A direct push opens an issue and is never deployed.

Unfinished work goes in behind a feature flag so `main` is always safe to deploy. If a change is bad, revert the PR.

## Working across areas
- Changing an API or agents endpoint? Update the file in `contracts/` **in the same PR** and tell the consuming team. Add fields freely; do not remove or rename without a deprecation period (one release).
- A feature that spans web, API and agents is **one PR** when the parts must ship together, otherwise one PR per area in this order: contract → provider (API/agents) → consumer (web/mobile).
- Database changes must be backward compatible: old code must keep working while the new one rolls out.

## Rules
- No secrets, customer data or real tenant IDs in the repo. Use `@example.com` test data. The secret scan blocks the PR.
- Never call write endpoints on `cloud.ezofis.com` from scripts or tests.
- Per-area rules: `apps/web/CLAUDE.md`, `apps/mobile/CLAUDE.md`, `services/*/README.md`, `docs/development/CONVENTIONS.md`.

## Commit and PR titles
`area: short imperative summary`, for example `api: add tenant filter to report query`. Area is one of `web`, `mobile`, `api`, `agents`, `ocr`, `viewer`, `infra`, `ci`, `docs`.
