#!/usr/bin/env bash
# Writes the API's OpenAPI document to contracts/mcp/generated/openapi.json.
#
#   scripts/openapi-snapshot.sh            build the API, start it, save /swagger/v1/swagger.json
#   scripts/openapi-snapshot.sh --check    the same, but fail when the committed file differs (CI)
#   scripts/openapi-snapshot.sh --docker   run inside the .NET 10 SDK image (no local dotnet needed)
#
# Why a running API: Swashbuckle's `swagger tofile` CLI cannot attach to this app's .NET 10 minimal
# host. The API is started on 127.0.0.1 with placeholder settings that reach nothing (database port 1,
# no Hangfire server, a throwaway signing key) and stopped after one GET of the document.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
out="$root/contracts/mcp/generated/openapi.json"
check=false
docker=false
for arg in "$@"; do
  case "$arg" in
    --check) check=true ;;
    --docker) docker=true ;;
    *) echo "unknown option $arg" >&2; exit 2 ;;
  esac
done

if $docker; then
  flags=()
  $check && flags+=(--check)
  exec docker run --rm -v "$root:/repo" -w /repo mcr.microsoft.com/dotnet/sdk:10.0 \
    bash -c "apt-get update -qq >/dev/null && apt-get install -y -qq nodejs >/dev/null 2>&1; bash tools/mcp-manifest/scripts/openapi-snapshot.sh ${flags[*]:-}"
fi

work="$(mktemp -d)"
pid=""
cleanup() { [ -n "$pid" ] && kill "$pid" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT

echo "Building the API..."
dotnet build "$root/services/api/src/Api/SaaSApp.Api.csproj" -c Release -o "$work/bin" -nologo -v q \
  -p:TreatWarningsAsErrors=false >"$work/build.log" 2>&1 || { tail -50 "$work/build.log"; exit 1; }

port=5099
placeholder_db="Host=127.0.0.1;Port=1;Database=none;Username=none;Password=none"
echo "Starting the API on 127.0.0.1:$port with placeholder settings..."
(
  cd "$work/bin"
  env DOTNET_NOLOGO=1 \
    ASPNETCORE_ENVIRONMENT=Production ASPNETCORE_URLS="http://127.0.0.1:$port" \
    Swagger__Enabled=true Hangfire__RunServerInApi=false \
    ConnectionStrings__DefaultConnection="$placeholder_db" ConnectionStrings__CatalogConnection="$placeholder_db" \
    EzofisAuth__SigningKey="openapi-snapshot-placeholder-key-not-a-secret-0000000000000000000000000000" \
    dotnet SaaSApp.Api.dll >"$work/run.log" 2>&1
) &
pid=$!

raw="$work/swagger.json"
for _ in $(seq 1 90); do
  if curl -fsS "http://127.0.0.1:$port/swagger/v1/swagger.json" -o "$raw" 2>/dev/null; then break; fi
  if ! kill -0 "$pid" 2>/dev/null; then echo "The API stopped:" >&2; tail -40 "$work/run.log" >&2; exit 1; fi
  sleep 1
done
[ -s "$raw" ] || { echo "No OpenAPI document after 90 s" >&2; tail -40 "$work/run.log" >&2; exit 1; }

# Stable formatting so the committed file only changes when the API does.
node -e '
const fs = require("fs");
const doc = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
fs.writeFileSync(process.argv[2], JSON.stringify(doc, null, 2) + "\n");
' "$raw" "$work/openapi.json"

if $check; then
  if cmp -s "$work/openapi.json" "$out"; then
    echo "contracts/mcp/generated/openapi.json matches the API."
    exit 0
  fi
  node -e '
const fs = require("fs");
const ops = (f) => { const d = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { paths: {} };
  return new Set(Object.entries(d.paths).flatMap(([p, v]) => Object.keys(v).map((m) => m.toUpperCase() + " " + p))); };
const now = ops(process.argv[1]), old = ops(process.argv[2]);
for (const k of now) if (!old.has(k)) console.log("  added:   " + k);
for (const k of old) if (!now.has(k)) console.log("  removed: " + k);
' "$work/openapi.json" "$out"
  # Show what differs (first lines), so a failing run says more than "differs".
  diff -u "$out" "$work/openapi.json" | head -80 || true
  msg="contracts/mcp/generated/openapi.json differs from the API (routes or their inputs changed). Run tools/mcp-manifest/scripts/openapi-snapshot.sh (or with --docker), then npm run generate in tools/mcp-manifest, decide every new route in contracts/mcp/toolsets/*.yaml, and commit."
  if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error::$msg"; else echo "$msg" >&2; fi
  exit 1
fi

cp "$work/openapi.json" "$out"
echo "Wrote contracts/mcp/generated/openapi.json ($(node -e 'const d=require(process.argv[1]);let n=0;for(const v of Object.values(d.paths))n+=Object.keys(v).length;console.log(n+" operations")' "$out"))."
