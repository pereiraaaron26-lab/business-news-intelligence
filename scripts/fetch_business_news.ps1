<#
.SYNOPSIS
Fetches vetted daily business news across 6 functional sections
(Marketing, Distribution_Sales, Product, Finance, Technology, Strategy_Ops)
with a 60% India / 40% Global target, backed by config/sources.json.
.DESCRIPTION
Reads the unified source registry (config/sources.json), ingests Tier-1 official
regulators (RBI, SEBI, PIB, Federal Reserve, SEC), Tier-1 financial/trade editorial
feeds, Google News RSS wrappers, and Moneycontrol's live news sitemap. Enforces
credibility tiering, sponsor/viral/personal-finance exclusions, multi-beat
classification across all 6 sections, and optional Google Sheets ledger sync.
#>

param (
    [int]$HoursLookback = 48,
    [string]$WorkspaceDir = ".\workspace",
    [string]$ConfigPath = ".\config\sources.json",
    [string]$GoogleSheetWebhookUrl = "https://script.google.com/macros/s/AKfycbxRhaLJx5LmnMADbuv3yMycpu4IOVw-ydsFAqRqkzOctHs60O0MwKI0kl6-O4HdA3d0QA/exec",
    [switch]$SkipSheets = $false
)

$ErrorActionPreference = "Continue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if (-not (Test-Path -Path $ConfigPath)) {
    Write-Error "Source registry not found at $ConfigPath"
    exit 1
}

$Config = Get-Content -Path $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json

$InputDir = Join-Path $WorkspaceDir "daily_inputs"
$BriefingDir = Join-Path $WorkspaceDir "briefings"
$IterationLogPath = Join-Path $WorkspaceDir "iteration_log.md"

foreach ($Dir in @($WorkspaceDir, $InputDir, $BriefingDir)) {
    if (-not (Test-Path -Path $Dir)) {
        New-Item -ItemType Directory -Path $Dir -Force | Out-Null
    }
}

$CutoffTime = (Get-Date).ToUniversalTime().AddHours(-$HoursLookback)
$DateStamp = (Get-Date).ToString("yyyy-MM-dd")
$JsonOut = Join-Path $InputDir "vetted_feeds_$DateStamp.json"
$MdOut = Join-Path $InputDir "vetted_feeds_$DateStamp.md"

# Helper: Extract clean text from XML nodes or strings
function Get-NodeValue($val) {
    if ($null -eq $val) { return "" }
    if ($val -is [string]) { return $val.Trim() }
    if ($val.'#cdata-section') {
        $c = $val.'#cdata-section'
        if ($c -is [System.Array]) { return ($c -join " ").Trim() }
        return ([string]$c).Trim()
    }
    if ($val.InnerText) { return $val.InnerText.Trim() }
    if ($val.'#text') { return ([string]$val.'#text').Trim() }
    $s = [string]$val
    if ($s -eq "System.Xml.XmlElement") { return "" }
    return $s.Trim()
}

# Helper: Decode HTML entities and strip markup
function Clean-HtmlText([string]$raw) {
    if (-not $raw) { return "" }
    $noTags = $raw -replace '<[^>]+>', ' '
    $decoded = [System.Net.WebUtility]::HtmlDecode($noTags)
    return ($decoded -replace '\s+', ' ').Trim()
}

# Helper: Parse RFC 822 / ISO 8601 dates to UTC
function Parse-DateUtc($DateRaw) {
    if (-not $DateRaw) { return (Get-Date).ToUniversalTime() }
    $clean = Get-NodeValue $DateRaw
    if (-not $clean) { return (Get-Date).ToUniversalTime() }
    try {
        return ([DateTimeOffset]::Parse($clean, [System.Globalization.CultureInfo]::InvariantCulture)).UtcDateTime
    } catch {
        try {
            return ([DateTime]::Parse($clean, [System.Globalization.CultureInfo]::InvariantCulture)).ToUniversalTime()
        } catch {
            return (Get-Date).ToUniversalTime()
        }
    }
}

