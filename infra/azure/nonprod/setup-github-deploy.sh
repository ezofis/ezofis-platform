#!/usr/bin/env bash
# One-time setup so GitHub Actions can deploy to the nonprod web app, with no stored password.
#   infra/azure/nonprod/setup-github-deploy.sh
# Needs: az logged in as someone who can create an app registration and assign a role on the nonprod web app,
#        gh logged in with admin rights on the repository.
# Creates (safe to re-run):
#   - an Entra app registration "ezofis-nonprod-github-deploy" with a federated credential that only accepts workflows
#     running on the main branch of this repository (OIDC; there is no secret to leak or rotate)
#   - the role "Website Contributor" for that app on the nonprod web app ONLY (not the resource group, not production)
#   - three repository variables for deploy-nonprod.yml (the automatic run stays OFF until you set NONPROD_AUTODEPLOY=true)
# To remove it all later: az ad app delete --id <client id>, and delete the three variables.
set -euo pipefail
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
SUB=ee22b39c-be62-4a6b-abe6-f6acd0a23efd; RG=ezofis-nonprod-rg; APP=ezofis-nonprod-app
REPO=ezofis/ezofis-platform; NAME=ezofis-nonprod-github-deploy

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

gh variable set AZURE_NONPROD_CLIENT_ID --repo $REPO --body "$CLIENT"
gh variable set AZURE_TENANT_ID --repo $REPO --body "$TENANT"
gh variable set AZURE_NONPROD_SUBSCRIPTION_ID --repo $REPO --body "$SUB"
echo "== Repository variables set. The automatic run is still OFF."
echo "   Turn it on with:  gh variable set NONPROD_AUTODEPLOY --repo $REPO --body true"
