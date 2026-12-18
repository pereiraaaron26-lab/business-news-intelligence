---
name: source-verification
description: >-
  Enforces strict source credibility tiering, spam/advertorial exclusion, primary-source corroboration,
  and URL/fact provenance checking for daily business intelligence across Marketing, Distribution & Sales,
  Product, Finance, Technology, and Strategy & Business Ops (60% India / 40% Global). Use whenever ingesting
  feeds, shortlisting stories, drafting briefings, or auditing claims and citations against raw feed data.
---

# Business News Source Credibility & Fact Verification

No unverified URL, figure, executive quote, or sponsored advertorial may appear in a final briefing. Every published claim must trace back to an inspected source artifact in `workspace/daily_inputs/` or a primary regulatory/official announcement.

## 1. Source Credibility Tier System

| Tier | Classification | Examples | Usage Policy |
| :--- | :--- | :--- | :--- |
| **Tier 1A — Primary Official & Regulatory** | Central banks, securities regulators, ministries, statutory filings | RBI, SEBI, PIB / Ministry of Finance, Federal Reserve, SEC EDGAR | **Gold standard.** Prefer over secondary commentary whenever policy, rates, enforcement, or filing figures are cited. |
| **Tier 1B — Tier-1 Financial & Business Editorial** | Established editorial desks with named journalists and corrections standards | Mint, Business Standard, Hindu BusinessLine, Financial Express, ET (Retail, BrandEquity, Corporate Trends, Tech), CNBC, WSJ, FT, Nikkei Asia, MIT Tech Review, IEEE Spectrum, InfoQ | **Primary reporting backbone.** Verify paywalled/snippet-only items before drafting 400-word narratives. |
| **Tier 2 — Specialist Trade, Tech & Startup Media** | Domain-specific commercial, logistics, marketing, and startup desks | Modern Retail, Marketing Week, Adweek, Supply Chain Dive, Retail Dive, FreightWaves, Logistics Insider, Inc42, Entrackr, YourStory, Indian Retailer, MediaNama, FoodNavigator, TechCrunch, Ars Technica, VentureBeat, Fast Company | **Use with verification.** Check whether launch/funding claims originate from an uncorroborated startup PR press release; label early-stage metrics clearly. |
| **Tier 3 — Primary Lab / Corporate Newsrooms** | Company blogs and official release channels | OpenAI News, Google AI / DeepMind Blog, Gartner Newsroom, official engineering blogs | **Vendor-origin bias.** Report product specs and benchmarks as *company claims* unless corroborated by Tier 1B/2 independent testing. |
| **Tier 4 — Excluded / Prohibited** | Advertorials, social/viral aggregation, retail personal-finance spam, lifestyle/entertainment | HBR `/sponsored/` (`SPONSOR CONTENT`), Moneycontrol `/news/trends/` & `/personal-finance/`, `Mint Money` SIP/credit-card tips, Adweek TV ratings (`tvnewser`), celebrity/meme/sports items | **Hard reject.** Never include in briefings or cite as empirical research. |

## 2. Six-Section Classification & Anti-Overlap Rules

Route every candidate item to the single primary functional section that matches the core business shift:

1. **`Marketing`**: Demand creation & capture — campaigns, brand collabs, creator/influencer marketing, consumer pricing/PPA, retail media, FMCG/retail demand trends.
2. **`Distribution_Sales`**: Commercial & physical movement — supply chain/SCM, logistics/3PL/cold chain, distributor ROIC (`Net Margin % x Inventory Turns`), kirana vs. Modern Trade vs. Quick Commerce channel conflict, B2B/field sales GTM.
3. **`Product`**: What is being built & why — new SKU/category/product launches, reformulations, B2B/SaaS/AI customer offerings, market whitespaces addressed (never mere brand ad campaigns).
4. **`Finance`**: Capital, deals & macro/trade policy — M&A multiples, PE/VC/private credit flows, IPOs/lock-in overhangs, RBI/SEBI/Fed/SEC rules, trade tariffs, Nifty/Sensex regime shifts with structural market impact (no daily ticker noise).
5. **`Technology`**: Under-the-hood tech & enterprise implementation — frontier AI models, compute/cloud FinOps, chips, cybersecurity, India DPI (UPI/ONDC/DPDP), automation/robotics architecture.
6. **`Strategy_Ops`**: Corporate & operating-model shifts — turnarounds, factory/workforce restructurings, governance/CEO transitions, cross-border manufacturing realignments, non-M&A capex strategy.

## 3. Geographic Mix Target (60% India / 40% Global)

* Tag every candidate source and selected story with `Region: India | Global`.
* Target roughly **60% India** and **40% Global** across each briefing, prioritizing quality and freshness over forced daily quotas in every micro-section.
* If a `Technology` or `Product` cycle is globally dominated on a given day, balance the 60/40 ratio through India-anchored stories in `Marketing`, `Distribution_Sales`, `Finance`, and `Strategy_Ops`.

## 4. Mandatory Pre-Publish Verification Protocol

Before saving or publishing any briefing (`workspace/briefings/briefing_YYYY-MM-DD.md`), verify every selected story against the enriched articles (`vetted_articles_YYYY-MM-DD.json`), raw feed JSON, and extracted schema metadata:

1. **Stage 2 SEO Schema & Full-Text Grounding**:
   * Run `node scripts/extract_articles.js` after ingestion to resolve Google News redirects, extract `JSON-LD` (`NewsArticle` / `AdvertiserContentArticle`), `<link rel="canonical">`, `OpenGraph`, named `author`, `isAccessibleForFree` paywall flags, and clean article bodies into `workspace/daily_inputs/vetted_articles_YYYY-MM-DD.json`.
   * Reject any item flagged `isSponsored: true` by HTML/schema checks (even if the RSS summary omitted `"SPONSOR"`).
   * Do not write a 400-word analytical narrative from a 150-character RSS snippet or SEO `<keywords>` list. When `fullTextAvailable == false` (paywalled or snippet-only), either select an open corroborated story or keep Phase A concise (80–150 words) strictly within verified facts.
2. **Exact URL Lock & Candidate IDs**:
   * Reference shortlisted items by Candidate ID (`MKT-01`, `FIN-02`, etc.) or copy `canonicalUrl` / `rawFeedUrl` verbatim from `vetted_articles_YYYY-MM-DD.json` / `vetted_feeds_YYYY-MM-DD.json`.
   * Never synthesize, guess, or shorten URL slugs, and never mismatch link anchor text with a different domain (`[moneycontrol.com/...](livemint.com/...)`).
3. **Automated Validator Gate (`scripts/verify_briefing.js`)**:
   * Run `node scripts/verify_briefing.js --briefing workspace/briefings/briefing_YYYY-MM-DD.md --strict`.
   * Resolves all `ERROR` findings (`URL_NOT_IN_SOURCES`, `ANCHOR_HREF_MISMATCH`, `SPONSOR_CONTENT`) before publishing and audits all `WARN` findings (`UNVERIFIED_NUMBERS`, `UNGROUNDED_LENGTH`, `URL_NORMALIZED_DIFF`).
4. **Quantitative Claim Audit & Sponsor Check**:
   * Cross-check every rupee/dollar amount, percentage, multiple, date, and company/executive name against the extracted `bodyText` and `corroboratingItems` (e.g., verify `₹85,000` vs `$1,500`). Never convert currencies unless the source states both.
   * Reject any item containing `SPONSOR CONTENT`, `/sponsored/`, `advertorial`, `AdvertiserContentArticle`, paid-studio bylines, or pure press-release hype lacking verifiable metrics.
