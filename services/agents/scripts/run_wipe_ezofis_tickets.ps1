# Wipe EZOFIS workflow tickets (AP Agent, FTL, any agent) on Non-prod Postgres.
# Run in PowerShell from anywhere:
#   D:\ezofis\v6\orchestrator\scripts\run_wipe_ezofis_tickets.ps1
#
# One workflow by name (preview only first):
#   .\scripts\run_wipe_ezofis_tickets.ps1 -TenantId <guid> -WorkflowName "Quote Request Process" -PreviewOnly
#
# AP Agent workflow (also clears AP duplicate-check history):
#   .\scripts\run_wipe_ezofis_tickets.ps1 -TenantId <guid> -WorkflowName "Accounts Payable" -IncludeApHistory
#
# -AllRepoFiles   delete every file in a repository shared with other workflows
# -CatalogDb      catalog database name (auto-detected when empty)
#
# Or with password already set:
#   $env:PGPASSWORD = '...'
#   .\scripts\run_wipe_ezofis_tickets.ps1
#
# Skip the WIPE confirmation prompt:
#   .\scripts\run_wipe_ezofis_tickets.ps1 -Force

# Named parameters only: a value without a -Name (e.g. "IncludeApHistory"
# missing its dash) is rejected instead of silently becoming -WorkflowId.
[CmdletBinding(PositionalBinding = $false)]
param(
    [switch]$Force,
    [switch]$PreviewOnly,
    [switch]$IncludeApHistory,
    [switch]$AllRepoFiles,
    [string]$TenantId,
    [string]$WorkflowId,
    [string]$WorkflowName,
    [string]$CatalogDb
)

$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

# Live flexible-server defaults (override via env if needed).
if (-not $env:PGHOST) { $env:PGHOST = "ezofis-nonprod-pg.postgres.database.azure.com" }
if (-not $env:PGUSER) { $env:PGUSER = "ezofisadmin" }
if (-not $env:PGPORT) { $env:PGPORT = "5432" }

if (-not $env:PGPASSWORD) {
    $secure = Read-Host "Postgres password for $($env:PGUSER)@$($env:PGHOST)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try {
        $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) | Out-Null
    }
}

$pyArgs = @(
    "scripts\run_wipe_ezofis_tickets.py",
    "--host", $env:PGHOST,
    "--user", $env:PGUSER,
    "--password", $env:PGPASSWORD
)
if ($TenantId) { $pyArgs += @("--tenant-id", $TenantId) }
if ($WorkflowId) { $pyArgs += @("--workflow-id", $WorkflowId) }
if ($WorkflowName) { $pyArgs += @("--workflow-name", $WorkflowName) }
if ($CatalogDb) { $pyArgs += @("--catalog-db", $CatalogDb) }
if ($IncludeApHistory) { $pyArgs += "--include-ap-history" }
if ($AllRepoFiles) { $pyArgs += "--all-repo-files" }

Write-Host "Host=$($env:PGHOST)  User=$($env:PGUSER)" -ForegroundColor DarkGray
Write-Host "1) Preview tables..." -ForegroundColor Cyan
py -3 @pyArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($PreviewOnly) {
    Write-Host "Preview only (-PreviewOnly). No truncate." -ForegroundColor Green
    exit 0
}

if (-not $Force) {
    $target = if ($WorkflowName) { "workflow '$WorkflowName'" } elseif ($WorkflowId) { "workflow $WorkflowId" } else { "all ticket tables" }
    $confirm = Read-Host "Type WIPE to truncate $target"
    if ($confirm -ne "WIPE") {
        Write-Host "Cancelled."
        exit 0
    }
}

Write-Host "2) Execute wipe..." -ForegroundColor Yellow
py -3 @pyArgs --execute
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host @"

Done. Postgres tickets wiped.

3) If Global Search still shows old results, flush Redis on the agents host:
   docker compose exec redis redis-cli FLUSHDB

"@ -ForegroundColor Green
