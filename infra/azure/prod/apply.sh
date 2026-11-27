#!/usr/bin/env bash
# Applies the PROD web app's settings and container stack, to production AND its staging slot. Safe to re-run.
#   TAG=prod-abc1234 GHCR_USER=<github user> GHCR_PAT=<classic PAT with read:packages> ./apply.sh   (the registry login is set on both)
# Secrets are read from the git-excluded local files and are never printed or put on a command line.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
HERE="$ROOT/infra/azure/nonprod"   # the sidecar script is shared with nonprod
PHERE="$ROOT/infra/azure/prod"
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
SUB=ezofis-prod; RG=ezofis-prod-rg; APP=ezofis-prod-app; PG=ezofis-prod-pg
SA=ezofisprodsa; AI=ezofis-prod-ai
SUBID=3dd01d44-7e06-4ad3-9fb9-1f0dfe1a918e
PROD_HOST="${PROD_HOST:-https://$APP.azurewebsites.net}"   # set PROD_HOST when the final address exists
: "${TAG:?set TAG, e.g. prod-abc1234}"
# GHCR_USER and GHCR_PAT are needed the first time only. Without them the registry settings already on the app are left as they are
# (Azure never returns the stored token, so it cannot be copied from the app).
GHCR_USER="${GHCR_USER:-}"; GHCR_PAT="${GHCR_PAT:-}"
# MCP server (services/mcp, design docs/architecture/mcp-server-design.md 3.3-3.4). This script never creates, reads or prints
# Mcp__ServerSecret (the HMAC key the API and the MCP server share). Set it once by hand (infra/azure/prod/README.md,
# "MCP server sidecar"); re-runs leave it as it is, because "appsettings set" only changes the names it is given.
#   MCP_SECRET_REF  optional: a Key Vault reference, @Microsoft.KeyVault(SecretUri=https://<vault>.vault.azure.net/secrets/<name>/),
#                   written as the value of Mcp__ServerSecret (the reference, never the secret itself)
#   MCP_SIDECAR     true adds the MCP container (passed on to sitecontainers.sh); refused while Mcp__ServerSecret is missing
MCP_SECRET_REF="${MCP_SECRET_REF:-}"; MCP_SIDECAR="${MCP_SIDECAR:-false}"; export MCP_SIDECAR
if [ -n "$MCP_SECRET_REF" ] && [[ "$MCP_SECRET_REF" != @Microsoft.KeyVault\(* ]]; then
  echo "MCP_SECRET_REF must be a Key Vault reference (@Microsoft.KeyVault(...)), never the secret itself." >&2; exit 1
fi
SECRETS="$PHERE/.prod-app-secrets.txt"       # generated once, git-excluded
PGSECRETS="$ROOT/infra/azure/lean/.prod-secrets.txt"
VMSECRETS="$ROOT/infra/vm/.prod-vm-secrets.txt"

gen() { openssl rand -base64 48 | tr -d '/+=\n' | cut -c1-48; }
if [ ! -f "$SECRETS" ]; then
  umask 077
  {
    echo "# ezofis-prod app secrets (generated; git-excluded). Move into your password manager, then keep one copy."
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
ocrkey="$(grep '^OCR_API_KEY for the prod web app=' "$VMSECRETS" | sed 's/^[^=]*=//')"
ocrurl="$(grep '^OCR_EXTRACT_URL=' "$VMSECRETS" | sed 's/^OCR_EXTRACT_URL=//')"
# The API uploads documents to the viewer with this environment's caller key (the browser never holds it).
viewerkey="$(grep '^VIEWER_API_KEY for PROD' "$VMSECRETS" | sed 's/^[^=]*=//')"
viewerurl="https://${ocrurl#https://}"; viewerurl="${viewerurl%%:8443*}:9443"   # the viewer is on 9443 (443 belongs to IIS on the host)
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
 "Hangfire__SchemaName": "hangfire_prod",   # not "hangfire": the app never auto-creates that name, so a fresh database needs another one
 "EzofisBlobStorage__ConnectionString": "$stor",
 "ServiceAuth__InternalKey": "$(val "$SECRETS" SERVICE_KEY)",
 "AiGateway__AdminKey": "$(val "$SECRETS" GATEWAY_ADMIN_KEY)",
 "PlatformStaff__TenantIds__0": "$(val "$SECRETS" STAFF_TENANT_ID)",
 "RepositoryShare__FrontendBaseUrl": "$PROD_HOST",
 "RepositorySignRequest__FrontendBaseUrl": "$PROD_HOST",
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
 "Viewer__BaseUrl": "$viewerurl",
 "Viewer__ApiKey": "$viewerkey",
 # both old model slots point at the one nonprod OpenAI account (deployment names match the presets)
 "AZURE_SOUTH_INDIA_API_BASE": "$aibase", "AZURE_SOUTH_INDIA_API_KEY": "$aikey",
 "AZURE_EAST_US_API_BASE": "$aibase", "AZURE_EAST_US_API_KEY": "$aikey",
 "LLM_API_KEY": "$aikey",
 # Canada Central has no gpt-4.1 / 4o-mini quota; the 5.4 pair is what is deployed there
 "DEFAULT_LLM_PRESET": "gpt-5.4-mini", "LLM_MODEL": "gpt-5.4-mini", "CLASSIFICATION_MODEL": "gpt-5.4-nano", "RAMCO_OCR_MODEL": "gpt-5.4-nano", "OCR_AGENT_MODEL": "gpt-5.4-nano",
 # Burgr stays off here until its key is rotated
 "BURGR_CONTENT_MODE": "none",
 # Sidecar mode: all containers share one network and all App Settings. These replace the per-service environment of the old Compose file.
 "API_UPSTREAM": "127.0.0.1:5000", "AGENTS_UPSTREAM": "127.0.0.1:8000",
 "Agents__ChatUrl": "http://127.0.0.1:8000/chat", "FormMasterFileImport__PythonServiceUrl": "http://127.0.0.1:8000/api/ezDataImport",
 "REDIS_URL": "redis://127.0.0.1:6379/0", "EZOFIS_API_BASE": "http://127.0.0.1:5000/api", "EZOFIS_ENV": "trial",
 "DATABASE_POOL_MIN_SIZE": "1", "DATABASE_POOL_MAX_SIZE": "3",
 "ASPNETCORE_ENVIRONMENT": "Production", "HttpsRedirection__Enabled": "false", "Swagger__Enabled": "false",
 # MCP server sidecar (design 3.4). Mcp__ServerSecret is only written from MCP_SECRET_REF, below (see the top of this script).
 "MCP_UPSTREAM": "127.0.0.1:8100", "EZOFIS_API_INTERNAL": "http://127.0.0.1:5000", "EZOFIS_PUBLIC_BASE": "$PROD_HOST",
 # Mcp__Enabled: the platform kill switch, OFF on prod until the pilot ends (design 3.4). Turning it on is Seth's decision.
 "Mcp__Enabled": "false",
 "Mcp__RateLimitPerMinute": "120", "Mcp__TenantRateLimitPerMinute": "600", "Mcp__DestructivePerHour": "20", "Mcp__KeyMaxDays": "90",
 "Hangfire__RunServerInApi": "true", "Hangfire__ServerName": "prod-api",
}
if "$MCP_SECRET_REF":
    s["Mcp__ServerSecret"] = "$MCP_SECRET_REF"
if "$GHCR_PAT":
    s.update({"DOCKER_REGISTRY_SERVER_URL": "https://ghcr.io", "DOCKER_REGISTRY_SERVER_USERNAME": "$GHCR_USER", "DOCKER_REGISTRY_SERVER_PASSWORD": "$GHCR_PAT"})
json.dump([{"name": k, "value": v, "slotSetting": False} for k, v in s.items()], open(sys.argv[1], "w"))
PY
echo "== Applying App Settings to production and the staging slot (values not shown)"
az webapp config appsettings set -g $RG -n $APP --subscription $SUB --settings "@$TMP" -o none
az webapp config appsettings set -g $RG -n $APP --subscription $SUB --slot staging --settings "@$TMP" -o none

if [ "$MCP_SIDECAR" = "true" ]; then
  # Checks only that the setting EXISTS (its name); the value is never read out or printed.
  n="$(az webapp config appsettings list -g $RG -n $APP --subscription $SUB --query "length([?name=='Mcp__ServerSecret'])" -o tsv)"
  [ "$n" = "1" ] || { echo "MCP_SIDECAR=true, but the app has no Mcp__ServerSecret setting: the MCP server would not start. Set it first (README, 'MCP server sidecar')." >&2; exit 1; }
fi
echo "== Applying the containers (sidecar mode), tag $TAG, to production and then the staging slot"
SUB=$SUBID RG=$RG APP=$APP bash "$HERE/sitecontainers.sh" "$TAG"
SUB=$SUBID RG=$RG APP=$APP SLOT=staging bash "$HERE/sitecontainers.sh" "$TAG"
az webapp restart -g $RG -n $APP --subscription $SUB
az webapp restart -g $RG -n $APP --subscription $SUB --slot staging
echo "== Done. Production: $PROD_HOST   Staging slot: https://$APP-staging.azurewebsites.net  (first start pulls three images; allow several minutes)"
