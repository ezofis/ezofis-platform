#!/usr/bin/env bash
# Proves the web container's nginx routing, using the real nginx.conf (it is an nginx template: the nginx image fills in the
# upstream addresses at start, as the web image does) and no real upstreams.
#  - agents internals (/docs, /redoc, /openapi.json, /metrics, /internal/) are blocked with 404
#  - everything else still reaches its upstream (nginx answers 502 because api/agents/mcp are absent)
#  - the MCP endpoint is served only on the MCP host names; on the app's host only /mcp/health passes through
# Needs Docker. Run from anywhere: apps/web/tests/nginx-routes.sh
set -uo pipefail
CONF="$(cd "$(dirname "$0")/.." && pwd)/nginx.conf"
NAME="nginx-routes-test-$$"
NET="nginx-routes-net-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1; docker network rm "$NET" >/dev/null 2>&1' EXIT
# A named network gives nginx a DNS server, so a missing upstream fails fast with 502.
docker network create "$NET" >/dev/null || exit 1
docker run -d --name "$NAME" --network "$NET" -p 127.0.0.1:0:80 \
  -e API_UPSTREAM=api:5000 -e AGENTS_UPSTREAM=agents:8000 -e MCP_UPSTREAM=mcp:8100 \
  -e V5_APP_UPSTREAM=ezprodapp.azurewebsites.net -e V5_API_UPSTREAM=api.ezofis.com -e NGINX_ENVSUBST_FILTER=_UPSTREAM \
  -v "$CONF:/etc/nginx/templates/default.conf.template:ro" nginx:alpine >/dev/null || exit 1
PORT="$(docker port "$NAME" 80/tcp | head -1 | sed 's/.*://')"
for _ in $(seq 1 20); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 0.5; done
fail=0
check() { # path expected-codes-regex description [Host header]
  local host=(); [ -n "${4:-}" ] && host=(-H "Host: $4")
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 ${host[@]+"${host[@]}"} "http://127.0.0.1:$PORT$1")
  if [[ "$code" =~ ^($2)$ ]]; then echo "ok    ${4:+$4 }$1 -> $code ($3)"; else echo "FAIL  ${4:+$4 }$1 -> $code, expected $2 ($3)"; fail=1; fi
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
check /api/data-tables "502"   "reaches api, no redirect to a trailing slash"
check /api/data-tables/x "502" "reaches api"
check /swagger       "502"     "reaches api"
# MCP server (design 3.3): on the app's host (and customer custom domains) only the health check passes through.
check /mcp/health    "502"     "app host: reaches mcp (smoke check)"
check /mcp           404       "app host: MCP endpoint not served"
check /mcp/x         404       "app host: MCP endpoint not served"
for h in mcp.ezofis.com mcp-nonprod.ezofis.com; do
  check /mcp         "502"     "MCP host: reaches mcp" "$h"
  check /mcp/health  "502"     "MCP host: reaches mcp" "$h"
  check /            404       "MCP host serves nothing else" "$h"
  check /api/workflows 404     "MCP host does not reach the api" "$h"
done
check /mcp           404       "a customer domain starting with mcp. is not the MCP host" mcp.customer.example.com
check /              "200"     "a customer domain starting with mcp. still gets the web app" mcp.customer.example.com
[[ $fail -eq 0 ]] && echo "nginx routes OK" || { echo "nginx routes FAILED"; docker logs "$NAME" 2>&1 | tail -20; exit 1; }
