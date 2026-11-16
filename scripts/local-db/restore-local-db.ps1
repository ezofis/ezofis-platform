<#
.SYNOPSIS
  Restore a backup made by backup-local-db.ps1 into a local PostgreSQL server.

.DESCRIPTION
  1. Creates each database from <BackupDir>\*.dump (skips ones that already exist unless -Force).
  2. Rewrites catalog."Tenants"."ConnectionString" so every tenant points at THIS server
     (otherwise the API would still try the machine the backup came from).
  3. Prints the ConnectionStrings:DefaultConnection value for appsettings.Development.json.

  Requires PostgreSQL 16 or newer on the target (the dumps were made with pg_dump 16).
  Nothing is sent to any remote server. Does not change the git repository.

.EXAMPLE
  ./scripts/local-db/restore-local-db.ps1 -BackupDir D:\ezofis-db-backup
  ./scripts/local-db/restore-local-db.ps1 -BackupDir D:\ezofis-db-backup -Port 5432 -Password mypass
  ./scripts/local-db/restore-local-db.ps1 -BackupDir D:\ezofis-db-backup -Force   # drop and recreate
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$BackupDir,
    [string]$PgHost   = 'localhost',
    [int]   $Port     = 5434,
    [string]$User     = 'postgres',
    [string]$Password = 'postgres',
    [string]$PgBin    = 'C:\Program Files\PostgreSQL\16\bin',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
$psql      = Join-Path $PgBin 'psql.exe'
$pgRestore = Join-Path $PgBin 'pg_restore.exe'
foreach ($exe in $psql, $pgRestore) {
    if (-not (Test-Path $exe)) { throw "Not found: $exe (set -PgBin to your PostgreSQL bin folder)" }
}
if (-not (Test-Path $BackupDir)) { throw "Backup folder not found: $BackupDir" }

$dumps = @(Get-ChildItem $BackupDir -Filter '*.dump' | Sort-Object Length)   # small DBs first
if ($dumps.Count -eq 0) { throw "No .dump files in $BackupDir" }

$env:PGPASSWORD = $Password
$env:PGSSLMODE  = 'disable'

$major = [int](& $psql -h $PgHost -p $Port -U $User -d postgres -tAc 'show server_version_num') / 10000
if ($LASTEXITCODE -ne 0) { throw "Cannot connect to $PgHost`:$Port as $User" }
if ($major -lt 16) { throw "Target server is PostgreSQL $major; need 16 or newer." }

# Run a SQL string through a temp file (avoids Windows PowerShell quote mangling).
function Invoke-Sql([string]$Database, [string]$Sql) {
    $tmp = [IO.Path]::GetTempFileName()
    try {
        Set-Content -Path $tmp -Value $Sql -Encoding ascii
        $out = & $psql -h $PgHost -p $Port -U $User -d $Database -v ON_ERROR_STOP=1 -tA -f $tmp 2>&1
        if ($LASTEXITCODE -ne 0) { throw "SQL failed on ${Database}: $out" }
        return $out
    } finally {
        [IO.File]::Delete($tmp)
    }
}

Write-Host "Restoring $($dumps.Count) databases into $PgHost`:$Port (PostgreSQL $major)"
$existing = @(Invoke-Sql 'postgres' 'select datname from pg_database')
$problems = @()
$i = 0
foreach ($dump in $dumps) {
    $i++
    $db = [IO.Path]::GetFileNameWithoutExtension($dump.Name)
    Write-Host ("[{0}/{1}] {2}" -f $i, $dumps.Count, $db) -NoNewline

    if ($existing -contains $db) {
        if (-not $Force) { Write-Host '  exists, skipped (use -Force to replace)'; continue }
        Invoke-Sql 'postgres' "drop database `"$db`" with (force);" | Out-Null
    }
    Invoke-Sql 'postgres' "create database `"$db`";" | Out-Null

    $log = & $pgRestore -h $PgHost -p $Port -U $User -d $db --no-owner --no-privileges $dump.FullName 2>&1
    $errs = @($log | Where-Object { "$_" -match 'error' })
    if ($errs.Count -gt 0) {
        Write-Host ("  restored with {0} error(s)" -f $errs.Count) -ForegroundColor Yellow
        $problems += "${db}: $($errs[0])"
    } else {
        Write-Host ('  ok ({0:N1} MB)' -f ($dump.Length / 1MB))
    }
}

# Point every tenant at this server.
$catalog = 'ezofis_catalog_new'
$hasCatalog = (Invoke-Sql 'postgres' "select count(*) from pg_database where datname = '$catalog'") -eq '1'
if ($hasCatalog) {
    $pw = $Password.Replace("'", "''")
    $sql = @"
update catalog."Tenants"
set "ConnectionString" = 'Host=$PgHost;Port=$Port;Database=' || substring("ConnectionString" from 'Database=([^;]+)') || ';Username=$User;Password=$pw;Pooling=True;Maximum Pool Size=20;Timeout=15;Command Timeout=30'
where "ConnectionString" like '%Database=%';
select count(*) from catalog."Tenants";
"@
    $n = (Invoke-Sql $catalog $sql | Select-Object -Last 1)
    Write-Host "`nCatalog: $n tenant connection string(s) now point at $PgHost`:$Port"
} else {
    Write-Host "`nCatalog database '$catalog' was not in the backup; tenant connection strings were not rewritten." -ForegroundColor Yellow
}

if ($problems.Count -gt 0) {
    Write-Host "`nRestore warnings:" -ForegroundColor Yellow
    $problems | ForEach-Object { Write-Host "  $_" }
}

Write-Host @"

Next: in services/api/src/Api/appsettings.Development.json set

  "ConnectionStrings": { "DefaultConnection": "Host=$PgHost;Port=$Port;Database=$catalog;Username=$User;Password=<your password>;Pooling=true;Command Timeout=30;Timeout=15;Maximum Pool Size=20" }

and (per CLAUDE.md) keep "Hangfire:SchemaName" as hangfire_local. Then start the API:
  cd services/api/src/Api ; dotnet run
"@
