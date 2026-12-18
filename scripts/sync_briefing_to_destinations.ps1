<#
.SYNOPSIS
Dynamically pushes all verified briefing stories from data/latest.json
(with Phase A Narrative + Phase B 5-D Lens) to Google Sheets and Notion.
Delegates to scripts/sync_destinations.js for idempotent Notion deduplication
and 1900-char block chunking.
#>

param (
    [string]$InputJson = ".\data\latest.json",
    [switch]$DryRun = $false,
    [switch]$SheetsOnly = $false,
    [switch]$NotionOnly = $false,
    [switch]$StrictSync = $false
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js is required in PATH to run scripts/sync_destinations.js."
    exit 1
}

if (-not (Test-Path $InputJson)) {
    Write-Host "data/latest.json not found — compiling from latest markdown briefing first..." -ForegroundColor Yellow
    node .\scripts\build_web_data.js
}

$nodeArgs = @(".\scripts\sync_destinations.js", "--input", $InputJson)
if ($DryRun) { $nodeArgs += "--dry-run" }
if ($SheetsOnly) { $nodeArgs += "--sheets-only" }
if ($NotionOnly) { $nodeArgs += "--notion-only" }
if ($StrictSync) { $nodeArgs += "--strict-sync" }

Write-Host "Publishing verified briefing stories from $InputJson to destinations..." -ForegroundColor Cyan
& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
