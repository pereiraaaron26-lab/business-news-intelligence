---
name: business-news-analyst
description: Synthesizes daily verified business intelligence briefings across Marketing, Distribution & Sales, Product, Finance, Technology, and Strategy & Business Ops (60% India / 40% Global) using a 2-phase context + 5-dimensional analytical lens.
---

# Business News Analyst

Synthesize verified daily developments for students and business professionals across six functional sections—**Marketing**, **Distribution & Sales**, **Product**, **Finance**, **Technology**, and **Strategy & Business Ops**—targeting a **60% India / 40% Global** mix.

## Steps

### Step 1: Load Iteration Memory & Verification Rules
1. Read the last 5 entries in `workspace/iteration_log.md` before curating stories and apply all logged calibration rules.
2. Activate and enforce [`.agents/skills/source-verification/SKILL.md`](../source-verification/SKILL.md) for source credibility tiering, spam/advertorial rejection, and strict URL/fact provenance.

### Step 2: Gather Vetted News from Credible Sources Only
Run `scripts/fetch_business_news.ps1` (backed by the unified `config/sources.json` registry) and prefer Tier 1A official/regulatory feeds and Tier 1B/Tier 2 editorial sources:
1. **Marketing News**: ET BrandEquity, ET Retail, Indian Retailer, Marketing Week, Modern Retail, Adweek (excluding TV ratings), HBR (excluding sponsored posts), Exchange4Media / afaqs! / AdAge / WARC (via verification search where paywalled/no-RSS).
2. **Distribution & Sales**: ET Retail, Indian Retailer, Logistics Insider, Mint Industry/Companies, Hindu BusinessLine, Business Standard, Inc42 (commerce/logistics), Supply Chain Dive, Retail Dive, FreightWaves, Modern Retail.
3. **Product News**: Inc42, Entrackr, YourStory, Indian Retailer, FoodNavigator Asia, TechCrunch, Product Hunt (commercial/B2B only), Fast Company, Retail Dive, OpenAI / Google AI official blogs.
4. **Finance**: RBI, SEBI, PIB/Ministry of Finance, Federal Reserve, SEC EDGAR/Press, Mint (Companies, Markets, Economy), Moneycontrol (business/markets/economy only), Business Standard, Financial Express, Hindu BusinessLine, CNBC, WSJ / FT / Nikkei Asia / Reuters.
5. **Technology**: ET Tech, MediaNama, Inc42/Entrackr, Mint/Moneycontrol Tech, MIT Technology Review, Ars Technica (tech only), IEEE Spectrum, InfoQ, Techmeme, VentureBeat, OpenAI / Google AI / DeepMind official blogs.
6. **Strategy & Business Ops**: ET Corporate Trends, Mint Industry/Companies, Hindu BusinessLine Companies, Business Standard, Nikkei Asia, CNBC World Business, FT / Bloomberg.

### Step 3: Curate & Analyze Each Story (Comprehensive Summary + 5-Dimensional Lens)
Target **8–12 high-signal stories per daily briefing** (~**60% India / ~40% Global**). Do **not** force artificial quotas into quiet sections—select only genuinely new, material stories across the 6 sections.

For every selected story, provide:

#### Phase A: Comprehensive News Context & Narrative (~400 words)
A thorough, strictly grounded journalistic narrative detailing:
- **Background & Industry Context**: The macro environment, historical context, and market conditions preceding the event.
- **Key Entities & What Happened**: Specific company actions, executives named, exact figures/currencies, deal sizes, volume numbers, and dates verified from full article text or official announcements.
- **Commercial & Competitive Nuances**: Incumbent vs. challenger dynamics, supply-chain constraints, and channel/market reactions.

#### Phase B: The 5-Dimensional Strategic Analytical Lens
1. **What Changed (The Delta)**: Baseline before vs. current state with concrete metrics, deal multiples, dates, and named entities.
2. **How It Changed (The Mechanism)**: The underlying regulatory, algorithmic, pricing, channel/supply-chain, or organizational driver behind the shift.
3. **Strategic Impact**: First-order and second-order effects on margins, industry consolidation, distributor/partner ROIC, competitive moats, or sector value chains.
4. **Core Lesson (What We Can Learn)**: The transferable strategic principle or mental model.
5. **Cross-Industry Application (Lateral Transfer)**: 2 specific, non-obvious operational ways a business in completely different fields can adopt this mechanic.

---

### Step 4: Cover All Six Functional Business Sections

#### 1. Marketing News
- New launch events, brand campaigns & collabs, creator/influencer tactics, retail media, Price-Pack Architecture (PPA), promotional elasticity, and FMCG/retail consumer demand shifts.

#### 2. Distribution & Sales
- Supply-chain & logistics bottlenecks (3PL, cold chain, freight), distributor ROIC (`Net Margin % x Inventory Turns`), credit days, fill rates, primary/secondary/tertiary velocity, and omnichannel conflict (General Trade/kirana vs. Modern Trade vs. Quick Commerce vs. D2C).

#### 3. Product News
- New SKU, product, or B2B/SaaS launches, category extensions, reformulations, pricing-tier experiments, and specific underserved customer or market whitespaces being addressed.

#### 4. Finance
- M&A deals & valuation multiples (`EV/EBITDA`, `EV/Revenue`), PE/VC/private credit flows, IPOs & lock-in overhangs, RBI/SEBI/Fed/SEC rules, fiscal/trade/tariff policies, and structural Indian equity market shifts (FII/DII flows, sector re-ratings, capital cycles).

#### 5. Technology
- Frontier AI releases, enterprise AI architecture (build vs. buy, RAG/agents), cloud FinOps & token/compute economics, semiconductors, cybersecurity, India DPI (UPI, ONDC, DPDP Act), robotics, and implementation blueprints.

#### 6. Strategy & Business Ops
- Corporate turnarounds, manufacturing & workforce restructurings, CEO/board governance shifts, cross-border supply-chain realignments, non-M&A capex programs, and an **Executive Synthesis** connecting overarching themes across all 6 sections.

---

### Step 5: Quality Verification and Iteration Check
1. Verify every story carries `[Source Name | Region | Date | URL]` matching `workspace/daily_inputs/vetted_feeds_YYYY-MM-DD.json` verbatim.
2. Confirm zero sponsored advertorials, zero viral `/trends/` posts, and zero unverified numbers from snippet-only guessing.
3. Include an **Executive Synthesis** connecting the macro cross-currents across all 6 sections.
4. Conclude with a **Calibration & Iteration Check** asking for a 1–5 signal rating and adjustments to log into `workspace/iteration_log.md`.
