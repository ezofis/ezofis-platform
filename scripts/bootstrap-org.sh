#!/usr/bin/env bash
# One-time setup after the GitHub organization and this repository exist.
# Usage: scripts/bootstrap-org.sh <org-name> [repo-name]
# Replaces ORG_NAME in CODEOWNERS and the compose image names, and prints the settings to apply.
set -euo pipefail
ORG="${1:?usage: bootstrap-org.sh <org-name> [repo-name]}"
REPO="${2:-ezofis-platform}"
case "$ORG$REPO" in *[A-Z]*) echo "Use lowercase names (GHCR requires it)." >&2; exit 1;; esac
for f in .github/CODEOWNERS infra/compose/docker-compose.yml infra/azure/docker-compose.azure.yml; do
  sed -i.bak -e "s/ORG_NAME/${ORG}/g" -e "s|/ezofis-platform/|/${REPO}/|g" "$f" && rm -f "$f.bak"
done
cat <<MSG
CODEOWNERS now points at @${ORG}/<team>. Next, in GitHub (${ORG}/${REPO}):

1. Teams: create web-team, api-team, ai-team, platform-team.
2. Settings -> Secrets and variables -> Actions:
   Variables : DEPLOY_APPROVERS (comma-separated usernames), AZURE_WEBAPP_NAME,
               AZURE_RESOURCE_GROUP, SMOKE_BASE_URL, and the VITE_* build variables.
   Secrets   : AZURE_CREDENTIALS, EZOFIS_SIGNING_KEY (and AZURE_SUBSCRIPTION_ID if used).
3. Settings -> General: allow only squash merging; delete branch on merge.
4. Free plan: protection cannot be enforced; the CI gate + deploy gate + guard-main cover it.
   Paid (Team) plan: Settings -> Branches -> protect main, require the "CI gate" check,
   require 1 review from code owners, block direct pushes.
5. docs/devops/CUTOVER.md has the checklist for switching production deploys to this repo.
MSG
