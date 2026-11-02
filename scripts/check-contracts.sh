#!/usr/bin/env bash
# CI check: the copies of the shared contracts must match their source.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -c "import json; d=json.load(open('contracts/service-routes.json')); assert d['routes'], 'no routes'; print('service-routes.json:', len(d['routes']), 'routes')"
if ! diff -u contracts/service-routes.json services/api/src/Api/Contracts/service-routes.json; then
  echo "::error::services/api/src/Api/Contracts/service-routes.json differs from contracts/service-routes.json. Run scripts/sync-contracts.sh and commit." >&2
  exit 1
fi
echo "Contract copies are in sync."
