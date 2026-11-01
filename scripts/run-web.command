#!/bin/bash
# Double-click to run the EZOFIS web app locally (hot reload) and open it in the browser.
#   Web app: http://localhost:3000
# First run installs packages (a few minutes) and asks which back end to use.
# Settings go in apps/web/.env, which git ignores. Delete that file to be asked again.

cd "$(dirname "$0")/../apps/web" || exit 1
PORT=3000
URL="http://localhost:$PORT"

say()  { printf "\n\033[1;36m== %s\033[0m\n" "$*"; }
warn() { printf "  \033[33m%s\033[0m\n" "$*"; }
die()  { printf "\n\033[1;31m%s\033[0m\n" "$*"; read -r -p "Press Enter to close..."; exit 1; }

# ------------------------------------------------------------------ Node
say "Checking Node.js"
command -v node >/dev/null 2>&1 || die "Node.js is not installed. Install Node 20 or newer from https://nodejs.org and run this again."
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 20 ] || die "Node $NODE_MAJOR is too old. Use Node 20 or newer."
echo "Node $(node -v), npm $(npm -v)"

# ------------------------------------------------------------- Port check
if lsof -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  die "Port $PORT is already in use. Close the other program (an earlier run of this script?) and try again."
fi

# --------------------------------------------------------------- Install
say "Checking packages"
STAMP="node_modules/.install-stamp"
LOCK_HASH=$(shasum package-lock.json | cut -d' ' -f1)
if [ ! -d node_modules ] || [ "$(cat "$STAMP" 2>/dev/null)" != "$LOCK_HASH" ]; then
  echo "Installing packages with npm ci (first run takes a few minutes)..."
  npm ci --no-audit --no-fund || die "npm ci failed - see the output above."
  echo "$LOCK_HASH" > "$STAMP"
else
  echo "Packages are up to date."
fi

# ------------------------------------------------------------------ .env
say "Checking apps/web/.env"
if [ ! -f .env ]; then
  echo "No .env found. Which back end should the web app talk to?"
  echo "  1) Pilot (cloud.ezofis.com) - demo data only. Easiest; sign in with a pilot account."
  echo "  2) Local API (http://localhost:5000/api) - start the API yourself first."
  read -r -p "Choose 1 or 2 [1]: " CHOICE
  if [ "$CHOICE" = "2" ]; then
    API="http://localhost:5000/api"
  else
    API="https://cloud.ezofis.com/api"
  fi
  # Public sign-in client IDs come from the example file; keys for browser AI are left empty on purpose.
  {
    echo "VITE_BASE_URL=\"$API\""
    echo "VITE_V6_BASE_URL=\"$API\""
    grep -E '^(VITE_GOOGLE_CLIENT_ID|VITE_MSAL_CLIENT_ID_DEFAULT)=' .env.example
  } > .env
  echo "Wrote apps/web/.env pointing at $API"
else
  echo ".env exists - using it."
fi
CURRENT_API=$(grep -E '^VITE_V6_BASE_URL=' .env | head -1 | cut -d= -f2- | tr -d '"')
echo "Back end: ${CURRENT_API:-<not set>}"
case "$CURRENT_API" in
  *cloud.ezofis.com*) warn "This is the pilot. Use demo data only; do not enter real customer data." ;;
  *localhost*|*127.0.0.1*) curl -s -o /dev/null --max-time 3 "${CURRENT_API%/api}/health" || warn "The local API did not answer on ${CURRENT_API%/api}/health. Start it first, or sign-in will fail." ;;
  *) warn "This points somewhere unexpected. Check apps/web/.env before testing." ;;
esac

# -------------------------------------------------------------- Languages
if [ ! -f src/locales/en/messages.ts ] && [ ! -f src/locales/en/messages.js ]; then
  say "Compiling language files"
  npm run compile || warn "Language compile failed; the app may still start."
fi

# ----------------------------------------------------------------- Start
say "Starting the web app (press Ctrl+C in this window to stop)"
( for _ in $(seq 1 90); do
    curl -s -o /dev/null --max-time 2 "$URL" && { open "$URL"; exit 0; }
    sleep 1
  done ) &
npm run dev
STATUS=$?
echo
echo "The web app stopped (exit code $STATUS)."
read -r -p "Press Enter to close..."
