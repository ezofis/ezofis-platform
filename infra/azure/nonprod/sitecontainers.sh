#!/usr/bin/env bash
# Sets the containers of the nonprod web app in sidecar mode: the app (nginx, the main container that receives traffic) and the
# API, the agents and Redis as sidecars. Replaces the Docker Compose file, which Azure retires on 31 March 2027.
#   infra/azure/nonprod/sitecontainers.sh nonprod-abc1234
# Safe to repeat: each container is written with PUT. Used by apply.sh and by the deploy-nonprod workflow.
# All containers share one network, so they reach each other on 127.0.0.1 (ports must be different: 80, 5000, 8000, 6379).
# All App Settings reach every container. The registry password stays an App Setting (DOCKER_REGISTRY_SERVER_PASSWORD), which each
# container names with "passwordSecret", so no password is read or printed here.
set -euo pipefail
TAG="${1:?give the image tag, e.g. nonprod-abc1234}"
SUB="${SUB:-ee22b39c-be62-4a6b-abe6-f6acd0a23efd}"; RG="${RG:-ezofis-nonprod-rg}"; APP="${APP:-ezofis-nonprod-app}"
IMG="${IMAGE_BASE:-ghcr.io/ezofis/ezofis-platform}"
API="https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.Web/sites/$APP/sitecontainers"
VER="2023-12-01"

REGUSER=$(az webapp config appsettings list -g "$RG" -n "$APP" --subscription "$SUB" --query "[?name=='DOCKER_REGISTRY_SERVER_USERNAME'].value | [0]" -o tsv)
[ -n "$REGUSER" ] || { echo "The app has no DOCKER_REGISTRY_SERVER_USERNAME setting. Run apply.sh with GHCR_USER and GHCR_PAT first." >&2; exit 1; }

put() {  # name, image, isMain, targetPort, auth(ghcr|none), env as a JSON array
  local name="$1" image="$2" main="$3" port="$4" auth="$5" env="$6" authjson=""
  [ "$auth" = "ghcr" ] && authjson=", \"authType\": \"UserCredentials\", \"userName\": \"$REGUSER\", \"passwordSecret\": \"DOCKER_REGISTRY_SERVER_PASSWORD\""
  local f; f=$(mktemp)
  printf '{"properties": {"image": "%s", "isMain": %s, "targetPort": "%s"%s, "environmentVariables": %s}}' "$image" "$main" "$port" "$authjson" "$env" > "$f"
  az rest --method PUT --url "$API/$name?api-version=$VER" --body "@$f" -o none
  rm -f "$f"
  echo "  $name -> $image"
}

echo "== Writing the containers (tag $TAG)"
put app    "$IMG/app:$TAG"    true  80   ghcr '[{"name":"API_UPSTREAM","value":"127.0.0.1:5000"},{"name":"AGENTS_UPSTREAM","value":"127.0.0.1:8000"}]'
put api    "$IMG/api:$TAG"    false 5000 ghcr '[{"name":"ASPNETCORE_ENVIRONMENT","value":"Production"},{"name":"HttpsRedirection__Enabled","value":"false"},{"name":"Swagger__Enabled","value":"true"},{"name":"Hangfire__RunServerInApi","value":"true"},{"name":"Hangfire__ServerName","value":"nonprod-api"},{"name":"Agents__ChatUrl","value":"http://127.0.0.1:8000/chat"},{"name":"FormMasterFileImport__PythonServiceUrl","value":"http://127.0.0.1:8000/api/ezDataImport"}]'
put agents "$IMG/agents:$TAG" false 8000 ghcr '[{"name":"REDIS_URL","value":"redis://127.0.0.1:6379/0"},{"name":"DATABASE_POOL_MIN_SIZE","value":"1"},{"name":"DATABASE_POOL_MAX_SIZE","value":"3"},{"name":"EZOFIS_API_BASE","value":"http://127.0.0.1:5000/api"},{"name":"EZOFIS_ENV","value":"trial"}]'
# The public ECR mirror: no login needed (docker.io pulls break with the registry credentials).
put redis  "public.ecr.aws/docker/library/redis:7-alpine" false 6379 none '[]'

# Make sure the app runs in sidecar mode (a one-time switch from Docker Compose; harmless when already set).
FX=$(az webapp config show -g "$RG" -n "$APP" --subscription "$SUB" --query linuxFxVersion -o tsv)
if [ "$FX" != "sitecontainers" ]; then
  echo "== Switching the app from '${FX:0:12}...' to sidecar mode"
  az webapp config set -g "$RG" -n "$APP" --subscription "$SUB" --linux-fx-version sitecontainers -o none
fi
