---
name: business-news-analyst
description: Synthesizes daily verified business intelligence briefings across Marketing, Distribution & Sales, Product, Finance, Technology, and Strategy & Business Ops (60% India / 40% Global) using a 2-phase context + 5-dimensional analytical lens, newsroom style, and automated provenance/destination sync.
---

# Business News Analyst

Synthesize verified daily developments for students and business professionals across six functional sections—**Marketing**, **Distribution & Sales**, **Product**, **Finance**, **Technology**, and **Strategy & Business Ops**—targeting a **60% India / 40% Global** mix (`7 India / 5 Global` across 12 stories).

## Companion Skills to Enforce
1. [source-verification](../source-verification/SKILL.md) — Credibility tiering, sponsor/advertorial rejection, exact URL-lock, and numeric provenance.
2. [newsroom-style](../newsroom-style/SKILL.md) — Inverted-pyramid ledes (`<= 35` words), `"said"` attribution, numerals for money/percentages, and short structured paragraphs.
3. [ai-writing-detox](../ai-writing-detox/SKILL.md) & [writing-clearly-and-concisely](../writing-clearly-and-concisely/SKILL.md) — Active voice, concrete nouns/verbs, and zero AI-slop filler (*delve, landscape, leverage, robust, comprehensive, ecosystem, paradigm, synergy, aggressively, massive*).

---

## Steps

### Step 1: Load Persistent Calibration & Telemetry
1. Read `## Pinned Calibration Rules` and the last 4 `## Run Date:` entries in [workspace/iteration_log.md](../../../workspace/iteration_log.md).
2. Apply all active commercial-plumbing rules, depth/region auto-adjustments, and human signal-rating notes before selecting or drafting stories.

### Step 2: Gather & Enrich Vetted Candidates (Stage 1 + Stage 2)
Run either the local orchestrator (`scripts/run_daily_intelligence.ps1`) or the cloud pipeline (`node scripts/cloud_daily_intelligence.js`), both backed by `config/sources.json`:
1. **Feed Ingestion**: Fetches enabled Tier 1A official, Tier 1B editorial, Tier 2 trade/startup, and Tier 3 primary-vendor feeds into `workspace/daily_inputs/vetted_feeds_YYYY-MM-DD.json`.
2. **Stage 2 Enrichment (`node scripts/extract_articles.js`)**:
   - Resolves Google News redirects, extracts `JSON-LD` (`NewsArticle`), `<link rel="canonical">`, author bylines, paywall markers, and full article text (`bodyText`).
   - Clusters multi-source corroboration and runs `inferStoryRegion()` so syndicated global wire stories on Indian desks (e.g., Reuters/ANI US or Japan items) classify accurately as `Global` rather than skewing `India%`.
   - Backfills blocked, paywalled, or shallow candidates into `workspace/daily_inputs/vetted_articles_YYYY-MM-DD.json`.

### Step 3: Curate & Draft Stories (Phase A + Phase B)
Select **10–12 high-signal, non-duplicate stories** (`7 India / 5 Global` where available; 2 per section across the 6 sections without forcing weak filler):

#### Phase A: Comprehensive News Context & Narrative (`285–370 words` across 3 paragraphs when `fullTextAvailable: true`)
1. **Paragraph 1 — Inverted-Pyramid Lede & Core Action (`95–120w`)**: Open with a `<= 35`-word lede answering Who, What, When, Where, and quantitative scale, followed by named executives, exact figures/currencies, and dates.
2. **Paragraph 2 — Baseline & Operational Mechanics (`100–130w`)**: Detail historical context, deal/pricing/regulatory structures, and timelines grounded strictly in `bodyText`.
3. **Paragraph 3 — Commercial Nuance & Competitive Context (`90–120w`)**: Detail competitor/channel reactions, supply-chain constraints, and corroborating sources.
*(If `fullTextAvailable: false`, keep Phase A concise at `80–150 words` strictly from verified summary facts and note limited full-text visibility.)*

#### Phase B: The 5-Dimensional Strategic Analytical Lens
1. **What Changed (The Delta)**: Baseline before vs. current state with concrete metrics, multiples, dates, and named entities.
2. **How It Changed (The Mechanism)**: Underlying regulatory, pricing, channel/supply-chain, or organizational driver.
3. **Strategic Impact**: Effects on margins, ROIC, channel conflict, or competitive moats.
4. **Core Lesson (What We Can Learn)**: Transferable strategic principle.
5. **Cross-Industry Application (Lateral Transfer)**: 2 specific, non-obvious operational transfers to unrelated sectors.

### Step 4: Six Functional Sections & Story-Locked Synthesis
Cover all 6 canonical sections (`## 1. Marketing News` through `## 6. Strategy & Business Ops`) using `* **[Source | Region | Date | URL]**: Source | Region | Date | [url](url)` metadata (or `[[CANDIDATE_ID]]` tokens resolved deterministically).
- Generate **Executive Synthesis: The Macro Cross-Currents** (3 numbered themes) *strictly from the 10–12 finalized stories*—never cite unselected candidates from the wider feed pool.
- Include `**Calibration Rules Applied**: <summary>` in the briefing header and conclude with `## 7. Calibration & Iteration Check`.

### Step 5: Verify, Compile Web Data & Sync Destinations
1. **Deterministic Gate**: Run `node scripts/verify_briefing.js --briefing workspace/briefings/briefing_YYYY-MM-DD.md --strict` to confirm `errors=0` (`URL_NOT_IN_SOURCES`, `ANCHOR_HREF_MISMATCH`, `SPONSOR_CONTENT`, `NO_STORIES_PARSED`) and audit warnings (`SHALLOW_NARRATIVE`, `REGION_MIX_DRIFT`, `UNVERIFIED_NUMBERS`, `INCOMPLETE_SYNTHESIS`).
2. **Web Portal Compilation**: Run `node scripts/build_web_data.js` to emit `data/latest.json`, `data/archive.json`, `data/briefings/*.json`, and `briefing_data.js` across `data/`, `docs/data/`, and `web/data/`.
3. **Idempotent Destination Sync**: Run `node scripts/sync_destinations.js --input data/latest.json` (or `scripts/sync_briefing_to_destinations.ps1`) to publish verified stories to Google Sheets (`Feed_Ledger`) and Notion (`412c9631-ecc0-809c-968f-d9e6ebcaac04` with URL/Headline deduplication and 1900-char block chunking).
4. **Telemetry Update**: Record run metrics and next-run adjustments in `workspace/iteration_log.md`.
