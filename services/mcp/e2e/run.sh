#!/usr/bin/env bash
# Runs the MCP end-to-end scenarios (design 12.2, slice S11) with `claude -p` against nonprod.
#   ./run.sh 1         one scenario      ./run.sh all     scenarios 1-5      ./run.sh cleanup
# Keys come from e2e/.env.e2e (git-ignored) and reach Claude Code only through environment-variable expansion in
# mcp-config.json: they are never printed and never on a command line. Transcripts go to e2e/out/ (git-ignored).
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env.e2e ]]; then echo "Missing e2e/.env.e2e (copy env.e2e.example and fill in the keys)." >&2; exit 2; fi
set -a; source ./.env.e2e; set +a
for v in EZOFIS_MCP_URL EZOFIS_MCP_KEY EZOFIS_MCP_READ_KEY EZOFIS_MCP_KEY_B; do
  if [[ -z "${!v:-}" ]]; then echo "$v is empty in .env.e2e" >&2; exit 2; fi
done
case "$EZOFIS_MCP_URL" in
  *cloud.ezofis.com*|https://mcp.ezofis.com*) echo "Refusing: EZOFIS_MCP_URL points at production." >&2; exit 2 ;;
esac

mkdir -p out out/downloads
RUN_ID="${E2E_RUN_ID:-$(cat out/run-id.txt 2>/dev/null || true)}"
if [[ -z "$RUN_ID" ]]; then RUN_ID="$(date -u +%Y%m%d-%H%M)"; fi
echo "$RUN_ID" > out/run-id.txt
WORKFLOW="${E2E_WORKFLOW_NAME:-MCP E2E Approval}"

ALLOWED="mcp__ezofis mcp__ezofis_b mcp__ezofis_read Read Write Bash(curl:*) Bash(shasum:*) Bash(wc:*) Bash(ls:*) Bash(mkdir:*) Bash(cat:*)"

run_one() {
  local file="$1" name prompt
  name="$(basename "$file" .md)"
  prompt="$(cat scenarios/_rules.md; echo; cat "$file")"
  prompt="${prompt//\{\{RUN_ID\}\}/$RUN_ID}"
  prompt="${prompt//\{\{WORKFLOW\}\}/$WORKFLOW}"
  echo "== $name (run $RUN_ID)"
  # shellcheck disable=SC2086
  claude -p "$prompt" \
    --mcp-config mcp-config.json --strict-mcp-config \
    --allowedTools $ALLOWED \
    --disallowedTools WebFetch WebSearch \
    --output-format stream-json --verbose \
    > "out/$name.jsonl" 2> "out/$name.stderr" || echo "   claude exited with $? (see out/$name.stderr)"
  # Last assistant text, for a quick look.
  node -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n");for(const x of l.reverse()){try{const j=JSON.parse(x);if(j.type==="result"){console.log(String(j.result??"").slice(0,1500));break}}catch{}}' "out/$name.jsonl"
}

target="${1:-all}"
case "$target" in
  all) for n in 1 2 3 4 5; do run_one scenarios/0$n-*.md; done ;;
  cleanup) run_one scenarios/99-cleanup.md ;;
  [1-5]) run_one scenarios/0$target-*.md ;;
  *) echo "usage: ./run.sh 1|2|3|4|5|all|cleanup" >&2; exit 2 ;;
esac
