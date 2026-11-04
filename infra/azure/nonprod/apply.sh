#!/usr/bin/env bash
# Applies the nonprod web app's settings and container stack. Safe to re-run.
#   TAG=nonprod-abc1234 GHCR_USER=<github user> GHCR_PAT=<classic PAT with read:packages> ./apply.sh
# Secrets are read from the git-excluded local files and are never printed or put on a command line.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
HERE="$ROOT/infra/azure/nonprod"
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
SUB=ezofis-nonprod; RG=ezofis-nonprod-rg; APP=ezofis-nonprod-app; PG=ezofis-nonprod-pg
SA=ezofisnonprodsa; AI=ezofis-nonprod-ai
: "${TAG:?set TAG, e.g. nonprod-abc1234}"
# GHCR_USER and GHCR_PAT are needed the first time only. Without them the registry settings already on the app are left as they are
# (Azure never returns the stored token, so it cannot be copied from the app).
GHCR_USER="${GHCR_USER:-}"; GHCR_PAT="${GHCR_PAT:-}"
SECRETS="$HERE/.nonprod-app-secrets.txt"       # generated once, git-excluded
PGSECRETS="$ROOT/infra/azure/lean/.nonprod-secrets.txt"
VMSECRETS="$ROOT/infra/vm/.prod-vm-secrets.txt"

gen() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-48; }
if [ ! -f "$SECRETS" ]; then
  umask 077
  {
    echo "# ezofis-nonprod app secrets (generated; git-excluded). Move into your password manager, then keep one copy."
    echo "SIGNING_KEY=$(gen)$(gen)"
    echo "SERVICE_KEY=$(gen)"
    echo "GATEWAY_ADMIN_KEY=$(gen)"
    echo "HANGFIRE_PASSWORD=$(gen)"
    echo "CONSOLE_PASSWORD=$(gen)"
    echo "STAFF_TENANT_ID=$(python3 -c 'import uuid;print(uuid.uuid4())')"
  } > "$SECRETS"
  echo "== Generated $SECRETS"
fi
val() { grep "^$2=" "$1" | head -1 | sed "s/^$2=//"; }
pgpw="$(grep '^Postgres admin password:' "$PGSECRETS" | sed 's/^Postgres admin password: //')"
pguser="$(grep '^Postgres admin login:' "$PGSECRETS" | sed 's/^Postgres admin login: //')"
ocrkey="$(grep '^OCR_API_KEY for the nonprod web app=' "$VMSECRETS" | sed 's/^[^=]*=//')"
ocrurl="$(grep '^OCR_EXTRACT_URL=' "$VMSECRETS" | sed 's/^OCR_EXTRACT_URL=//')"
H="$PG.postgres.database.azure.com"

echo "== Reading the storage and OpenAI keys from Azure"
stor="$(az storage account show-connection-string -g $RG -n $SA --subscription $SUB --query connectionString -o tsv)"
aikey="$(az cognitiveservices account keys list -g $RG -n $AI --subscription $SUB --query key1 -o tsv)"
aibase="https://$AI.openai.azure.com"

TMP="$(mktemp)"; trap 'rm -f "$TMP" "$TMP.compose"' EXIT
python3 - "$TMP" <<PY
import json, sys
s = {
 # both containers and the web server read these (App Service gives every container every setting)
 "WEBSITES_ENABLE_APP_SERVICE_STORAGE": "false",
 "WEBSITES_PORT": "80",
 # API
 "ConnectionStrings__DefaultConnection": "Host=$H;Port=5432;Database=ezofis_catalog_new;Username=$pguser;Password=$pgpw;SSL Mode=Require;Pooling=true;Maximum Pool Size=10;Minimum Pool Size=0;Timeout=15;Command Timeout=30",
 "EzofisAuth__SigningKey": "$(val "$SECRETS" SIGNING_KEY)",
 "Hangfire__DashboardUser": "hangfire",
 "Hangfire__DashboardPassword": "$(val "$SECRETS" HANGFIRE_PASSWORD)",
 "Hangfire__SchemaName": "hangfire_nonprod",   # not "hangfire": the app never auto-creates the production name
 "EzofisBlobStorage__ConnectionString": "$stor",
 "ServiceAuth__InternalKey": "$(val "$SECRETS" SERVICE_KEY)",
 "AiGateway__AdminKey": "$(val "$SECRETS" GATEWAY_ADMIN_KEY)",
 "PlatformStaff__TenantIds__0": "$(val "$SECRETS" STAFF_TENANT_ID)",
 "RepositoryShare__FrontendBaseUrl": "https://$APP.azurewebsites.net",
 "RepositorySignRequest__FrontendBaseUrl": "https://$APP.azurewebsites.net",
 # agents
 "DATABASE_URL": "postgresql://$pguser:$pgpw@$H:5432/orchestrator?sslmode=require",
 "CATALOG_DATABASE_URL": "postgresql://$pguser:$pgpw@$H:5432/ezofis_catalog_new?sslmode=require",
 "AZURE_STORAGE_CONNECTION_STRING": "$stor",
 "EZOFIS_SERVICE_KEY": "$(val "$SECRETS" SERVICE_KEY)",
 "GATEWAY_ADMIN_KEY": "$(val "$SECRETS" GATEWAY_ADMIN_KEY)",
 "CONSOLE_USER": "console",
 "CONSOLE_PASSWORD": "$(val "$SECRETS" CONSOLE_PASSWORD)",
 "OCR_EXTRACT_URL": "$ocrurl",
 "OCR_API_KEY": "$ocrkey",
 # both old model slots point at the one nonprod OpenAI account (deployment names match the presets)
 "AZURE_SOUTH_INDIA_API_BASE": "$aibase", "AZURE_SOUTH_INDIA_API_KEY": "$aikey",
 "AZURE_EAST_US_API_BASE": "$aibase", "AZURE_EAST_US_API_KEY": "$aikey",
 "LLM_API_KEY": "$aikey",
 # Canada Central has no gpt-4.1 / 4o-mini quota; the 5.4 pair is what is deployed there
 "DEFAULT_LLM_PRESET": "gpt-5.4-mini", "LLM_MODEL": "gpt-5.4-mini", "CLASSIFICATION_MODEL": "gpt-5.4-nano", "RAMCO_OCR_MODEL": "gpt-5.4-nano", "OCR_AGENT_MODEL": "gpt-5.4-nano",
 # Burgr stays off here until its key is rotated
 "BURGR_CONTENT_MODE": "none",
}
if "$GHCR_PAT":
    s.update({"DOCKER_REGISTRY_SERVER_URL": "https://ghcr.io", "DOCKER_REGISTRY_SERVER_USERNAME": "$GHCR_USER", "DOCKER_REGISTRY_SERVER_PASSWORD": "$GHCR_PAT"})
json.dump([{"name": k, "value": v, "slotSetting": False} for k, v in s.items()], open(sys.argv[1], "w"))
PY
echo "== Applying App Settings (values not shown)"
az webapp config appsettings set -g $RG -n $APP --subscription $SUB --settings "@$TMP" -o none

echo "== Applying the container stack, tag $TAG"
sed "s/@@TAG@@/$TAG/g" "$HERE/docker-compose.yml" > "$TMP.compose"
az webapp config container set -g $RG -n $APP --subscription $SUB \
  --multicontainer-config-type compose --multicontainer-config-file "$TMP.compose" -o none
az webapp restart -g $RG -n $APP --subscription $SUB
echo "== Done. Watch it come up: https://$APP.azurewebsites.net  (first start pulls three images; allow several minutes)"
