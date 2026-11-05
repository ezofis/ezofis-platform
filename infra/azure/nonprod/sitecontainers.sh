#!/usr/bin/env bash
# Sets the containers of the nonprod web app in sidecar mode: the app (nginx, the main container that receives traffic) and the
# API, the agents and Redis as sidecars. Replaces the Docker Compose file, which Azure retires on 31 March 2027.
#   infra/azure/nonprod/sitecontainers.sh nonprod-abc1234
# Safe to repeat: each container is written with PUT. Used by apply.sh and by the deploy-nonprod workflow.
# All containers share one network, so they reach each other on 127.0.0.1 (ports must be different: 80, 5000, 8000, 6379).
# NO per-container environment here: in sidecar mode a per-container value is read as the NAME of an App Setting, so a literal value
# arrives EMPTY (and overrides the real App Setting of the same name). Everything the containers need is an App Setting (apply.sh).
# All App Settings reach every container. The registry password stays an App Setting (DOCKER_REGISTRY_SERVER_PASSWORD), which each
# container names with "passwordSecret", so no password is read or printed here.
set -euo pipefail
TAG="${1:?give the image tag, e.g. nonprod-abc1234}"
SUB="${SUB:-ee22b39c-be62-4a6b-abe6-f6acd0a23efd}"; RG="${RG:-ezofis-nonprod-rg}"; APP="${APP:-ezofis-nonprod-app}"
IMG="${IMAGE_BASE:-ghcr.io/ezofis/ezofis-platform}"
# SLOT (optional, for example "staging" on the prod app) writes the containers of that slot instead of the production site.
SLOT="${SLOT:-}"; SLOTARG=(); SLOTPATH=""
if [ -n "$SLOT" ]; then SLOTARG=(--slot "$SLOT"); SLOTPATH="/slots/$SLOT"; fi
API="https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.Web/sites/$APP$SLOTPATH/sitecontainers"
VER="2023-12-01"

REGUSER=$(az webapp config appsettings list -g "$RG" -n "$APP" --subscription "$SUB" ${SLOTARG[@]+"${SLOTARG[@]}"} --query "[?name=='DOCKER_REGISTRY_SERVER_USERNAME'].value | [0]" -o tsv)
[ -n "$REGUSER" ] || { echo "The app has no DOCKER_REGISTRY_SERVER_USERNAME setting. Run apply.sh with GHCR_USER and GHCR_PAT first." >&2; exit 1; }

put() {  # name, image, isMain, targetPort, auth(ghcr|none)
  local name="$1" image="$2" main="$3" port="$4" auth="$5" authjson=""
  [ "$auth" = "ghcr" ] && authjson=", \"authType\": \"UserCredentials\", \"userName\": \"$REGUSER\", \"passwordSecret\": \"DOCKER_REGISTRY_SERVER_PASSWORD\""
  local f; f=$(mktemp)
  printf '{"properties": {"image": "%s", "isMain": %s, "targetPort": "%s"%s}}' "$image" "$main" "$port" "$authjson" > "$f"
  az rest --method PUT --url "$API/$name?api-version=$VER" --body "@$f" -o none
  rm -f "$f"
  echo "  $name -> $image"
}

echo "== Writing the containers (tag $TAG)"
put app    "$IMG/app:$TAG"    true  80   ghcr
put api    "$IMG/api:$TAG"    false 5000 ghcr
put agents "$IMG/agents:$TAG" false 8000 ghcr
# The public ECR mirror: no login needed (docker.io pulls break with the registry credentials).
put redis  "public.ecr.aws/docker/library/redis:7-alpine" false 6379 none

# Make sure the app runs in sidecar mode (a one-time switch from Docker Compose; harmless when already set).
FX=$(az webapp config show -g "$RG" -n "$APP" --subscription "$SUB" ${SLOTARG[@]+"${SLOTARG[@]}"} --query linuxFxVersion -o tsv)
if [ "$FX" != "sitecontainers" ]; then
  echo "== Switching the app from '${FX:0:12}...' to sidecar mode"
  az webapp config set -g "$RG" -n "$APP" --subscription "$SUB" ${SLOTARG[@]+"${SLOTARG[@]}"} --linux-fx-version sitecontainers -o none
fi
