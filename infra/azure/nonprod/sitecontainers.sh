#!/usr/bin/env bash
# Sets the containers of the nonprod web app in sidecar mode: the app (nginx, the main container that receives traffic) and the
# API, the agents and Redis as sidecars, plus the MCP server when MCP_SIDECAR=true and the Tailscale sidecar when
# TAILSCALE_SIDECAR=true (see below). Replaces the Docker Compose file, which Azure retires on 31 March 2027.
#   infra/azure/nonprod/sitecontainers.sh nonprod-abc1234
# Safe to repeat: each container is written with PUT. Used by apply.sh and by the deploy-nonprod workflow.
# All containers share one network, so they reach each other on 127.0.0.1 (ports must be different: 80, 5000, 8000, 6379, 8100;
# the Tailscale sidecar uses 1056 and 9001-9099).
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
# MCP_SIDECAR=true adds the fifth container, the MCP server (services/mcp, design docs/architecture/mcp-server-design.md 3.3).
# Anything else leaves it out and removes an "mcp" container that an earlier run wrote. It is off by default because the
# MCP server refuses to start without the Mcp__ServerSecret App Setting, and a sidecar that keeps failing can keep the whole
# site from starting. Turn it on only after that setting exists (README, "MCP server sidecar").
MCP_SIDECAR="${MCP_SIDECAR:-false}"
# TAILSCALE_SIDECAR=true adds the Tailscale container (infra/tailscale-sidecar): it joins the tailnet and gives the agents
# 127.0.0.1:9001.. ports to the GPU boxes. Anything else leaves it out and removes a "tailscale" container an earlier run wrote.
# Off by default: it needs the TS_AUTHKEY and TS_GPU_ROUTES App Settings (README, "Tailscale sidecar").
TAILSCALE_SIDECAR="${TAILSCALE_SIDECAR:-false}"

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
if [ "$MCP_SIDECAR" = "true" ]; then
  put mcp  "$IMG/mcp:$TAG"    false 8100 ghcr
else
  # Remove an MCP container left by an earlier run (for example a rollback to a tag built before services/mcp existed).
  if az rest --method GET --url "$API?api-version=$VER" --query "value[].name" -o tsv | grep -qE "(^|/)mcp$"; then
    az rest --method DELETE --url "$API/mcp?api-version=$VER" -o none
    echo "  mcp -> removed (MCP_SIDECAR is not true)"
  fi
fi
if [ "$TAILSCALE_SIDECAR" = "true" ]; then
  put tailscale "$IMG/tailscale:$TAG" false 9001 ghcr
else
  if az rest --method GET --url "$API?api-version=$VER" --query "value[].name" -o tsv | grep -qE "(^|/)tailscale$"; then
    az rest --method DELETE --url "$API/tailscale?api-version=$VER" -o none
    echo "  tailscale -> removed (TAILSCALE_SIDECAR is not true)"
  fi
fi

# Make sure the app runs in sidecar mode (a one-time switch from Docker Compose; harmless when already set).
FX=$(az webapp config show -g "$RG" -n "$APP" --subscription "$SUB" ${SLOTARG[@]+"${SLOTARG[@]}"} --query linuxFxVersion -o tsv)
if [ "$FX" != "sitecontainers" ]; then
  echo "== Switching the app from '${FX:0:12}...' to sidecar mode"
  az webapp config set -g "$RG" -n "$APP" --subscription "$SUB" ${SLOTARG[@]+"${SLOTARG[@]}"} --linux-fx-version sitecontainers -o none
fi
