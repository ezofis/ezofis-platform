#!/usr/bin/env bash
# Creates the schema the platform needs on the nonprod Postgres (catalog tables for the API, base tables and pgvector for the
# agents). Safe to re-run. Opens the Postgres firewall to this machine's address for the duration and closes it again.
# Needs Docker and the az login for ezofis-nonprod. Reads the admin password from infra/azure/lean/.nonprod-secrets.txt.
# For prod:  ENVIRONMENT=prod bash infra/azure/nonprod/bootstrap-db.sh   (reads .prod-secrets.txt, uses ezofis-prod)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
export AZURE_CONFIG_DIR="${AZURE_CONFIG_DIR:-$HOME/.azure-ezofis}"
ENVIRONMENT="${ENVIRONMENT:-nonprod}"
case "$ENVIRONMENT" in nonprod|prod) ;; *) echo "ENVIRONMENT must be nonprod or prod"; exit 1;; esac
SUB=ezofis-$ENVIRONMENT; RG=ezofis-$ENVIRONMENT-rg; SRV=ezofis-$ENVIRONMENT-pg
HOST="$SRV.postgres.database.azure.com"
PW="$(grep '^Postgres admin password:' "$ROOT/infra/azure/lean/.$ENVIRONMENT-secrets.txt" | sed 's/^Postgres admin password: //')"
[ -n "$PW" ] || { echo "no admin password found"; exit 1; }

MYIP="$(curl -s -m 10 https://api.ipify.org)"
echo "== Opening the Postgres firewall to $MYIP (temporary)"
az postgres flexible-server firewall-rule create -g "$RG" --server-name "$SRV" --subscription "$SUB" --name bootstrap-temp \
  --start-ip-address "$MYIP" --end-ip-address "$MYIP" -o none
close() { az postgres flexible-server firewall-rule delete -g "$RG" --server-name "$SRV" --subscription "$SUB" --name bootstrap-temp --yes -o none 2>/dev/null || true; echo "== Firewall rule removed"; }
trap close EXIT

psql() { docker run --rm -i -e PGPASSWORD="$PW" -e PGSSLMODE=require postgres:16 psql -h "$HOST" -U ezofisadmin -v ON_ERROR_STOP=1 -q "$@"; }
have_table() { [ "$(psql -d "$1" -tAc "select to_regclass('$2') is not null")" = "t" ]; }

echo "== Catalog database: the API's tables (EF migrations, as a script)"
if have_table ezofis_catalog_new 'catalog."Tenants"'; then
  echo "   already there, skipping"
else
  COPYFILE_DISABLE=1 tar -C "$ROOT" --exclude=node_modules --exclude=bin --exclude=obj -cf - services/api | docker run -i --rm \
    -e "ConnectionStrings__DefaultConnection=Host=localhost;Database=x;Username=x;Password=x" -e ASPNETCORE_ENVIRONMENT=Development \
    mcr.microsoft.com/dotnet/sdk:10.0 bash -c '
      set -e; mkdir /w && { tar -xf - -C /w 2>/dev/null || true; } && cd /w/services/api
      dotnet tool install --tool-path /tools dotnet-ef >/dev/null 2>&1
      dotnet restore src/Api/SaaSApp.Api.csproj >/dev/null 2>&1
      /tools/dotnet-ef migrations script --idempotent --project src/BuildingBlocks/Catalog --startup-project src/Api --output /tmp/catalog.sql >/dev/null 2>&1
      cat /tmp/catalog.sql' > /tmp/ezofis-catalog.sql
  [ -s /tmp/ezofis-catalog.sql ] || { echo "could not generate the catalog script"; exit 1; }
  psql -d ezofis_catalog_new < /tmp/ezofis-catalog.sql
  rm -f /tmp/ezofis-catalog.sql
  echo "   created"
fi
echo "== Catalog database: the script-owned tables (credits, connector providers, API keys, shares). All re-runnable."
for f in AddCreditMaster CreateCatalogConnectorProviders CreatePlaygroundApiKeyCatalog Create_RepositoryItemShares; do
  echo "   $f"; psql -d ezofis_catalog_new < "$ROOT/services/api/scripts/postgres/$f.sql" >/dev/null
done

echo "== Agents database: pgvector and the base tables (the agents create their catalog tables themselves)"
psql -d orchestrator -c "CREATE EXTENSION IF NOT EXISTS vector"
if have_table orchestrator 'public.documents'; then
  echo "   already there, skipping"
else
  M="$ROOT/services/agents/db/migrations"
  for f in 0001_create_documents_and_chunks 0002_create_audit_log 0003_create_memories 0004_create_ap_tables 0007_ap_runs_dedupe_and_quality; do
    echo "   $f"; psql -d orchestrator < "$M/$f.sql"
  done
fi
echo "== Done"
