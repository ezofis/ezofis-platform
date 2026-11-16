<#
.SYNOPSIS
  Back up the local EZOFIS Postgres databases (catalog, orchestrator, every tenant) to one folder.

.DESCRIPTION
  Writes one compressed custom-format dump per database (<name>.dump) plus manifest.txt.
  Restore on another machine with restore-local-db.ps1.

  WARNING: the dumps hold real customer data copied from the remote server. Keep the backup
  folder OUTSIDE the git repository, never commit it, and share it only with people who may see
  that data. Dump files are never created inside the repo by default.

.EXAMPLE
  ./scripts/local-db/backup-local-db.ps1
  ./scripts/local-db/backup-local-db.ps1 -OutDir D:\ezofis-db-backup -Port 5434
#>
param(
    [string]$OutDir   = 'C:\ezofis-db-backup',
    [string]$PgHost   = 'localhost',
    [int]   $Port     = 5434,
    [string]$User     = 'postgres',
    [string]$Password = 'postgres',
    [string]$PgBin    = 'C:\Program Files\PostgreSQL\16\bin'
)

$ErrorActionPreference = 'Stop'
$psql   = Join-Path $PgBin 'psql.exe'
$pgDump = Join-Path $PgBin 'pg_dump.exe'
foreach ($exe in $psql, $pgDump) {
    if (-not (Test-Path $exe)) { throw "Not found: $exe (set -PgBin to your PostgreSQL bin folder)" }
}

$env:PGPASSWORD = $Password
$env:PGSSLMODE  = 'disable'

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$version = (& $psql -h $PgHost -p $Port -U $User -d postgres -tAc 'show server_version').Trim()
if ($LASTEXITCODE -ne 0) { throw "Cannot connect to $PgHost`:$Port as $User" }

# Catalog, agents DB and every tenant DB. Skips postgres / template / hangfire-only databases.
$query = "select datname from pg_database where not datistemplate and (datname = 'orchestrator' or datname like 'ezofis%') order by 1"
$dbs = & $psql -h $PgHost -p $Port -U $User -d postgres -tAc $query
$dbs = @($dbs | Where-Object { $_ -and $_.Trim() } | ForEach-Object { $_.Trim() })
if ($dbs.Count -eq 0) { throw 'No EZOFIS databases found on this server.' }

Write-Host "Server $PgHost`:$Port (PostgreSQL $version) - backing up $($dbs.Count) databases to $OutDir"

$failed = @()
$i = 0
foreach ($db in $dbs) {
    $i++
    $file = Join-Path $OutDir "$db.dump"
    Write-Host ("[{0}/{1}] {2}" -f $i, $dbs.Count, $db) -NoNewline
    & $pgDump -h $PgHost -p $Port -U $User -d $db -Fc -Z 6 --no-owner --no-privileges -f $file
    if ($LASTEXITCODE -ne 0) {
        Write-Host '  FAILED' -ForegroundColor Red
        $failed += $db
    } else {
        Write-Host ('  {0:N1} MB' -f ((Get-Item $file).Length / 1MB))
    }
}

$manifest = @(
    "created:        $(Get-Date -Format 's')",
    "source server:  $PgHost`:$Port (PostgreSQL $version)",
    "databases:      $($dbs.Count)",
    "failed:         $($failed.Count)",
    '',
    'NOTE: pgvector tables (for example chunks, chat_schema_tables, ftl_catalog) are not',
    'included if the source server had no pgvector extension.',
    '',
    'Databases:'
) + ($dbs | ForEach-Object { "  $_" })
$manifest | Set-Content (Join-Path $OutDir 'manifest.txt') -Encoding utf8

if ($failed.Count -gt 0) {
    Write-Host "`nFailed: $($failed -join ', ')" -ForegroundColor Red
    exit 1
}
Write-Host "`nDone. Copy the folder '$OutDir' to the other machine and run restore-local-db.ps1 there."
