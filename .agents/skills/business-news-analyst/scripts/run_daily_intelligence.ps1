<#
.SYNOPSIS
Master local orchestrator for Business News Intelligence:
1. Fetches and vets daily business news across all 6 functional sections.
2. Runs Stage 2 Technical SEO Schema & full-text extraction (extract_articles.js).
3. Verifies the latest briefing deterministically (verify_briefing.js --strict).
4. Compiles structured JSON, archive.json & web assets across /, /docs, and /web.
5. Publishes verified 5-D stories to Google Sheets & Notion (sync_destinations.js).
6. Optionally commits and pushes updates to GitHub main.
#>

param (
    [int]$HoursLookback = 48,
    [int]$PerSection = 5,
    [switch]$SkipFetch = $false,
    [switch]$SkipExtract = $false,
    [switch]$SkipVerify = $false,
    [switch]$SkipDestinationSync = $false,
    [switch]$PushRawFeeds = $false,
    [int]$RawFeedLimit = 50,
    [switch]$SkipGitPush = $false,
    [switch]$DryRunSync = $false
)

$ErrorActionPreference = "Stop"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  DAILY BUSINESS INTELLIGENCE PIPELINE (6-SECTION v2.0)" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# Step 1: News Extraction (config/sources.json)
if (-not $SkipFetch) {
    Write-Host "`n[Step 1/6] Fetching and vetting live news feeds..." -ForegroundColor Yellow
    $fetchArgs = @("-ExecutionPolicy", "Bypass", "-File", ".\scripts\fetch_business_news.ps1", "-HoursLookback", $HoursLookback)
    if (-not $PushRawFeeds) { $fetchArgs += "-SkipSheets" }
    & powershell.exe @fetchArgs
    if ($LASTEXITCODE -ne 0) { throw "fetch_business_news.ps1 failed with exit code $LASTEXITCODE" }
} else {
    Write-Host "`n[Step 1/6] Skipping feed fetch (-SkipFetch)." -ForegroundColor Yellow
}

$hasNode = [bool](Get-Command node -ErrorAction SilentlyContinue)

# Step 2: Stage 2 Full-Text & Schema Enrichment
if (-not $SkipExtract) {
    if ($hasNode) {
        Write-Host "`n[Step 2/6] Running Stage 2 full-text & schema extraction..." -ForegroundColor Yellow
        node .\scripts\extract_articles.js --per-section $PerSection
        if ($LASTEXITCODE -ne 0) { throw "extract_articles.js failed with exit code $LASTEXITCODE" }
    } else {
        Write-Warning "Node.js not found in PATH; skipping Stage 2 extraction."
    }
} else {
    Write-Host "`n[Step 2/6] Skipping Stage 2 extraction (-SkipExtract)." -ForegroundColor Yellow
}

# Optional legacy raw-feed ledger push (disabled by default to keep Notion/Sheets clean)
if ($PushRawFeeds) {
    Write-Host "`n[Optional] Pushing raw feed rows to Sheets & Notion..." -ForegroundColor Yellow
    powershell.exe -ExecutionPolicy Bypass -File .\scripts\sync_to_sheets.ps1 -Limit $RawFeedLimit
    powershell.exe -ExecutionPolicy Bypass -File .\scripts\sync_to_notion.ps1 -Limit $RawFeedLimit
}

# Step 3: Deterministic Briefing Verification
$latestBriefing = Get-ChildItem ".\workspace\briefings\briefing_*.md" -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^briefing_\d{4}-\d{2}-\d{2}\.md$' } |
    Sort-Object Name -Descending |
    Select-Object -First 1

if (-not $SkipVerify -and $hasNode -and $latestBriefing) {
    $dateMatch = [regex]::Match($latestBriefing.Name, '(\d{4}-\d{2}-\d{2})')
    $briefingDate = $dateMatch.Groups[1].Value
    $feedsForDate = ".\workspace\daily_inputs\vetted_feeds_$briefingDate.json"
    $articlesForDate = ".\workspace\daily_inputs\vetted_articles_$briefingDate.json"

    if ((Test-Path $feedsForDate) -or (Test-Path $articlesForDate)) {
        Write-Host "`n[Step 3/6] Verifying $($latestBriefing.Name) via verify_briefing.js --strict..." -ForegroundColor Yellow
        node .\scripts\verify_briefing.js --briefing $latestBriefing.FullName --strict
        if ($LASTEXITCODE -ne 0) { throw "verify_briefing.js --strict failed for $($latestBriefing.Name)" }
    } else {
        Write-Host "`n[Step 3/6] Skipping verify_briefing.js (no matching daily_inputs snapshot for $briefingDate)." -ForegroundColor Yellow
    }
} else {
    Write-Host "`n[Step 3/6] Skipping briefing verification." -ForegroundColor Yellow
}

# Step 4: Compile Web App Data & Sync Portal Files
if ($hasNode -and $latestBriefing) {
    Write-Host "`n[Step 4/6] Compiling briefings for Web Portal (/data, /docs, /web)..." -ForegroundColor Yellow
    node .\scripts\build_web_data.js
    if ($LASTEXITCODE -ne 0) { throw "build_web_data.js failed with exit code $LASTEXITCODE" }
    Copy-Item -Path ".\index.html", ".\styles.css", ".\app.js" -Destination ".\docs" -Force
    Copy-Item -Path ".\index.html", ".\styles.css", ".\app.js" -Destination ".\web" -Force
    Write-Host "Web portal assets synced to root, /docs, and /web!" -ForegroundColor Green
} else {
    Write-Warning "Skipping web compilation (Node.js or briefing markdown missing)."
}

# Step 5: Publish Verified Briefing Stories to Google Sheets & Notion
if (-not $SkipDestinationSync -and $hasNode -and (Test-Path ".\data\latest.json")) {
    Write-Host "`n[Step 5/6] Syncing verified 5-D stories to Google Sheets & Notion..." -ForegroundColor Yellow
    $syncArgs = @(".\scripts\sync_destinations.js", "--input", ".\data\latest.json")
    if ($DryRunSync) { $syncArgs += "--dry-run" }
    & node @syncArgs
    if ($LASTEXITCODE -ne 0) { Write-Warning "sync_destinations.js exited with code $LASTEXITCODE" }
} else {
    Write-Host "`n[Step 5/6] Skipping destination sync." -ForegroundColor Yellow
}

# Step 6: Commit & Deploy to GitHub Pages
if (-not $SkipGitPush -and (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "`n[Step 6/6] Staging and deploying updates to GitHub main..." -ForegroundColor Yellow
    git add workspace/briefings/ workspace/daily_inputs/ data/ docs/ web/ index.html styles.css app.js
    git diff --cached --quiet
    if ($LASTEXITCODE -ne 0) {
        $dateStr = (Get-Date).ToString("yyyy-MM-dd")
        git commit -m "feat(daily): publish verified business intelligence update for $dateStr"
        git push origin main
        Write-Host "Pushed to GitHub main! GitHub Actions Pages deploy triggered." -ForegroundColor Green
    } else {
        Write-Host "No staged changes to commit." -ForegroundColor Gray
    }
} else {
    Write-Host "`n[Step 6/6] Skipping Git commit/push." -ForegroundColor Yellow
}

Write-Host "`n==========================================================" -ForegroundColor Green
Write-Host "  PIPELINE COMPLETE" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
