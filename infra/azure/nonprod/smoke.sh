#!/usr/bin/env bash
# Smoke test for the nonprod environment. It sends only read requests, signs in as nobody and needs no secrets.
#   infra/azure/nonprod/smoke.sh https://ezofis-nonprod-app.azurewebsites.net [https://ezofis-vm.canadacentral.cloudapp.azure.com]
# Waits up to ~15 minutes for the app to come back after a deploy (three images are pulled on a B1 plan), then runs the checks.
# Exit code 0 = every check passed, 1 = at least one failed.
set -u
BASE="${1:?give the web app address, e.g. https://ezofis-nonprod-app.azurewebsites.net}"
VIEWER="${2:-}"
BASE="${BASE%/}"; VIEWER="${VIEWER%/}"
fail=0

code() { curl -s -o /dev/null -m 30 -w '%{http_code}' "$1" 2>/dev/null || echo 000; }

# Right after a restart the old containers can still answer for a while, which would make the checks pass against the old
# version. With SMOKE_AFTER_RESTART=1 first wait (up to 3 minutes) for the app to go down, then wait for it to come back.
if [ "${SMOKE_AFTER_RESTART:-}" = "1" ]; then
  echo "== Waiting for the restart to take effect"
  went_down=""
  for i in $(seq 1 36); do
    c=$(code "$BASE/health")
    if [ "$c" != "200" ]; then went_down=1; echo "  app is restarting ($c)"; break; fi
    sleep 5
  done
  [ -n "$went_down" ] || echo "  note: the app never went down within 3 minutes; checking it as it is"
fi

echo "== Waiting for $BASE/health"
ok=""
for i in $(seq 1 60); do
  c=$(code "$BASE/health")
  if [ "$c" = "200" ]; then ok=1; break; fi
  echo "  try $i: $c"
  sleep 15
done
[ -n "$ok" ] || { echo "FAIL  the app did not become healthy in time"; exit 1; }

check() {  # name, expected, url
  local got; got=$(code "$3")
  if [ "$got" = "$2" ]; then echo "ok    $1 ($got)"; else echo "FAIL  $1: wanted $2, got $got  ($3)"; fail=1; fi
}

echo "== Checks"
check "web app health"        200 "$BASE/health"
check "web app front page"    200 "$BASE/"
check "API health (via web)"  200 "$BASE/services/api/health"

# The front page must point at a script bundle that actually loads.
JS=$(curl -s -m 30 "$BASE/" | grep -o '/assets/index-[^"]*\.js' | head -1)
if [ -n "$JS" ]; then check "web bundle $JS" 200 "$BASE$JS"; else echo "FAIL  front page names no script bundle"; fail=1; fi

if [ -n "$VIEWER" ]; then
  check "viewer discovery"    200 "$VIEWER/hosting/discovery"
  # Our branding script (logo, no welcome dialog) must be the one served, not Collabora's own.
  B=$(curl -s -m 30 "$VIEWER/browser/dist/cool.html" | grep -o '/browser/[^"]*/branding\.js' | head -1)
  if [ -n "$B" ] && curl -s -m 30 "$VIEWER$B" | grep -q "EZOFIS branding"; then echo "ok    viewer branding served"; else echo "FAIL  viewer branding script is not ours"; fail=1; fi
fi

[ "$fail" = "0" ] && echo "== All checks passed" || echo "== Some checks failed"
exit "$fail"
