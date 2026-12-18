# Antigravity Business News Intelligence Platform

> **Automated 5-Dimensional Business & Macro Strategic Intelligence Engine (v2.1)**  
> Ingests verified business news from Tier-1 Indian and global sources, extracts Technical SEO schema & full article text, synthesizes grounded developments through a dual-phase analytical framework (285–370w Phase A narrative + 5-D strategic lens), verifies every URL and figure deterministically, and publishes to Google Sheets, Notion, and GitHub Pages.

[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-Live%20Portal-0ea5e9?style=flat&logo=github)](https://pereiraaaron26-lab.github.io/business-news-intelligence/)
[![Google Sheets](https://img.shields.io/badge/Google%20Sheets-Database%20Ledger-10b981?style=flat&logo=googlesheets)](https://script.google.com/macros/s/AKfycbxRhaLJx5LmnMADbuv3yMycpu4IOVw-ydsFAqRqkzOctHs60O0MwKI0kl6-O4HdA3d0QA/exec)
[![Notion](https://img.shields.io/badge/Notion-Executive%20Cards-6366f1?style=flat&logo=notion)](https://app.notion.com/p/Daily-Business-Intelligence-412c9631ecc080d7966ecaeb72d3285f)

---

## 🏛️ System Architecture

```
[ config/sources.json (50+ Tier-1 Indian & Global RSS / Atom / Sitemap Feeds) ]
                                       │
                                       ▼
          [ scripts/cloud_daily_intelligence.js + extract_articles.js ]
          (Ingestion -> Multi-Source Clustering -> SEO Schema & Full Text)
                                       │
                                       ▼
       [ Grounded 2-Pass Gemini Synthesis + Targeted Shallow-Story Expansion ]
       Pass 1: 6-Section Stories (60% India / 40% Global, [[CANDIDATE_ID]] Lock)
       Pass 2: Story-Locked Executive Synthesis (3 Macro Cross-Currents)
                                       │
                                       ▼
                  [ scripts/verify_briefing.js (Deterministic Gate) ]
          (Exact URL-Lock, Sponsor Exclusion, Depth Check, Numeric Claim Audit)
                                       │
          ┌────────────────────────────┼────────────────────────────┐
          ▼                            ▼                            ▼
[ Google Sheets ]             [ Notion Database ]         [ GitHub Pages Portal ]
Tab: Feed_Ledger              Executive Cards             Scoped `docs/` Bundle
(scripts/sync_destinations.js) (Idempotent Per-Date Dedup) (Cards + Slide-Out Reader)
```

---

## 🔍 The 2-Phase Analytical Framework

Every story published by the platform follows a two-phase newsroom & strategy structure:

### Phase A: Grounded News Context (285–370 words on rich full-text stories)
* **Inverted-Pyramid Lede (`<=35w`)**: Answers Who, What, When, Where, and quantitative scale.
* **Operational & Deal Mechanics**: Historical baseline, exact financials, volumes, timelines, and named executives.
* **Commercial Nuances**: Incumbent vs. challenger dynamics, channel/supply-chain friction, and regulatory context.

### Phase B: The 5-Dimensional Strategic Analytical Lens
1. **The Delta (What Changed)**: Quantitative shift, baseline vs. current state, deal multiples.
2. **The Mechanism (How It Changed)**: Underlying regulatory, algorithmic, pricing architecture, or operational driver.
3. **Strategic Impact**: Margins, industry consolidation, distributor ROIC (`Net Margin % x Inventory Turns`), competitive moats.
4. **Core Lesson**: Transferable strategic principle or mental model.
5. **Cross-Industry Lateral Transfer**: 2 specific, non-obvious operational applications in unrelated sectors.

---

## 🌐 Web Portal Features (`docs/` & root)

The live portal at [pereiraaaron26-lab.github.io/business-news-intelligence](https://pereiraaaron26-lab.github.io/business-news-intelligence/) uses a clean Paper & Ink editorial layout:

* **Edition Archive Switcher**: Switch seamlessly between the latest daily briefing and historical editions (`data/archive.json` + `data/briefings/YYYY-MM-DD.json`), with offline JS bundle fallback (`data/briefing_data.js`).
* **Verification & Region Telemetry**: Hero badge displaying deterministic verification status (`Verified · 12/12 URLs`), India/Global mix, and average narrative word count.
* **Executive Synthesis**: Collapsible top macro cross-currents derived strictly from the finalized stories.
* **Interactive Filtering & Search**:
  * 6-section vertical chips (`Marketing`, `Distribution & Sales`, `Product`, `Finance`, `Technology`, `Strategy & Ops`).
  * Region pills (`India` / `Global`) and dynamic signal selector (`MARKETING_PRICING`, `CHANNEL_SCM`, `MA_CAPITAL`, etc.).
  * Real-time full-text search across headlines, narratives, sources, and all 5-D lens fields.
* **Slide-Out Executive Reader**: Native `<dialog>` drawer with full 3-paragraph Phase A narrative, complete 5-D breakdown, Next/Previous story navigation, one-click Markdown copy, and direct verified source link.
* **Dark / Light Theme**: Respects system preference with persistent 2-state toggle.

---

## 🚀 Automated Cloud Pipeline & GitHub Pages

### 10:00 AM IST Daily Automation (`.github/workflows/daily_briefing.yml`)
* Runs daily at `30 4 * * *` (`10:00 AM IST`) and supports manual `workflow_dispatch` (`ingest_only`, `skip_sync`).
* Executes `node scripts/cloud_daily_intelligence.js`:
  1. Ingests live feeds from `config/sources.json`.
  2. Clusters stories and extracts JSON-LD/OpenGraph/full-text (`scripts/extract_articles.js`).
  3. Synthesizes grounded stories via Gemini (`Pass 1` + structural repair if needed + targeted shallow-story expansion + `Pass 2` Executive Synthesis).
  4. Audits the briefing with `scripts/verify_briefing.js` and logs telemetry to `workspace/iteration_log.md`.
  5. Compiles `data/`, `docs/data/`, and `web/data/` via `scripts/build_web_data.js`.
  6. Syncs idempotently to Google Sheets & Notion via `scripts/sync_destinations.js`.
  7. Commits updated briefings/data and deploys **only `docs/`** to GitHub Pages.

### Required & Optional GitHub Actions Secrets
* **Active**: `GEMINI_API_KEY`, `NOTION_TOKEN`, `SHEETS_WEBHOOK_URL`
* **Optional**: `MC_PRO_COOKIE` (enables authenticated Moneycontrol Pro full-text extraction in cloud CI runs)

### Static Pages Deployment (`.github/workflows/deploy.yml`)
* Deploys the scoped `docs/` directory on push to `main` / `master` or manual dispatch so internal `scripts/`, `config/`, and `workspace/` files are not exposed on GitHub Pages.

---

## ⚙️ Local Usage

Run the cloud pipeline locally (requires `GEMINI_API_KEY` for synthesis, or pass `--ingest-only` without it):

```bash
node scripts/cloud_daily_intelligence.js --ingest-only
node scripts/verify_briefing.js --strict
node scripts/build_web_data.js
node scripts/sync_destinations.js --dry-run
```

On Windows PowerShell, `scripts/run_daily_intelligence.ps1` provides the local orchestrator for feed fetching, Stage 2 extraction, verification, web build, and destination sync.

---

## 📊 Live Integrations & Endpoints

| Platform | Target ID / URL | Role |
| :--- | :--- | :--- |
| **Live Web Portal** | [GitHub Pages Portal](https://pereiraaaron26-lab.github.io/business-news-intelligence/) | Public daily archive & slide-out 5-D reader (`docs/`). |
| **Google Sheets** | Tab: `Feed_Ledger`<br>Webhook via `SHEETS_WEBHOOK_URL` | Central tabular ledger for metrics and 5-D analytical columns. |
| **Notion Database** | Database ID: `412c9631-ecc0-809c-968f-d9e6ebcaac04`<br>Page: [Daily Business Intelligence](https://app.notion.com/p/Daily-Business-Intelligence-412c9631ecc080d7966ecaeb72d3285f) | Executive reading dashboard with formatted cards and blocks. |
| **Local Markdown** | `workspace/briefings/briefing_YYYY-MM-DD.md` | Primary source-of-truth briefings. |

---

## 📂 Repository File Structure

```
.
├── .github/workflows/
│   ├── daily_briefing.yml          # 10 AM IST scheduled pipeline + Pages deploy
│   └── deploy.yml                  # Scoped docs/ Pages deployment on push
├── config/
│   └── sources.json                # 50+ Tier-1 India & Global sources + rules
├── data/                           # Compiled JSON/JS briefing datasets
├── docs/                           # Scoped static bundle deployed to GitHub Pages
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   └── data/
├── scripts/
│   ├── cloud_daily_intelligence.js # Unified Node.js cloud pipeline
│   ├── extract_articles.js         # Stage 2 clustering & SEO schema extraction
│   ├── verify_briefing.js          # Deterministic URL, sponsor & claim verifier
│   ├── build_web_data.js           # Markdown-to-JSON compiler & docs/web sync
│   ├── sync_destinations.js        # Idempotent Google Sheets & Notion publisher
│   ├── lib/schema_extractor.js     # Zero-dep JSON-LD / HTML article extractor
│   └── run_daily_intelligence.ps1  # Windows local pipeline orchestrator
├── web/                            # Mirrored static web portal copy
├── workspace/
│   ├── briefings/                  # Daily verified markdown briefings
│   ├── daily_inputs/               # Vetted feeds, extracted articles & verification JSON
│   └── iteration_log.md            # Calibration rules & automated telemetry
├── index.html                      # Root web portal entry point
├── app.js                          # Web portal client logic
└── styles.css                      # Paper & Ink Wabi-Sabi stylesheet
```
