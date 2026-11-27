#!/usr/bin/env bash
# Smoke test for the nonprod environment. It sends only read requests, signs in as nobody and needs no secrets.
#   infra/azure/nonprod/smoke.sh https://ezofis-nonprod-app.azurewebsites.net [https://ezofis-vm.canadacentral.cloudapp.azure.com:9443]
# Waits up to ~15 minutes for the app to come back after a deploy (three images are pulled on a B1 plan), then runs the checks.
# Exit code 0 = every check passed, 1 = at least one failed.
set -u
BASE="${1:?give the web app address, e.g. https://ezofis-nonprod-app.azurewebsites.net}"
VIEWER="${2:-}"
BASE="${BASE%/}"; VIEWER="${VIEWER%/}"
fail=0

code() { curl -s -o /dev/null -m 30 -w '%{http_code}' "$1" 2>/dev/null || echo 000; }

echo "== Waiting for $BASE/health"
ok=""
for i in $(seq 1 60); do
  c=$(code "$BASE/health")
  if [ "$c" = "200" ]; then ok=1; break; fi
  echo "  try $i: $c"
  sleep 15
done
[ -n "$ok" ] || { echo "FAIL  the app did not become healthy in time"; exit 1; }

# Right after a restart the old containers keep answering until the whole new set of images is pulled and started (several
# minutes on a B1 plan), which would make every check below pass against the OLD version. With EXPECT_VERSION set (the first 7
# characters of the commit), wait until the web app's /version.txt names that commit. An image built before the marker existed
# cannot be checked this way: deploy it with SMOKE_SKIP_VERSION=1 (the "skip_version_check" box of the workflow).
if [ -n "${EXPECT_VERSION:-}" ] && [ "${SMOKE_SKIP_VERSION:-}" != "1" ]; then
  echo "== Waiting for version $EXPECT_VERSION to answer (up to 20 minutes)"
  matched=""
  for i in $(seq 1 80); do
    got=$(curl -s -m 20 -w '\n%{http_code}' "$BASE/version.txt" 2>/dev/null)
    status=${got##*$'\n'}; body=$(echo "${got%$'\n'*}" | tr -d '[:space:]')
    if [ "$status" = "200" ] && [ "${body:0:${#EXPECT_VERSION}}" = "$EXPECT_VERSION" ]; then matched=1; echo "ok    version $body is running"; break; fi
    echo "  try $i: running '${body:0:12}' (HTTP $status), waiting for $EXPECT_VERSION"
    sleep "${SMOKE_INTERVAL:-15}"
  done
  [ -n "$matched" ] || { echo "FAIL  version $EXPECT_VERSION never started answering (rolling back to an image older than the marker? use skip_version_check)"; exit 1; }
elif [ "${SMOKE_SKIP_VERSION:-}" = "1" ]; then
  echo "note  the version check is skipped on request"
fi

# The three services start one after another (the agents take about a minute longer than the web app), so a check that is not
# yet right is repeated for up to 5 minutes before it counts as a failure.
check() {  # name, expected, url
  local got n
  for n in $(seq 1 "${SMOKE_CHECK_TRIES:-20}"); do
    got=$(code "$3")
    [ "$got" = "$2" ] && { echo "ok    $1 ($got)"; return; }
    sleep "${SMOKE_INTERVAL:-15}"
  done
  echo "FAIL  $1: wanted $2, got $got  ($3)"; fail=1
}

check_body() {  # name, url, text the answer must contain (proves the right service answered, not the web app's fallback page)
  local body n
  for n in $(seq 1 "${SMOKE_CHECK_TRIES:-20}"); do
    body=$(curl -s -m 30 "$2" 2>/dev/null)
    case "$body" in *"$3"*) echo "ok    $1"; return;; esac
    sleep "${SMOKE_INTERVAL:-15}"
  done
  echo "FAIL  $1: the answer from $2 did not contain $3"; fail=1
}

echo "== Checks"
check "web app health"        200 "$BASE/health"
check_body "agents answer /health (through nginx, over 127.0.0.1)" "$BASE/health" '"status":"ok"'
check "web app front page"    200 "$BASE/"
# /services/api/health is not an API route here: the web app's fallback page answers it with 200. Use a real API route instead.
check_body "API answers (tenants lookup, through nginx)" "$BASE/api/auth/tenants?email=smoke-check@example.com" '"tenants"'

# The front page must point at a script bundle that actually loads.
JS=$(curl -s -m 30 "$BASE/" | grep -o '/assets/index-[^"]*\.js' | head -1)
if [ -n "$JS" ]; then check "web bundle $JS" 200 "$BASE$JS"; else echo "FAIL  front page names no script bundle"; fail=1; fi

# The MCP server sidecar (services/mcp), only when it is deployed (SMOKE_MCP=1; deploy-nonprod.yml sets it from NONPROD_MCP_SIDECAR).
# On the app's own host nginx passes only /mcp/health to it, so this works before the MCP host name exists; the endpoint itself
# (/mcp) answers 404 there, so it is never reachable through customer custom domains. SMOKE_MCP_HOST (for example
# https://mcp-nonprod.ezofis.com) also checks the MCP host once its DNS name and certificate are set up.
if [ "${SMOKE_MCP:-}" = "1" ]; then
  check_body "MCP server answers /mcp/health (through nginx, over 127.0.0.1:8100)" "$BASE/mcp/health" '"catalog"'
  check "MCP endpoint is not served on the app host" 404 "$BASE/mcp"
  if [ -n "${SMOKE_MCP_HOST:-}" ]; then
    MH="${SMOKE_MCP_HOST%/}"
    check_body "MCP host answers /mcp/health" "$MH/mcp/health" '"catalog"'
    check "MCP host serves nothing but /mcp" 404 "$MH/"
  fi
fi

if [ -n "$VIEWER" ]; then
  check "viewer discovery"    200 "$VIEWER/hosting/discovery"
  # Our branding script (logo, no welcome dialog) must be the one served, not Collabora's own.
  B=$(curl -s -m 30 "$VIEWER/browser/dist/cool.html" | grep -o '/browser/[^"]*/branding\.js' | head -1)
  if [ -n "$B" ] && curl -s -m 30 "$VIEWER$B" | grep -q "EZOFIS branding"; then echo "ok    viewer branding served"; else echo "FAIL  viewer branding script is not ours"; fail=1; fi
fi

[ "$fail" = "0" ] && echo "== All checks passed" || echo "== Some checks failed"
exit "$fail"
