#!/usr/bin/env bash
# One-time setup so GitHub Actions can deploy to the PROD web app (its staging slot and the swap), with no stored password.
#   infra/azure/nonprod/setup-github-deploy.sh
# Needs: az logged in as someone who can create an app registration and assign a role on the nonprod web app,
#        gh logged in with admin rights on the repository.
# Creates (safe to re-run):
#   - an Entra app registration "ezofis-prod-github-deploy" with a federated credential that only accepts workflows
#     running on the main branch of this repository (OIDC; there is no secret to leak or rotate)
#   - the role "Website Contributor" for that app on the prod web app ONLY (its slots are covered; nothing else in the resource group)
#   - the repository variables AZURE_PROD_CLIENT_ID and AZURE_PROD_SUBSCRIPTION_ID (AZURE_TENANT_ID is shared); prod has NO automatic run: only manual workflows
# To remove it all later: az ad app delete --id <client id>, and delete the three variables.
set -euo pipefail
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
SUB=3dd01d44-7e06-4ad3-9fb9-1f0dfe1a918e; RG=ezofis-prod-rg; APP=ezofis-prod-app
REPO=ezofis/ezofis-platform; NAME=ezofis-prod-github-deploy

TENANT=$(az account show --subscription $SUB --query tenantId -o tsv)
SCOPE=$(az webapp show -g $RG -n $APP --subscription $SUB --query id -o tsv)

CLIENT=$(az ad app list --display-name "$NAME" --query "[0].appId" -o tsv)
if [ -z "$CLIENT" ]; then
  CLIENT=$(az ad app create --display-name "$NAME" --query appId -o tsv)
  echo "== Created app registration $NAME"
fi
az ad sp show --id "$CLIENT" >/dev/null 2>&1 || az ad sp create --id "$CLIENT" >/dev/null

# This organization's GitHub tokens name the repository with numeric ids ("repo:<org>@<id>/<repo>@<id>:..."), so the id form
# is what Azure must match. It still pins one repository and one branch.
OWNER_ID=$(gh api repos/$REPO --jq .owner.id); REPO_ID=$(gh api repos/$REPO --jq .id)
SUBJECT="repo:${REPO%%/*}@${OWNER_ID}/${REPO##*/}@${REPO_ID}:ref:refs/heads/main"
PARAMS="{\"name\":\"github-main\",\"issuer\":\"https://token.actions.githubusercontent.com\",\"subject\":\"$SUBJECT\",\"audiences\":[\"api://AzureADTokenExchange\"]}"
if az ad app federated-credential list --id "$CLIENT" --query "[?name=='github-main'].name" -o tsv | grep -q github-main; then
  az ad app federated-credential update --id "$CLIENT" --federated-credential-id github-main --parameters "$PARAMS" >/dev/null
else
  az ad app federated-credential create --id "$CLIENT" --parameters "$PARAMS" >/dev/null
fi
echo "== Federated credential set (main branch of $REPO only)"

az role assignment create --assignee "$CLIENT" --role "Website Contributor" --scope "$SCOPE" >/dev/null 2>&1 || true
echo "== Role: Website Contributor on $APP only"

gh variable set AZURE_PROD_CLIENT_ID --repo $REPO --body "$CLIENT"
gh variable set AZURE_TENANT_ID --repo $REPO --body "$TENANT"
gh variable set AZURE_PROD_SUBSCRIPTION_ID --repo $REPO --body "$SUB"
echo "== Repository variables set. Prod deploys are manual only (Build images (prod), Deploy to prod staging slot, Swap prod)."
