#!/usr/bin/env bash
# Proves the web container's nginx routing, using the real nginx.conf (it is an nginx template: the nginx image fills in the
# upstream addresses at start, as the web image does) and no real upstreams.
#  - agents internals (/docs, /redoc, /openapi.json, /metrics, /internal/) are blocked with 404
#  - everything else still reaches its upstream (nginx answers 502 because api/agents are absent)
# Needs Docker. Run from anywhere: apps/web/tests/nginx-routes.sh
set -uo pipefail
CONF="$(cd "$(dirname "$0")/.." && pwd)/nginx.conf"
NAME="nginx-routes-test-$$"
NET="nginx-routes-net-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1' EXIT
# A named network gives nginx a DNS server, so a missing upstream fails fast with 502.
docker network create "$NET" >/dev/null || exit 1
docker run -d --name "$NAME" --network "$NET" -p 127.0.0.1:0:80 \
  -e API_UPSTREAM=api:5000 -e AGENTS_UPSTREAM=agents:8000 -e NGINX_ENVSUBST_FILTER=_UPSTREAM \
  -v "$CONF:/etc/nginx/templates/default.conf.template:ro" nginx:alpine >/dev/null || exit 1
PORT="$(docker port "$NAME" 80/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 20); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.5; done
fail=0
check() { # path expected-codes-regex description
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:$PORT$1")
  if [[ "$code" =~ ^($2)$ ]]; then echo "ok    $1 -> $code ($3)"; else echo "FAIL  $1 -> $code, expected $2 ($3)"; fail=1; fi
}
for p in /docs /docs/ /redoc /openapi.json /metrics; do check "$p" 404 "blocked"; done
check /api/internal/service-token 404 "internal only, blocked"
check /api/internal/x             404 "internal only, blocked"
check /internal/gateway/overview  404 "agents staff routes, blocked"
check /internal/gateway/settings  404 "agents staff routes, blocked"
check /health        "502|200" "open for smoke tests, reaches agents"
check /chat          "502|405" "reaches agents"
check /api/pdf/x     "502|404" "reaches agents"
check /api/ezDataImport "502|405" "reaches agents"
check /api/report-agent-v2/x "502|404" "reaches agents"
check /api/workflows "502"     "reaches api"
check /swagger       "502"     "reaches api"
[[ $fail -eq 0 ]] && echo "nginx routes OK" || { echo "nginx routes FAILED"; exit 1; }
