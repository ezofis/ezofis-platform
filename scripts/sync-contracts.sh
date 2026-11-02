#!/usr/bin/env bash
# Copy the shared contracts into the places that need a copy at build time.
# The API image is built from services/api alone, so it cannot read the repo-root contracts/ folder.
# Edit contracts/service-routes.json, run this, and commit both files. CI fails when they differ.
set -euo pipefail
cd "$(dirname "$0")/.."
cp contracts/service-routes.json services/api/src/Api/Contracts/service-routes.json
echo "Synced contracts/service-routes.json -> services/api/src/Api/Contracts/service-routes.json"