# Helper: Fetch XML safely as UTF-8 with browser-grade headers, gzip, and 429 retry
function Fetch-XmlDocument([string]$Uri, [hashtable]$CustomHeaders = @{}) {
    $MaxAttempts = 3
    for ($Attempt = 1; $Attempt -le $MaxAttempts; $Attempt++) {
        try {
            $req = [System.Net.HttpWebRequest]::Create($Uri)
            $req.Method = "GET"
            $req.Timeout = 15000
            $req.ReadWriteTimeout = 15000
            $req.AutomaticDecompression = [System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate
            $req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
            $req.Accept = "application/rss+xml, application/xml, text/xml, application/atom+xml, */*"
            foreach ($k in $CustomHeaders.Keys) {
                if ($k -eq "Cookie") {
                    $req.Headers.Add("Cookie", $CustomHeaders[$k])
                } elseif ($k -ne "User-Agent") {
                    $req.Headers.Add($k, $CustomHeaders[$k])
                }
            }

            $resp = $req.GetResponse()
            try {
                $stream = $resp.GetResponseStream()
                $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
                $xmlText = $reader.ReadToEnd()
                $reader.Close()
                $xmlDoc = New-Object System.Xml.XmlDocument
                $xmlDoc.PreserveWhitespace = $false
                $xmlDoc.LoadXml($xmlText)
                return $xmlDoc
            } finally {
                $resp.Close()
            }
        } catch [System.Net.WebException] {
            $statusCode = $null
            if ($_.Exception.Response) {
                $statusCode = [int]$_.Exception.Response.StatusCode
            }
            if ($statusCode -eq 429 -and $Attempt -lt $MaxAttempts) {
                Start-Sleep -Seconds (5 * $Attempt)
                continue
            }
            throw
        }
    }
}

# Helper: Check exclusion rules
function Test-IsExcluded([string]$Url, [string]$Title, [string]$Summary) {
    if ($Config.exclusion_rules.url_block_regex -and ($Url -match $Config.exclusion_rules.url_block_regex)) {
        return $true
    }
    if ($Config.exclusion_rules.title_block_regex -and ($Title -match $Config.exclusion_rules.title_block_regex)) {
        return $true
    }
    if ($Config.exclusion_rules.summary_block_regex -and ($Summary -match $Config.exclusion_rules.summary_block_regex)) {
        return $true
    }
    return $false
}

# Helper: Score title (2x) + body/url (1x) across the 6 functional sections
function Resolve-Section([string]$Title, [string]$Body, [string]$Url, [string]$DefaultSection, [bool]$AllowReclass) {
    if (-not $AllowReclass) {
        return $DefaultSection
    }

    # Explicit Moneycontrol URL path signals
    if ($Url -match "moneycontrol\.com/(news/technology|artificial-intelligence)/") { return "Technology" }
    if ($Url -match "moneycontrol\.com/news/business/(markets|economy)/") { return "Finance" }

    $BestSection = $DefaultSection
    $BestScore = 0.0
    $SectionKeys = @("Marketing", "Distribution_Sales", "Product", "Finance", "Technology", "Strategy_Ops")

    foreach ($SecKey in $SectionKeys) {
        $Pattern = $Config.classification_rules.$SecKey
        if (-not $Pattern) { continue }
        $TitleHits = ([regex]::Matches($Title, $Pattern)).Count
        $BodyHits = ([regex]::Matches($Body, $Pattern)).Count
        $Score = ($TitleHits * 2.5) + $BodyHits
        # Slight bonus to default_section on ties so beat focus stays accurate
        if ($SecKey -eq $DefaultSection -and $Score -gt 0) {
            $Score += 0.5
        }
        if ($Score -gt $BestScore) {
            $BestScore = $Score
            $BestSection = $SecKey
        }
    }

    return $BestSection
}

# Helper: Compute standardized signal tags
function Get-SignalTags([string]$Text, [string[]]$ExtraTags = @()) {
    $Tags = New-Object System.Collections.Generic.List[string]
    foreach ($et in $ExtraTags) {
        if ($et) { $Tags.Add($et) }
    }
    foreach ($Prop in $Config.signals.PSObject.Properties) {
        if ($Text -match $Prop.Value) {
            $Tags.Add("[$($Prop.Name)]")
        }
    }
    return @($Tags | Select-Object -Unique)
}

$CollectedItems = New-Object System.Collections.Generic.List[PSObject]
$ExcludedCount = 0
$FeedStats = New-Object System.Collections.Generic.List[PSObject]

$McHeaders = @{}
if ($env:MC_PRO_COOKIE) {
    $McHeaders["Cookie"] = $env:MC_PRO_COOKIE
    Write-Host "Authenticated Moneycontrol Pro session cookie detected (`$env:MC_PRO_COOKIE)." -ForegroundColor Green
}

foreach ($Feed in $Config.feeds) {
    if (-not $Feed.enabled) { continue }

    $MaxItems = if ($Feed.max_items) { [int]$Feed.max_items } else { 15 }
    Write-Host "Fetching [$($Feed.region) | $($Feed.credibility_tier) | $($Feed.default_section)] - $($Feed.name)..." -ForegroundColor Cyan

    $FeedAdded = 0
    $FeedExcluded = 0

    try {
        if ($Feed.type -eq "google_news_rss") {
            # Polite delay to avoid Google News RSS 429 rate limits
            Start-Sleep -Milliseconds 2200
        }

        if ($Feed.type -eq "sitemap") {
            $SitemapUrls = @($Feed.url)
            if ($Feed.fallback_url) { $SitemapUrls += $Feed.fallback_url }

            foreach ($SUrl in $SitemapUrls) {
                try {
                    $McXml = Fetch-XmlDocument -Uri $SUrl -CustomHeaders $McHeaders
                    $UrlNodes = $McXml.SelectNodes("//*[local-name()='url']")
                    if ($UrlNodes -and $UrlNodes.Count -gt 0) {
                        $Processed = 0
                        foreach ($Node in $UrlNodes) {
                            if ($Processed -ge $MaxItems) { break }
                            $Loc = Get-NodeValue ($Node.SelectSingleNode("*[local-name()='loc']"))
                            $NewsNode = $Node.SelectSingleNode("*[local-name()='news']")
                            if (-not $NewsNode) { continue }

                            $Title = Clean-HtmlText (Get-NodeValue ($NewsNode.SelectSingleNode("*[local-name()='title']")))
                            $PubDateRaw = Get-NodeValue ($NewsNode.SelectSingleNode("*[local-name()='publication_date']"))
                            $Keywords = Clean-HtmlText (Get-NodeValue ($NewsNode.SelectSingleNode("*[local-name()='keywords']")))

                            if ($Loc -notmatch "/(news/(business|economy|companies|markets|technology)|artificial-intelligence)/" -and $Loc -notmatch "pro-top-stories") {
                                $FeedExcluded++
                                $ExcludedCount++
                                continue
                            }

                            $Processed++
                            $PubDateUtc = Parse-DateUtc $PubDateRaw
                            if ($PubDateUtc -lt $CutoffTime -or -not $Title) { continue }

                            $Summary = if ($Keywords) { "Keywords: $Keywords" } else { "Moneycontrol Verified Dispatch" }
                            if (Test-IsExcluded -Url $Loc -Title $Title -Summary $Summary) {
                                $FeedExcluded++
                                $ExcludedCount++
                                continue
                            }

                            $Combined = "$Title $Keywords $Loc"
                            $Section = Resolve-Section -Title $Title -Body "$Keywords $Loc" -Url $Loc -DefaultSection $Feed.default_section -AllowReclass ([bool]$Feed.allow_reclassification)

                            $Extra = @("[MONEYCONTROL]")
                            if ($Loc -match "(?i)(pro-top-stories|moneycontrol-pro|/pro/)" -or $Keywords -match "(?i)\b(mc pro|moneycontrol pro)\b") {
                                $Extra += "[MC-PRO]"
                            }
                            $Tags = Get-SignalTags -Text $Combined -ExtraTags $Extra

                            $CollectedItems.Add([PSCustomObject]@{
                                Category         = $Section
                                Region           = $Feed.region
                                CredibilityTier  = $Feed.credibility_tier
                                Paywalled        = [bool]$Feed.paywalled
                                DiscoveryChannel = "sitemap"
                                Source           = $Feed.name
                                SignalCount      = $Tags.Count
                                SignalTag        = ($Tags -join " ")
                                Title            = $Title
                                Url              = $Loc.Trim()
                                PublishedAt      = $PubDateUtc.ToString("yyyy-MM-dd HH:mm 'UTC'")
                                Summary          = $Summary
                            })
                            $FeedAdded++
                        }
                        break
                    }
                } catch {
                    Write-Warning "Sitemap attempt ($SUrl) skipped: $($_.Exception.Message)"
                }
            }
        } else {
            $ActiveUrl = $Feed.url
            $UsedFallback = $false
            try {
                $XmlDoc = Fetch-XmlDocument -Uri $ActiveUrl
            } catch {
                if ($Feed.fallback_url) {
                    $ActiveUrl = $Feed.fallback_url
                    $UsedFallback = $true
                    if ($ActiveUrl -match "news\.google\.com") { Start-Sleep -Milliseconds 350 }
                    $XmlDoc = Fetch-XmlDocument -Uri $ActiveUrl
                } else {
                    throw
                }
            }
            $Entries = $XmlDoc.SelectNodes("//*[local-name()='item']")
            if (-not $Entries -or $Entries.Count -eq 0) {
                $Entries = $XmlDoc.SelectNodes("//*[local-name()='entry']")
            }

            $IsGNews = ($Feed.type -eq "google_news_rss") -or ($ActiveUrl -match "news\.google\.com")
            $Counter = 0
            foreach ($Item in $Entries) {
                if ($Counter -ge $MaxItems) { break }
                $Counter++

                $RawTitle = Get-NodeValue ($Item.SelectSingleNode("*[local-name()='title']"))
                $Title = Clean-HtmlText $RawTitle
                if (-not $Title) { continue }

                # Link extraction (RSS <link> vs Atom <link href="">)
                $LinkNode = $Item.SelectSingleNode("*[local-name()='link']")
                $Link = ""
                if ($LinkNode) {
                    if ($LinkNode.Attributes["href"]) {
                        $Link = $LinkNode.Attributes["href"].Value
                    } else {
                        $Link = Get-NodeValue $LinkNode
                    }
                }
                if ($Link -and $Link.StartsWith("/")) {
                    $UriObj = [System.Uri]$ActiveUrl
                    $Link = "$($UriObj.Scheme)://$($UriObj.Host)$Link"
                }

                # Google News RSS: extract publisher cleanly and strip duplicate suffix
                $EffectiveSource = $Feed.name
                $ItemPaywalled = [bool]$Feed.paywalled
                if ($IsGNews) {
                    $GSourceNode = $Item.SelectSingleNode("*[local-name()='source']")
                    if ($GSourceNode) {
                        $GPublisher = Clean-HtmlText (Get-NodeValue $GSourceNode)
                        if ($GPublisher) {
                            if ($Feed.use_publisher_as_source) {
                                $EffectiveSource = $GPublisher
                            }
                            if ($GPublisher -match "(?i)(Bloomberg|Nikkei|Financial Times|WSJ|Wall Street Journal)") {
                                $ItemPaywalled = $true
                            }
                            $EscPub = [regex]::Escape($GPublisher)
                            $Title = ($Title -replace "\s+-\s+$EscPub$", "").Trim()
                        }
                    }
                }

                # Published date
                $DateNode = $Item.SelectSingleNode("*[local-name()='pubDate']")
                if (-not $DateNode) { $DateNode = $Item.SelectSingleNode("*[local-name()='published']") }
                if (-not $DateNode) { $DateNode = $Item.SelectSingleNode("*[local-name()='updated']") }
                $PubDateUtc = Parse-DateUtc $DateNode

                if ($PubDateUtc -lt $CutoffTime) { continue }

                # Description / Summary
                $DescNode = $Item.SelectSingleNode("*[local-name()='description']")
                if (-not $DescNode) { $DescNode = $Item.SelectSingleNode("*[local-name()='summary']") }
                if (-not $DescNode) { $DescNode = $Item.SelectSingleNode("*[local-name()='content']") }
                $CleanDesc = Clean-HtmlText (Get-NodeValue $DescNode)
                if ($CleanDesc.Length -gt 450) {
                    $CleanDesc = $CleanDesc.Substring(0, 447) + "..."
                }

                if (Test-IsExcluded -Url $Link -Title $Title -Summary $CleanDesc) {
                    $FeedExcluded++
                    $ExcludedCount++
                    continue
                }

                $CombinedText = "$Title $CleanDesc"
                $Section = Resolve-Section -Title $Title -Body $CleanDesc -Url $Link -DefaultSection $Feed.default_section -AllowReclass ([bool]$Feed.allow_reclassification)
                $Extra = @()
                if ($Feed.credibility_tier -eq "Tier1_Official") { $Extra += "[OFFICIAL]" }
                if ($ItemPaywalled) { $Extra += "[PAYWALLED]" }
                $Tags = Get-SignalTags -Text $CombinedText -ExtraTags $Extra

                $CollectedItems.Add([PSCustomObject]@{
                    Category         = $Section
                    Region           = $Feed.region
                    CredibilityTier  = $Feed.credibility_tier
                    Paywalled        = $ItemPaywalled
                    DiscoveryChannel = if ($UsedFallback) { "google_news_rss_fallback" } else { $Feed.type }
                    Source           = $EffectiveSource
                    SignalCount      = $Tags.Count
                    SignalTag        = ($Tags -join " ")
                    Title            = $Title
                    Url              = $Link.Trim()
                    PublishedAt      = $PubDateUtc.ToString("yyyy-MM-dd HH:mm 'UTC'")
                    Summary          = $CleanDesc
                })
                $FeedAdded++
            }
        }
    } catch {
        Write-Warning "Skipped $($Feed.name): $($_.Exception.Message)"
    }

    $FeedStats.Add([PSCustomObject]@{
        Source   = $Feed.name
        Region   = $Feed.region
        Section  = $Feed.default_section
        Added    = $FeedAdded
        Excluded = $FeedExcluded
    })
}

# Deduplicate by normalized title and exact URL
$SeenUrls = New-Object System.Collections.Generic.HashSet[string]
$SeenTitles = New-Object System.Collections.Generic.HashSet[string]
$UniqueItems = New-Object System.Collections.Generic.List[PSObject]

foreach ($Item in $CollectedItems) {
    $NormTitle = ($Item.Title.ToLower() -replace '[^a-z0-9]', '')
    $UrlKey = $Item.Url.ToLower().Trim()
    if ($UrlKey -and $SeenUrls.Contains($UrlKey)) { continue }
    if ($NormTitle -and $SeenTitles.Contains($NormTitle)) { continue }
    if ($UrlKey) { [void]$SeenUrls.Add($UrlKey) }
    if ($NormTitle) { [void]$SeenTitles.Add($NormTitle) }
    $UniqueItems.Add($Item)
}

$UniqueArray = $UniqueItems.ToArray()
$UniqueArray | ConvertTo-Json -Depth 4 | Set-Content -Path $JsonOut -Encoding UTF8

# Telemetry summary
$TotalCount = $UniqueArray.Count
$IndiaCount = @($UniqueArray | Where-Object { $_.Region -eq "India" }).Count
$GlobalCount = @($UniqueArray | Where-Object { $_.Region -eq "Global" }).Count
$IndiaPct = if ($TotalCount -gt 0) { [math]::Round(($IndiaCount / $TotalCount) * 100, 1) } else { 0 }
$GlobalPct = if ($TotalCount -gt 0) { [math]::Round(($GlobalCount / $TotalCount) * 100, 1) } else { 0 }

$MdLines = @(
    "# Verified Daily Business Intelligence Feed Input ($DateStamp)",
    "Generated UTC: $((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm'))",
    "Total Retained: $TotalCount | Excluded Noise/Sponsored: $ExcludedCount | Region Mix: India $IndiaCount ($IndiaPct%) / Global $GlobalCount ($GlobalPct%)",
    ""
)

foreach ($Sec in $Config.sections) {
    $CatKey = $Sec.key
    $CatItems = @($UniqueArray | Where-Object { $_.Category -eq $CatKey } | Sort-Object -Property @{Expression = "Region"; Descending = $true}, @{Expression = "SignalCount"; Descending = $true})
    $MdLines += "## $($Sec.label) ($CatKey) — $($CatItems.Count) items"
    $MdLines += ""
    foreach ($Entry in $CatItems) {
        $TagPrefix = if ($Entry.SignalTag) { "$($Entry.SignalTag) " } else { "" }
        $MdLines += "- **[$($Entry.Region) | $($Entry.CredibilityTier)] $TagPrefix[$($Entry.Source)] $($Entry.Title)** ($($Entry.PublishedAt))"
        $MdLines += "  - Link: $($Entry.Url)"
        if ($Entry.Summary) {
            $MdLines += "  - Snippet: $($Entry.Summary)"
        }
    }
    $MdLines += ""
}

$MdLines -join "`r`n" | Set-Content -Path $MdOut -Encoding UTF8

Write-Host "`n=======================================================" -ForegroundColor Green
Write-Host "  INGESTION TELEMETRY SUMMARY" -ForegroundColor Green
Write-Host "  Retained: $TotalCount items | Excluded Noise: $ExcludedCount items" -ForegroundColor Green
Write-Host "  Region Mix: India $IndiaCount ($IndiaPct%) | Global $GlobalCount ($GlobalPct%)" -ForegroundColor Green
foreach ($Sec in $Config.sections) {
    $Count = @($UniqueArray | Where-Object { $_.Category -eq $Sec.key }).Count
    Write-Host ("  - {0,-22}: {1}" -f $Sec.key, $Count) -ForegroundColor Cyan
}
Write-Host "  Saved JSON: $JsonOut" -ForegroundColor Green
Write-Host "  Saved MD:   $MdOut" -ForegroundColor Green
Write-Host "=======================================================" -ForegroundColor Green

# Optional Auto-Sync to Google Sheets Database
if (-not $SkipSheets -and $GoogleSheetWebhookUrl -and $TotalCount -gt 0) {
    Write-Host "Syncing $TotalCount items to Google Sheets ($GoogleSheetWebhookUrl)..." -ForegroundColor Cyan
    try {
        $SheetPayload = $UniqueArray | ForEach-Object {
            @{
                date = (Get-Date).ToString("yyyy-MM-dd")
                vertical = $_.Category
                headline = $_.Title
                source = $_.Source
                url = $_.Url
                signals = $_.SignalTag
                delta = $_.Summary
                mechanism = ""
                strategic_impact = ""
                core_lesson = ""
                lateral_transfer = ""
            }
        } | ConvertTo-Json -Depth 3

        $SheetBytes = [System.Text.Encoding]::UTF8.GetBytes($SheetPayload)
        $SheetResp = Invoke-RestMethod -Uri $GoogleSheetWebhookUrl -Method Post -Body $SheetBytes -ContentType "application/json; charset=utf-8" -TimeoutSec 30
        Write-Host "Google Sheets sync completed successfully." -ForegroundColor Green
    } catch {
        Write-Warning "Google Sheets sync skipped or encountered an error: $($_.Exception.Message)"
    }
}
