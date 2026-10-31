# ADR-0002: Short-lived branches into `main`, gated deploys (free GitHub plan)

Date: 2026-10-31. Status: accepted, review after 60 days.

## Context
The old flow batched everything in a `testing` branch and released it together, so one broken feature blocked the rest. The free GitHub plan cannot enforce branch protection, required reviews or environment approvals on private repositories.

## Decision
- `feature/*` → PR → `main`. No long-lived `testing` branch. Unfinished work ships behind a feature flag.
- The **CI gate** check (secret scan plus checks for the changed folders) must pass.
- Deploys are gated in `deploy.yml`: a commit deploys only if it came from a merged PR, the CI gate passed on its final commit, and a person in the `DEPLOY_APPROVERS` variable approved that commit.
- `guard-main.yml` opens an issue for any direct push to `main`.
- On a paid plan, turn on branch protection requiring the CI gate and code-owner review; the gates above stay as a second line.

## Consequences
- Until a staging environment exists (Phase 3 of `docs/devops/PLAN.md`), the PR author tests locally with the test tenant and the reviewer checks the PR. This is the weakest point of the flow.
- If the team wants the old batched flow back, create a `testing` branch and change `pr-checks.yml` to also run on PRs into it. Record the reason as a new ADR.
