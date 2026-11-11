#!/usr/bin/env bash
# Creates or updates the two Azure timers that start the error-watch workflows. Safe to re-run (also how the token is rotated).
# It asks for the GitHub token on the terminal (hidden, never echoed, never put on a command line or in a file).
#   Token: GitHub > Settings > Developer settings > Fine-grained tokens. Resource owner: ezofis. Only this repository.
#          Permission: Actions = Read and write (nothing else). Expiry: 1 year, then re-run this script with a new one.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
SUBID=3dd01d44-7e06-4ad3-9fb9-1f0dfe1a918e; RG=ezofis-prod-rg
az account set --subscription "$SUBID"
printf 'GitHub token (hidden): '; read -rs GH_TOKEN; echo
[ -n "$GH_TOKEN" ] || { echo "no token given"; exit 1; }
# Check the token can reach the repo before anything is created (read-only call; the token is sent only to api.github.com).
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/ezofis/ezofis-platform/actions/workflows/error-watch.yml)
[ "$code" = "200" ] || { echo "GitHub answered $code for the workflow: check the token's repository and Actions permission"; exit 1; }
az deployment group create -g "$RG" --name errorwatch-trigger --template-file "$HERE/main.bicep" \
  --parameters githubToken="$GH_TOKEN" --query "properties.provisioningState" -o tsv
unset GH_TOKEN
az logic workflow list -g "$RG" --query "[?starts_with(name,'ezofis-errorwatch')].{name:name,state:state}" -o table
