/**
 * Cloud Daily Intelligence Pipeline (Unified 6-Section, Grounded Edition)
 * Zero external npm dependencies (Node 18+/20+ native fetch).
 *
 * Execution Flow:
 * 1. Loads unified source registry (config/sources.json — 53 verified endpoints across
 *    Marketing, Distribution_Sales, Product, Finance, Technology, Strategy_Ops).
 * 2. Ingests RSS, Atom, Google News RSS (with 429 pacing/retry), and Moneycontrol XML sitemap.
 *    Enforces credibility tiering, sponsor/noise exclusion, and 2x-title-weighted routing.
 *    Saves workspace/daily_inputs/vetted_feeds_YYYY-MM-DD.json.
 * 3. Runs Stage 2 Technical SEO Schema & Full-Text Extraction (JSON-LD NewsArticle,
 *    <link rel="canonical">, OpenGraph, sponsor/paywall detection, multi-source clustering).
 *    Saves workspace/daily_inputs/vetted_articles_YYYY-MM-DD.json & .md.
 * 4. Reads workspace/iteration_log.md calibration rules and synthesizes via Gemini API
 *    using short Candidate IDs ([[MKT-01]]) mapped to verified canonical URLs post-generation.
 * 5. Validates the briefing deterministically via scripts/verify_briefing.js before saving.
 * 6. Compiles web assets via scripts/build_web_data.js (when GEMINI_API_KEY ran cleanly).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { decodeHtmlEntities, stripTagsAndClean, normalizeCanonicalUrl, countWords } = require('./lib/schema_extractor');
const {
  clusterFeedItems,
  shortlistCandidates,
  enrichShortlist,
  enrichWithBackfill,
  buildStats,
  formatMarkdownReport
} = require('./extract_articles');
const { verifyBriefingMarkdown, parseBriefingStories } = require('./verify_briefing');
const { syncDestinations } = require('./sync_destinations');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config', 'sources.json');
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
const HOURS_LOOKBACK = Number(process.env.HOURS_LOOKBACK || 48);
const PER_SECTION_SHORTLIST = Number(process.env.PER_SECTION_SHORTLIST || 5);
const SKIP_EXTRACT = process.argv.includes('--skip-extract');
const INGEST_ONLY = process.argv.includes('--ingest-only');
const SKIP_SYNC = process.argv.includes('--skip-sync');
const REUSE_INPUTS = process.argv.includes('--reuse-inputs');

const BRIEFING_TIMEZONE = process.env.BRIEFING_TIMEZONE || 'Asia/Kolkata';
const today = new Date();
const dateStamp = new Intl.DateTimeFormat('en-CA', {
  timeZone: BRIEFING_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
}).format(today);
const formattedDate = new Intl.DateTimeFormat('en-US', {
  timeZone: BRIEFING_TIMEZONE,
  month: 'long',
  day: 'numeric',
  year: 'numeric'
}).format(today);
const cutoffMs = Date.now() - HOURS_LOOKBACK * 60 * 60 * 1000;

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function compileRegex(rawPattern, globalFlag = false) {
  if (!rawPattern) return null;
  let flags = globalFlag ? 'g' : '';
  let pattern = String(rawPattern);
  if (pattern.startsWith('(?i)')) {
    pattern = pattern.slice(4);
    flags += 'i';
  }
  return new RegExp(pattern, flags);
}

function extractTag(xmlBlock, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xmlBlock.match(re);
  if (!m) return '';
  return stripTagsAndClean(m[1]);
}

function extractRawTag(xmlBlock, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = xmlBlock.match(re);
  return m ? decodeHtmlEntities(m[1]).trim() : '';
}

function extractLink(itemXml, baseUrl) {
  // Atom <link href="..."/> or RSS <link>...</link>
  const atomMatch = itemXml.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  let link = atomMatch ? decodeHtmlEntities(atomMatch[1]).trim() : extractRawTag(itemXml, 'link');
  link = link.replace(/<[^>]+>/g, '').trim();
  if (link.startsWith('/')) {
    try {
      const u = new URL(baseUrl);
      link = `${u.protocol}//${u.host}${link}`;
    } catch { /* ignore */ }
  }
  return link;
}

function parseDateMs(rawDate) {
  if (!rawDate) return Date.now();
  const ms = Date.parse(rawDate);
  return Number.isFinite(ms) ? ms : Date.now();
}

function formatUtcTimestamp(ms) {
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

async function fetchXmlWithRetry(url, customHeaders = {}, maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': BROWSER_UA,
          'Accept': 'application/rss+xml, application/xml, text/xml, application/atom+xml, */*',
          ...customHeaders
        }
      });
      clearTimeout(timer);
      if (res.status === 429 && attempt < maxAttempts) {
        await sleep(5000 * attempt);
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      clearTimeout(timer);
      if (attempt >= maxAttempts) throw err;
      await sleep(1500);
    }
  }
  throw new Error('Exhausted retries');
}

function compileRules(config) {
  const ex = {
    url: compileRegex(config.exclusion_rules.url_block_regex),
    title: compileRegex(config.exclusion_rules.title_block_regex),
    summary: compileRegex(config.exclusion_rules.summary_block_regex)
  };
  const classRules = {};
  for (const [k, v] of Object.entries(config.classification_rules || {})) {
    classRules[k] = compileRegex(v, true);
  }
  const signalRules = {};
  for (const [k, v] of Object.entries(config.signals || {})) {
    signalRules[k] = compileRegex(v);
  }
  return { ex, classRules, signalRules };
}

function isExcluded(rules, url, title, summary) {
  if (rules.ex.url && rules.ex.url.test(url)) return true;
  if (rules.ex.title && rules.ex.title.test(title)) return true;
  if (rules.ex.summary && rules.ex.summary.test(summary)) return true;
  return false;
}

function resolveSection(rules, title, body, url, defaultSection, allowReclass) {
  if (!allowReclass) return defaultSection;
  if (/moneycontrol\.com\/(news\/technology|artificial-intelligence)\//i.test(url)) return 'Technology';
  if (/moneycontrol\.com\/news\/business\/(markets|economy)\//i.test(url)) return 'Finance';

  let bestSection = defaultSection;
  let bestScore = 0;
  for (const [secKey, re] of Object.entries(rules.classRules)) {
    if (!re) continue;
    const titleHits = (String(title).match(re) || []).length;
    const bodyHits = (String(body).match(re) || []).length;
    let score = titleHits * 2.5 + bodyHits;
    if (secKey === defaultSection && score > 0) score += 0.5;
    if (score > bestScore) {
      bestScore = score;
      bestSection = secKey;
    }
  }
  return bestSection;
}

function getSignals(rules, text, extras = []) {
  const tags = new Set(extras.filter(Boolean));
  for (const [k, re] of Object.entries(rules.signalRules)) {
    if (re && re.test(text)) tags.add(`[${k}]`);
  }
  return Array.from(tags);
}

async function ingestAllFeeds(config) {
  const rules = compileRules(config);
  const collected = [];
  let excludedCount = 0;
  const mcHeaders = process.env.MC_PRO_COOKIE ? { Cookie: process.env.MC_PRO_COOKIE } : {};

  for (const feed of config.feeds) {
    if (!feed.enabled) continue;
    const maxItems = Number(feed.max_items || 15);
    console.log(`Fetching [${feed.region} | ${feed.credibility_tier} | ${feed.default_section}] - ${feed.name}...`);

    try {
      if (feed.type === 'google_news_rss') await sleep(2000);

      if (feed.type === 'sitemap') {
        const urls = [feed.url, feed.fallback_url].filter(Boolean);
        let xml = '';
        for (const sUrl of urls) {
          try {
            xml = await fetchXmlWithRetry(sUrl, mcHeaders);
            if (xml.includes('<url>')) break;
          } catch (err) {
            console.warn(`  [Warning] Sitemap ${sUrl}: ${err.message}`);
          }
        }
        const urlBlocks = xml.match(/<url\b[\s\S]*?<\/url>/gi) || [];
        let processed = 0;
        for (const block of urlBlocks) {
          if (processed >= maxItems) break;
          const loc = extractRawTag(block, 'loc');
          if (!/\/(news\/(business|economy|companies|markets|technology)|artificial-intelligence)\//i.test(loc) && !/pro-top-stories/i.test(loc)) {
            excludedCount++;
            continue;
          }
          processed++;
          const title = extractTag(block, 'news:title') || extractTag(block, 'title');
          const pubRaw = extractRawTag(block, 'news:publication_date') || extractRawTag(block, 'lastmod');
          const keywords = extractTag(block, 'news:keywords');
          const pubMs = parseDateMs(pubRaw);
          if (!title || pubMs < cutoffMs) continue;

          const summary = keywords ? `Keywords: ${keywords}` : 'Moneycontrol Verified Dispatch';
          if (isExcluded(rules, loc, title, summary)) {
            excludedCount++;
            continue;
          }

          const combined = `${title} ${keywords} ${loc}`;
          const category = resolveSection(rules, title, `${keywords} ${loc}`, loc, feed.default_section, Boolean(feed.allow_reclassification));
          const extras = ['[MONEYCONTROL]'];
          // Fixed [MC-PRO] detection (no substring match on "promotions")
          if (/(pro-top-stories|moneycontrol-pro|\/pro\/)/i.test(loc) || /\b(mc pro|moneycontrol pro)\b/i.test(keywords)) {
            extras.push('[MC-PRO]');
          }
          const tags = getSignals(rules, combined, extras);
          collected.push({
            Category: category,
            Region: feed.region,
            CredibilityTier: feed.credibility_tier,
            Paywalled: Boolean(feed.paywalled),
            DiscoveryChannel: 'sitemap',
            Source: feed.name,
            SignalCount: tags.length,
            SignalTag: tags.join(' '),
            Title: title,
            Url: loc.trim(),
            PublishedAt: formatUtcTimestamp(pubMs),
            Summary: summary
          });
        }
      } else {
        let activeUrl = feed.url;
        let usedFallback = false;
        let xml = '';
        try {
          xml = await fetchXmlWithRetry(activeUrl);
        } catch (err) {
          if (feed.fallback_url) {
            activeUrl = feed.fallback_url;
            usedFallback = true;
            if (/news\.google\.com/i.test(activeUrl)) await sleep(2000);
            xml = await fetchXmlWithRetry(activeUrl);
          } else {
            throw err;
          }
        }

        const isGNews = feed.type === 'google_news_rss' || /news\.google\.com/i.test(activeUrl);
        const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];

        for (const block of blocks.slice(0, maxItems)) {
          let title = extractTag(block, 'title');
          if (!title) continue;
          const link = extractLink(block, activeUrl);

          let effectiveSource = feed.name;
          let itemPaywalled = Boolean(feed.paywalled);
          if (isGNews) {
            const gPub = extractTag(block, 'source');
            if (gPub) {
              if (feed.use_publisher_as_source) effectiveSource = gPub;
              if (/(Bloomberg|Nikkei|Financial Times|WSJ|Wall Street Journal)/i.test(gPub)) itemPaywalled = true;
              const esc = gPub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              title = title.replace(new RegExp(`\\s+-\\s+${esc}$`), '').trim();
            }
          }

          const pubRaw = extractRawTag(block, 'pubDate') || extractRawTag(block, 'published') || extractRawTag(block, 'updated');
          const pubMs = parseDateMs(pubRaw);
          if (pubMs < cutoffMs) continue;

          let desc = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
          if (desc.length > 450) desc = desc.slice(0, 447) + '...';

          if (isExcluded(rules, link, title, desc)) {
            excludedCount++;
            continue;
          }

          const category = resolveSection(rules, title, desc, link, feed.default_section, Boolean(feed.allow_reclassification));
          const extras = [];
          if (feed.credibility_tier === 'Tier1_Official') extras.push('[OFFICIAL]');
          if (itemPaywalled) extras.push('[PAYWALLED]');
          const tags = getSignals(rules, `${title} ${desc}`, extras);

          collected.push({
            Category: category,
            Region: feed.region,
            CredibilityTier: feed.credibility_tier,
            Paywalled: itemPaywalled,
            DiscoveryChannel: usedFallback ? 'google_news_rss_fallback' : feed.type,
            Source: effectiveSource,
            SignalCount: tags.length,
            SignalTag: tags.join(' '),
            Title: title,
            Url: link.trim(),
            PublishedAt: formatUtcTimestamp(pubMs),
            Summary: desc
          });
        }
      }
    } catch (err) {
      console.warn(`  [Warning] Skipped ${feed.name}: ${err.message}`);
    }
  }

  // Deduplicate by exact URL and normalized title
  const seenUrls = new Set();
  const seenTitles = new Set();
  const unique = [];
  for (const it of collected) {
    const uKey = it.Url.toLowerCase();
    const tKey = it.Title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (uKey && seenUrls.has(uKey)) continue;
    if (tKey && seenTitles.has(tKey)) continue;
    if (uKey) seenUrls.add(uKey);
    if (tKey) seenTitles.add(tKey);
    unique.push(it);
  }

  return { items: unique, excludedCount };
}

function readIterationRules() {
  const logPath = path.join(ROOT_DIR, 'workspace', 'iteration_log.md');
  if (!fs.existsSync(logPath)) return 'Standard 6-section calibration (60% India / 40% Global).';
  const content = fs.readFileSync(logPath, 'utf-8').trim();
  const pinnedMatch = content.match(/##\s+Pinned Calibration Rules[\s\S]*?(?=\r?\n##\s+Run Date:|$)/i);
  const pinned = pinnedMatch ? pinnedMatch[0].trim() : '';
  const runSections = content.split(/\r?\n(?=##\s+Run Date:)/).filter(s => /^##\s+Run Date:/i.test(s.trim()));
  const recentRuns = runSections.slice(-4).join('\n\n');
  return [pinned, recentRuns].filter(Boolean).join('\n\n').slice(0, 2400);
}

function buildAutoAdjustments(report) {
  const adjustments = [];
  const avgFull = report.depthMetrics?.averageFullTextWordCount || 0;
  const shallow = report.depthMetrics?.shallowNarrativeCount || 0;
  const globalPct = report.regionMix?.GlobalPct ?? 0;

  if (shallow > 0 || avgFull < 275) {
    adjustments.push(`Expand rich full-text Phase A narratives toward 285-350w across 3 paragraphs (last avg ${avgFull}w, ${shallow} shallow).`);
  }
  if (globalPct < 35) {
    adjustments.push(`Increase Global story share toward 40% (5 of 12 stories; last Global=${globalPct}%).`);
  } else if (globalPct > 48) {
    adjustments.push(`Increase India story share toward 60% (7 of 12 stories; last Global=${globalPct}%).`);
  }
  if (report.warningCount > 0 && shallow === 0 && globalPct >= 35 && globalPct <= 48) {
    adjustments.push(`Resolve remaining ${report.warningCount} verification warning(s): ${report.warnings.slice(0, 2).join('; ')}`);
  }
  if (adjustments.length === 0) {
    adjustments.push('Maintain 7 India / 5 Global mix, 3-paragraph Phase A newsroom structure, and zero unverified claims.');
  }
  return adjustments;
}

function appendIterationTelemetry(runDate, report, meta = {}) {
  const logPath = path.join(ROOT_DIR, 'workspace', 'iteration_log.md');
  let content = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf-8')
    : '# Business News Analyst - Persistent Iteration Log\n';

  // Preserve any existing human Signal Rating if re-running on the same date
  const sectionRegex = new RegExp(`##\\s+Run Date:\\s+${runDate}[^\\r\\n]*[\\s\\S]*?(?=\\r?\\n##\\s+Run Date:|$)`, 'i');
  const existingMatch = content.match(sectionRegex);
  let signalRating = 'Pending human review (1-5)';
  if (existingMatch) {
    const ratingLine = existingMatch[0].match(/-\s+\*\*Signal Rating\*\*:\s*([^\r\n]+)/i);
    if (ratingLine && !/pending/i.test(ratingLine[1])) {
      signalRating = ratingLine[1].trim();
    }
  }

  const adjustments = buildAutoAdjustments(report);
  const block = [
    `## Run Date: ${runDate} (Automated Telemetry)`,
    `- **Model**: ${meta.modelUsed || GEMINI_MODEL}`,
    `- **Verification**: ${report.passed ? 'PASS' : 'FAIL'} (errors=${report.errorCount}, warnings=${report.warningCount}, exactUrls=${report.exactUrlMatches}/${report.totalStories})`,
    `- **Narrative Depth**: Avg ${report.depthMetrics?.averageNarrativeWordCount || 0}w | Full-Text Avg ${report.depthMetrics?.averageFullTextWordCount || 0}w (${report.depthMetrics?.shallowNarrativeCount || 0} shallow)`,
    `- **Region Mix**: India ${report.regionMix?.India || 0} (${report.regionMix?.IndiaPct || 0}%) / Global ${report.regionMix?.Global || 0} (${report.regionMix?.GlobalPct || 0}%)`,
    `- **Signal Rating**: ${signalRating}`,
    `- **Auto-Adjustments for Next Run**:`,
    ...adjustments.map((adj, idx) => `  ${idx + 1}. ${adj}`)
  ].join('\n');

  if (existingMatch) {
    content = content.replace(sectionRegex, block);
  } else {
    content = `${content.trimEnd()}\n\n${block}\n`;
  }

  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, content, 'utf-8');
  return logPath;
}

function buildCandidatePack(articlesPayload) {
  return articlesPayload.articles.map(a => ({
    id: a.candidateId,
    section: a.category,
    region: a.region,
    feedRegion: a.feedRegion || a.region,
    source: a.source,
    credibilityTier: a.credibilityTier,
    date: (a.datePublished || a.publishedAt || dateStamp).slice(0, 10),
    author: a.author,
    schemaType: a.schemaType,
    isPaywalled: a.isPaywalled,
    fullTextAvailable: a.fullTextAvailable,
    extractedWordCount: a.extractedWordCount,
    corroboratingSources: a.corroboratingSources,
    title: a.title,
    summary: a.description,
    articleBody: a.fullTextAvailable ? a.bodyText.slice(0, 6500) : ''
  }));
}

const EDITORIAL_STYLE_RUBRIC = `NEWSROOM STYLE & ANTI-SLOP RULES (MANDATORY):
- **Inverted-Pyramid Lede**: Open Paragraph 1 with a crisp <=35-word lede answering Who, What, When, Where, and quantitative scale.
- **3-Paragraph Phase A Structure (285–370 words total when fullTextAvailable is true and extractedWordCount >= 350)**:
  - *Paragraph 1 — Lede & Core Action (95–120 words)*: Inverted-pyramid lede + named companies, executives, exact deal/metric figures, and dates.
  - *Paragraph 2 — Baseline, Historical Context & Operational Mechanics (100–130 words)*: Preceding market baseline, deal/pricing/regulatory details, timelines, and named products/facilities extracted from articleBody.
  - *Paragraph 3 — Commercial Nuance, Constraints & Competitive Reaction (90–120 words)*: Competitor metrics, channel/supply-chain friction, investor/regulatory outlook, and corroborating context from articleBody or corroboratingSources.
- **Newsroom Style**: Write in active voice with concrete nouns/verbs, numerals for money and percentages, and "said" / "told <Outlet>" for attribution (never "stated", "noted", "emphasized", "underscored"). Never compress Phase A into short 2-sentence paragraphs—unpack the specific facts from articleBody.
- **Banned AI-Slop Words & Patterns (apply in BOTH Phase A and Phase B)**: NEVER use "delve", "landscape", "leverage", "leveraged", "leveraging", "robust", "comprehensive", "cutting-edge", "holistic", "synergy", "paradigm", "ecosystem", "transformative", "empower", "significantly", "aggressively", "massive", "game-changer", "It's not about X, it's about Y", "In today's...", "The reality is...", reflexive 3-item lists, or excessive em-dashes.`;

function buildGeminiPrompt(articlesPayload, iterationRules) {
  const candidatePack = buildCandidatePack(articlesPayload);
  const indiaAvail = candidatePack.filter(c => c.region === 'India').length;
  const globalAvail = candidatePack.filter(c => c.region === 'Global').length;

  return `You are the Lead Business News Intelligence Analyst writing for students and working professionals.
Date: ${formattedDate} (${dateStamp})

Calibration Notes from iteration_log.md:
${iterationRules}

STRICT GROUNDING, REGION MIX & QUOTA RULES (MANDATORY):
1. **EXACT STORY QUOTA & 60/40 REGION MIX**:
   - Select **10 to 12 genuinely material, non-duplicate stories TOTAL across Sections 1-6** (2 stories per section where candidates are strong).
   - **Region Balance (CRITICAL)**: Target **7 India + 5 Global** stories (out of 12) using each candidate's \`region\` field (available pool: ${indiaAvail} India, ${globalAvail} Global). Include at least 1 \`region: "Global"\` story in at least 4 of the 6 sections. Never default to selecting only \`-01\` and \`-02\` if doing so crowds out Global coverage.
2. **NO INVENTED URLs**: On the source line for EVERY story, output ONLY the exact double-bracket token \`[[CANDIDATE_ID]]\` after the colon:
   \`* **[Source | Region | Date | URL]**: [[MKT-01]]\`
   Do NOT write single brackets \`[MKT-01]\` and do NOT write raw \`https://\` URLs. Our pipeline replaces \`[[CANDIDATE_ID]]\` deterministically from disk.
3. **STRICT FACT & DEPTH GROUNDING**:
   - Every rupee/dollar figure, percentage, executive name, company action, and date MUST come verbatim from \`summary\`, \`articleBody\`, or \`corroboratingSources\`.
   - Never convert currencies unless the article explicitly states both currencies. Never invent unstated multiples, percentages, or company names.
   - If \`fullTextAvailable\` is \`true\` and \`extractedWordCount >= 350\`, write **285–370 words** in Phase A across **3 distinct paragraphs** (~95–125 words per paragraph) grounded strictly in \`articleBody\`. CRITICAL: stories under 250 words fail our automated depth check.
   - If \`fullTextAvailable\` is \`true\` and \`extractedWordCount < 350\`, write **180–280 words** using all verified facts without padding or guessing.
   - If \`fullTextAvailable\` is \`false\` (paywalled or snippet-only), keep Phase A concise (**80–150 words**) using ONLY verified facts from \`summary\` / \`title\`, and explicitly note limited full-text visibility.
4. For \`Tier3_Primary_Vendor\` items (OpenAI, Google AI, Anthropic), frame metrics explicitly as *company-reported claims* unless corroborated.

${EDITORIAL_STYLE_RUBRIC}

Required Output Scope (Sections 1–6 ONLY — Executive Synthesis is generated in a second pass from your finalized stories):
Start with one line:
**Calibration Rules Applied**: <1 concise sentence summarizing which iteration_log.md rules and 60/40 targets were applied>

Then output ONLY these 6 sections:
## 1. Marketing News
## 2. Distribution & Sales
## 3. Product News
## 4. Finance
## 5. Technology
## 6. Strategy & Business Ops

For EVERY story inside its section use this exact heading format:
### Story N: <Clear Analytical Headline>
* **[Source | Region | Date | URL]**: [[CANDIDATE_ID]]

#### Comprehensive News Context & Narrative
<3 substantive paragraphs totaling 285-370 words (95-130 words per paragraph) when fullTextAvailable is true and extractedWordCount >= 350; do not stop at ~200 words when full articleBody facts are available>

#### The 5-Dimensional Strategic Analytical Lens
(Keep these EXACT 5 numbered bold headers verbatim; weave Commercial Plumbing, Gross-to-Net Waterfall, Distributor ROIC, Omnichannel Conflict, and Margin Defenses into the content rather than renaming the 5 numbered headers.)
1. **What Changed (The Delta)**: <Quantitative before/after strictly from source>
2. **How It Changed (The Mechanism)**: <Pricing, regulatory, supply-chain, or operational driver>
3. **Strategic Impact**: <Margins, ROIC, channel conflict, competitive moats>
4. **Core Lesson (What We Can Learn)**: <Transferable strategic principle>
5. **Cross-Industry Application (Lateral Transfer)**:
   - *<Sector 1>*: <Concise, non-obvious operational transfer>
   - *<Sector 2>*: <Concise, non-obvious operational transfer>

VERIFIED CANDIDATE PACK:
${JSON.stringify(candidatePack, null, 2)}
`;
}

function buildRepairPrompt(currentMarkdown, report, articlesPayload, iterationRules) {
  const candidatePack = buildCandidatePack(articlesPayload);
  const shallowList = report.stories
    .filter(s => s.findings.some(f => f.startsWith('[SHALLOW_NARRATIVE]')))
    .map(s => `- Story ${s.index} (${s.headline}): currently ${s.narrativeWordCount}w -> expand to 280-400w in 3 paragraphs from articleBody.`)
    .join('\n');

  return `You are revising a draft 6-section business intelligence briefing to fix specific verification and calibration gaps.

Calibration Notes:
${iterationRules}

ISSUES TO FIX IN THIS REVISION:
- Current Errors (${report.errorCount}): ${report.errors.join(' | ') || 'None'}
- Current Warnings (${report.warningCount}): ${report.warnings.join(' | ') || 'None'}
- Region Mix Currently: India ${report.regionMix.India} (${report.regionMix.IndiaPct}%) / Global ${report.regionMix.Global} (${report.regionMix.GlobalPct}%). Target: 7 India / 5 Global (at least 4 Global stories across Sections 1-6).
- Average Full-Text Narrative: ${report.depthMetrics.averageFullTextWordCount}w (target: 280-400w across 3 paragraphs).
${shallowList ? `Shallow Stories:\n${shallowList}` : ''}

RULES:
1. Keep the EXACT Markdown headers for every story:
   \`## N. <Section>\`
   \`### Story N: <Headline>\`
   \`* **[Source | Region | Date | URL]**: [[CANDIDATE_ID]]\`
   \`#### Comprehensive News Context & Narrative\`
   \`#### The 5-Dimensional Strategic Analytical Lens\`
2. On the source line of EVERY story, output ONLY \`[[CANDIDATE_ID]]\` after the colon (NEVER raw URLs).
3. Expand every shallow full-text Phase A narrative to 285–370 words across 3 substantive paragraphs using ONLY verified facts from \`articleBody\`.
4. Ensure 7 India and 5 Global stories overall across Sections 1-6.
5. Follow the Newsroom Style & Anti-Slop rules (no banned words like landscape, comprehensive, leverage, leveraged, robust, ecosystem, massive, aggressively, significantly).
6. Keep the EXACT 5-Dimensional Lens numbered headers: \`1. **What Changed (The Delta)**:\`, \`2. **How It Changed (The Mechanism)**:\`, \`3. **Strategic Impact**:\`, \`4. **Core Lesson (What We Can Learn)**:\`, \`5. **Cross-Industry Application (Lateral Transfer)**:\`. Never rename them to Commercial Plumbing / FMCG / Distributor ROIC.

CURRENT DRAFT (Note: URLs must be converted back to [[CANDIDATE_ID]] tokens from the pack):
${currentMarkdown}

VERIFIED CANDIDATE PACK:
${JSON.stringify(candidatePack, null, 2)}
`;
}

async function discoverGeminiFallbackModels() {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
    if (!res.ok) return [];
    const data = await res.json();
    return (data.models || [])
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => String(m.name || '').replace(/^models\//, ''))
      .filter(name => /^gemini-(3|2\.5)/i.test(name) && /flash/i.test(name) && !/image|tts|audio|live|computer/i.test(name));
  } catch {
    return [];
  }
}

async function callGeminiApi(prompt, options = {}) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY environment variable is missing.');
  const baseModels = [
    options.model || GEMINI_MODEL,
    'gemini-3.6-flash',
    'gemini-3-flash-preview',
    GEMINI_FALLBACK_MODEL
  ].filter(Boolean);
  let modelsToTry = Array.from(new Set(baseModels));
  let discoveredFallbacks = false;

  const temperature = options.temperature ?? 0.15;
  const maxOutputTokens = options.maxOutputTokens ?? 32768;
  const thinkingLevel = options.thinkingLevel || 'LOW';
  const timeoutMs = options.timeoutMs ?? 180000;
  const maxAttemptsPerModel = 3;

  let lastError = null;
  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    let includeTemperature = true;

    for (let attempt = 1; attempt <= maxAttemptsPerModel; attempt++) {
      const generationConfig = { maxOutputTokens };
      if (includeTemperature) {
        generationConfig.temperature = temperature;
      }
      if (/gemini-3/i.test(model) && thinkingLevel) {
        generationConfig.thinkingConfig = { thinkingLevel };
      }

      console.log(`[Gemini API] Requesting ${options.label || 'synthesis'} from ${model} (attempt ${attempt}/${maxAttemptsPerModel}, maxOutputTokens=${maxOutputTokens}, thinking=${thinkingLevel})...`);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response;
      try {
        response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`, {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig
          })
        });
      } catch (err) {
        lastError = err;
        if (attempt < maxAttemptsPerModel) {
          const waitMs = 5000 * attempt;
          console.warn(`[Gemini API] ${model} network error (${err.name || 'Error'}: ${err.message}); retrying in ${waitMs / 1000}s...`);
          await sleep(waitMs);
          continue;
        }
        break;
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const errText = await response.text();
        const errObj = new Error(`Gemini API (${model}) failed (${response.status}): ${errText}`);
        if (response.status === 400 && includeTemperature && /temperature/i.test(errText)) {
          includeTemperature = false;
          console.warn(`[Gemini API] ${model} rejected temperature parameter; retrying without temperature...`);
          continue;
        }
        if (response.status !== 404 || !lastError) {
          lastError = errObj;
        }
        const isTransient = response.status === 429 || response.status >= 500;
        if (isTransient && attempt < maxAttemptsPerModel) {
          const waitMs = 5000 * attempt;
          console.warn(`[Gemini API] ${model} returned HTTP ${response.status}; retrying in ${waitMs / 1000}s...`);
          await sleep(waitMs);
          continue;
        }
        if (response.status === 404 || isTransient) {
          if (!discoveredFallbacks && i + 1 >= modelsToTry.length) {
            discoveredFallbacks = true;
            const discovered = await discoverGeminiFallbackModels();
            const additions = discovered.filter(m => !modelsToTry.includes(m));
            if (additions.length > 0) {
              console.log(`[Gemini API] Discovered alternate models: ${additions.join(', ')}`);
              modelsToTry.push(...additions);
            }
          }
          if (i + 1 < modelsToTry.length) {
            console.warn(`[Gemini API] Falling back to ${modelsToTry[i + 1]} after HTTP ${response.status}...`);
            await sleep(1500);
          }
          break;
        }
        throw errObj;
      }

      const data = await response.json();
      const candidate = data?.candidates?.[0];
      const finishReason = candidate?.finishReason || 'UNKNOWN';
      const usage = data?.usageMetadata || {};
      console.log(`[Gemini API] ${model} finishReason=${finishReason}, outTokens=${usage.candidatesTokenCount || '?'}, thoughtTokens=${usage.thoughtsTokenCount || 0}`);
      const text = candidate?.content?.parts?.[0]?.text;
      if (!text) {
        lastError = new Error(`Empty response received from Gemini API (${model}).`);
        break;
      }
      return { text, modelUsed: model, finishReason };
    }
  }
  throw lastError || new Error('Gemini API request failed.');
}

async function generateExecutiveSynthesis(sectionsMarkdown, fallbackSynthesis = '') {
  const prompt = `You are the Lead Business News Intelligence Analyst.
Write ONLY the "## Executive Synthesis: The Macro Cross-Currents" section (3 complete numbered bullets) based STRICTLY on the 10-12 finalized stories below.

STRICT RULES:
1. Reference ONLY companies, regulators, policies, and figures explicitly present in the finalized stories below. NEVER mention any company or event not in the stories below.
2. Output ALL 3 numbered themes completely, ending every sentence with a period:
## Executive Synthesis: The Macro Cross-Currents
1. **<Macro Theme 1>**: <2 crisp sentences connecting 2-4 stories below>
2. **<Macro Theme 2>**: <2 crisp sentences connecting 2-4 stories below>
3. **<Macro Theme 3>**: <2 crisp sentences connecting 2-4 stories below>
3. Use active voice and concrete facts. NEVER use banned AI-slop words (delve, landscape, leverage, leveraged, robust, comprehensive, ecosystem, paradigm, synergy, transformative, aggressively, massive, colliding head-on).

FINALIZED STORIES:
${sectionsMarkdown}
`;
  try {
    const { text, finishReason } = await callGeminiApi(prompt, {
      label: 'executive synthesis (Pass 2)',
      maxOutputTokens: 4096,
      thinkingLevel: 'MINIMAL',
      temperature: 0.1,
      timeoutMs: 90000
    });
    let cleaned = text.trim();
    const themeCount = (cleaned.match(/^\d+\.\s+\*\*[^*]+\*\*:/gm) || []).length;
    if (finishReason === 'MAX_TOKENS' || themeCount < 3) {
      console.warn(`[Gemini API] Pass 2 synthesis incomplete (finishReason=${finishReason}, themes=${themeCount}); retrying with higher token limit...`);
      const retry = await callGeminiApi(prompt, {
        label: 'executive synthesis retry',
        maxOutputTokens: 8192,
        thinkingLevel: 'MINIMAL',
        temperature: 0.1,
        timeoutMs: 90000
      });
      cleaned = retry.text.trim();
    }
    if (/^##\s+Executive Synthesis/im.test(cleaned)) {
      return cleaned.slice(cleaned.search(/^##\s+Executive Synthesis/im)).trim();
    }
    return `## Executive Synthesis: The Macro Cross-Currents\n${cleaned}`;
  } catch (err) {
    if (fallbackSynthesis) {
      console.warn(`[Gemini API] Pass 2 synthesis failed (${err.message}); preserving Pass 1 synthesis fallback.`);
      return fallbackSynthesis;
    }
    throw err;
  }
}

function assembleFullBriefing(sectionsMarkdown, executiveSynthesis, calibrationApplied) {
  // Strip any accidental top title/calibration/synthesis lines before ## 1.
  let body = sectionsMarkdown.trim();
  const calMatch = body.match(/^\*\*Calibration Rules Applied\*\*:\s*([^\r\n]+)/im);
  const calLine = calibrationApplied || (calMatch ? calMatch[1].trim() : '60% India / 40% Global grounded 6-section newsroom calibration');
  const sec1Idx = body.search(/^##\s+1\./m);
  if (sec1Idx !== -1) {
    body = body.slice(sec1Idx).trim();
  }
  // Strip any trailing ## 7. Calibration section if model emitted one
  const sec7Idx = body.search(/\r?\n---\s*\r?\n+##\s+7\./m);
  if (sec7Idx !== -1) {
    body = body.slice(0, sec7Idx).trim();
  } else {
    const bareSec7 = body.search(/\r?\n##\s+7\.\s+Calibration/im);
    if (bareSec7 !== -1) body = body.slice(0, bareSec7).trim();
  }

  return [
    `# Daily Business Intelligence Briefing: 5-Dimensional Strategic Synthesis`,
    `**Date**: ${formattedDate}`,
    `**Analytical Framework**: Phase A: Grounded News Context + Phase B: 5-Dimensional Strategic Lens`,
    `**Coverage Mix**: 60% India / 40% Global across 6 Functional Sections`,
    `**Calibration Rules Applied**: ${calLine}`,
    ``,
    `---`,
    ``,
    executiveSynthesis.trim(),
    ``,
    `---`,
    ``,
    body,
    ``,
    `---`,
    ``,
    `## 7. Calibration & Iteration Check`,
    `Please provide a 1–5 signal rating for this briefing and suggest any specific adjustments for the iteration log in \`workspace/iteration_log.md\`.`
  ].join('\n');
}

/**
 * Deterministically replaces [[CANDIDATE_ID]] (or single-bracket/bare candidate IDs on source lines)
 * with exact verified canonical metadata & URL.
 */
function resolveCandidatePlaceholders(markdown, articlesPayload) {
  const byId = new Map();
  for (const a of articlesPayload.articles) {
    byId.set(a.candidateId.toUpperCase(), a);
  }
  const unresolved = [];
  const replaceLineToken = (linePrefix, rawId, originalToken) => {
    const rec = byId.get(rawId.toUpperCase());
    if (!rec) {
      unresolved.push(rawId);
      return originalToken;
    }
    const cleanDate = (rec.datePublished || rec.publishedAt || dateStamp).slice(0, 10);
    const url = rec.canonicalUrl || rec.rawFeedUrl;
    return `${rec.source} | ${rec.region} | ${cleanDate} | [${url}](${url})`;
  };

  // First pass: line-aware replacement for double-bracket [[ID]], single-bracket [ID], or bare ID on Source lines
  const lines = markdown.split(/\r?\n/);
  const outLines = lines.map(line => {
    if (/^\s*[-*]?\s*\*\*\[?(?:Source|[^\]\r\n]*\|[^\]\r\n]*)/i.test(line)) {
      const colonIdx = line.indexOf(':');
      if (colonIdx !== -1) {
        const beforeColon = line.slice(0, colonIdx + 1);
        let afterColon = line.slice(colonIdx + 1);
        const idMatch = afterColon.match(/\[\[([A-Z]+-\d+)\]\]/)
          || afterColon.match(/\[([A-Z]+-\d+)\](?!\()/)
          || afterColon.match(/`?\b((?:MKT|DIST|PROD|FIN|TECH|OPS)-\d+)\b`?/i);
        if (idMatch) {
          const formatted = replaceLineToken('', idMatch[1], idMatch[0]);
          if (formatted !== idMatch[0]) {
            return `${beforeColon} ${formatted}`;
          }
        }
        return `${beforeColon}${afterColon}`;
      }
    }
    return line.replace(/\[\[([A-Z]+-\d+)\]\]/g, (full, rawId) => replaceLineToken('', rawId, full));
  });

  return { markdown: outLines.join('\n'), unresolved };
}

function needsStructuralRepair(report, unresolvedCount = 0) {
  if (unresolvedCount > 0) return true;
  if (!report.passed) return true;
  if (report.totalStories >= 8 && (report.regionMix.Global < 4 || report.regionMix.Global > 6)) return true;
  return false;
}

function needsCalibrationRetry(report) {
  if (!report.passed) return true;
  if ((report.depthMetrics?.shallowNarrativeCount || 0) > 2) return true;
  if ((report.depthMetrics?.averageFullTextWordCount || 0) < 250) return true;
  if (report.totalStories >= 8 && (report.regionMix.Global < 4 || report.regionMix.Global > 6)) return true;
  return false;
}

function buildArticleUrlIndex(articlesPayload) {
  const exact = new Map();
  const canon = new Map();
  for (const a of articlesPayload?.articles || []) {
    for (const u of [a.rawFeedUrl, a.resolvedUrl, a.canonicalUrl]) {
      if (!u) continue;
      exact.set(u.trim(), a);
      const norm = normalizeCanonicalUrl(u);
      if (norm) canon.set(norm, a);
    }
  }
  return { exact, canon };
}

function findArticleForStory(storyReport, urlIndex) {
  const u = (storyReport?.url || '').trim();
  if (!u) return null;
  if (urlIndex.exact.has(u)) return urlIndex.exact.get(u);
  const norm = normalizeCanonicalUrl(u);
  return norm ? (urlIndex.canon.get(norm) || null) : null;
}

function replaceStoryPhaseANarrative(markdown, targetStory, newNarrative) {
  const targetUrl = (targetStory.url || '').trim();
  const chunks = markdown.split(/(?=\r?\n###\s+Story\s+\d+:)/);
  let replaced = false;

  const updatedChunks = chunks.map(chunk => {
    if (replaced) return chunk;
    if (!/^\r?\n?###\s+Story\s+\d+:/m.test(chunk)) return chunk;
    const urlMatches = targetUrl && chunk.includes(targetUrl);
    const headlineMatches = targetStory.headline && chunk.includes(targetStory.headline);
    if (!urlMatches && !headlineMatches) return chunk;

    const narrPattern = /(####\s+Comprehensive News Context & Narrative[^\r\n]*\r?\n)([\s\S]*?)(\r?\n####\s+The 5-Dimensional)/i;
    if (!narrPattern.test(chunk)) return chunk;
    replaced = true;
    return chunk.replace(narrPattern, `$1${newNarrative.trim()}\n$3`);
  });

  return { markdown: updatedChunks.join(''), replaced };
}

function buildStoryExpansionPrompt(storyReport, currentNarrative, article) {
  const targetRange = article.extractedWordCount >= 350 ? '295–350 words' : '220–275 words';
  const corroboration = Array.isArray(article.corroboratingSources) && article.corroboratingSources.length > 0
    ? article.corroboratingSources.join(', ')
    : 'None';

  return `You are expanding ONLY the Phase A News Context & Narrative for one business intelligence story so it passes our strict >=250-word full-text depth check without sacrificing factual precision.

STORY: ${storyReport.headline}
SOURCE: ${article.source} (${article.region})
CORROBORATING SOURCES: ${corroboration}
CURRENT PHASE A (${storyReport.narrativeWordCount} words — too short):
${currentNarrative}

TASK:
Rewrite and expand the Phase A narrative to **${targetRange} total across 3 distinct paragraphs (~100–120 words each)** using ONLY verified facts, names, dates, quotes, and numbers from the SOURCE ARTICLE TEXT below.

STRICT RULES:
1. Every rupee/dollar figure, percentage, executive name, company action, and date MUST appear verbatim in the SOURCE ARTICLE TEXT below. NEVER invent figures or convert currencies unless both appear in the source.
2. Paragraph 1 (~100w): <=35-word inverted-pyramid lede + named companies, executives, exact figures, and dates.
3. Paragraph 2 (~105w): Preceding baseline, operational/deal/regulatory mechanics, timelines, and named products/facilities from the source.
4. Paragraph 3 (~100w): Commercial nuances, competitive context, channel/supply-chain friction, and outlook from the source.
5. Active voice, "said"/"told" for attribution, zero markdown headings, zero bullet lists, and zero banned AI-slop words (delve, landscape, leverage, leveraged, robust, comprehensive, ecosystem, paradigm, synergy, transformative, aggressively, massive).
6. Output ONLY the 3 paragraphs of prose.

SOURCE ARTICLE TEXT (${article.extractedWordCount} words):
${(article.bodyText || '').slice(0, 8000)}
`;
}

async function expandShallowStoriesPass(markdown, initialReport, articlesPayload, rawItems) {
  const shallowReports = (initialReport.stories || []).filter(s =>
    s.findings.some(f => f.startsWith('[SHALLOW_NARRATIVE]'))
  );
  if (shallowReports.length === 0) {
    return { markdown, report: initialReport, expandedCount: 0 };
  }

  const parsedStories = parseBriefingStories(markdown);
  const urlIndex = buildArticleUrlIndex(articlesPayload);
  const tasks = [];

  for (const sRep of shallowReports) {
    const article = findArticleForStory(sRep, urlIndex);
    const parsed = parsedStories[sRep.index - 1] || parsedStories.find(p => p.href === sRep.url);
    if (!article || !article.fullTextAvailable || !article.bodyText || !parsed?.narrative) continue;
    tasks.push({ sRep, article, currentNarrative: parsed.narrative });
  }

  if (tasks.length === 0) {
    return { markdown, report: initialReport, expandedCount: 0 };
  }

  console.log(`[Step 3/6] Expanding ${tasks.length} shallow Phase A narrative(s) toward 295-350w (concurrency=3)...`);
  const candidates = new Array(tasks.length).fill(null);
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const { sRep, article, currentNarrative } = tasks[idx];
      try {
        const { text } = await callGeminiApi(
          buildStoryExpansionPrompt(sRep, currentNarrative, article),
          {
            label: `Phase A expand (Story ${sRep.index})`,
            maxOutputTokens: 1536,
            thinkingLevel: 'MINIMAL',
            temperature: 0.15,
            timeoutMs: 60000
          }
        );
        let cleaned = text
          .replace(/^####\s+Comprehensive News Context[^\r\n]*\r?\n+/i, '')
          .replace(/\r?\n####\s+The 5-Dimensional[\s\S]*$/i, '')
          .trim();
        candidates[idx] = cleaned;
      } catch (err) {
        console.warn(`  [Expansion] Story ${sRep.index} skipped (${err.message})`);
      }
    }
  }

  const workers = Array.from({ length: Math.min(3, tasks.length) }, () => worker());
  await Promise.all(workers);

  let workingMd = markdown;
  let workingReport = initialReport;
  let expandedCount = 0;

  for (let i = 0; i < tasks.length; i++) {
    const expandedText = candidates[i];
    if (!expandedText) continue;
    const { sRep, article } = tasks[i];
    const wc = countWords(expandedText);
    const minNeeded = article.extractedWordCount >= 350 ? 255 : Math.floor(article.extractedWordCount * 0.72);
    if (wc < minNeeded || wc <= sRep.narrativeWordCount) {
      console.warn(`  [Expansion] Story ${sRep.index} rejected (${wc}w <= ${sRep.narrativeWordCount}w or < ${minNeeded}w)`);
      continue;
    }

    const spliced = replaceStoryPhaseANarrative(workingMd, sRep, expandedText);
    if (!spliced.replaced) continue;

    const candidateReport = verifyBriefingMarkdown(spliced.markdown, articlesPayload, rawItems);
    const updatedStory = candidateReport.stories?.[sRep.index - 1];
    const hadUnverifiedBefore = (sRep.unverifiedNumbers || []).length;
    const hasUnverifiedAfter = (updatedStory?.unverifiedNumbers || []).length;
    if (candidateReport.errorCount > workingReport.errorCount || hasUnverifiedAfter > hadUnverifiedBefore) {
      console.warn(`  [Expansion] Story ${sRep.index} rejected to preserve verification purity (unverified=${hasUnverifiedAfter})`);
      continue;
    }

    workingMd = spliced.markdown;
    workingReport = candidateReport;
    expandedCount++;
    console.log(`  [Expansion] Story ${sRep.index}: ${sRep.narrativeWordCount}w -> ${wc}w`);
  }

  return { markdown: workingMd, report: workingReport, expandedCount };
}

function scoreReportQuality(report) {
  return (report.passed ? 1000 : 0)
    - report.errorCount * 100
    - report.warningCount * 15
    + Math.min(report.depthMetrics?.averageFullTextWordCount || 0, 350) * 0.2
    - Math.abs((report.regionMix?.GlobalPct || 0) - 40);
}

async function main() {
  try {
    console.log(`=======================================================`);
    console.log(`  CLOUD DAILY BUSINESS INTELLIGENCE PIPELINE (v2.1)`);
    console.log(`  Date: ${formattedDate} (${dateStamp})`);
    console.log(`=======================================================\n`);

    if (!fs.existsSync(CONFIG_PATH)) {
      throw new Error(`Source registry missing at ${CONFIG_PATH}`);
    }
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));

    const inputsDir = path.join(ROOT_DIR, 'workspace', 'daily_inputs');
    fs.mkdirSync(inputsDir, { recursive: true });
    const feedsPath = path.join(inputsDir, `vetted_feeds_${dateStamp}.json`);
    const articlesJsonPath = path.join(inputsDir, `vetted_articles_${dateStamp}.json`);
    const articlesMdPath = path.join(inputsDir, `vetted_articles_${dateStamp}.md`);

    let rawItems;
    let articlesPayload;

    if (REUSE_INPUTS && fs.existsSync(feedsPath) && fs.existsSync(articlesJsonPath)) {
      console.log(`[Step 1-2/6] Reusing existing daily_inputs for ${dateStamp} (--reuse-inputs)...`);
      rawItems = JSON.parse(fs.readFileSync(feedsPath, 'utf-8').replace(/^\uFEFF/, ''));
      articlesPayload = JSON.parse(fs.readFileSync(articlesJsonPath, 'utf-8').replace(/^\uFEFF/, ''));
    } else {
      // Step 1: Ingest all configured credible feeds
      console.log(`[Step 1/6] Ingesting ${config.feeds.filter(f => f.enabled).length} endpoints from config/sources.json...`);
      const ingested = await ingestAllFeeds(config);
      rawItems = ingested.items;
      fs.writeFileSync(feedsPath, JSON.stringify(rawItems, null, 2), 'utf-8');
      console.log(`Retained ${rawItems.length} vetted items (${ingested.excludedCount} noise/sponsored items excluded) -> ${feedsPath}`);

      // Step 2: Cluster, Shortlist & Enrich with SEO Schema + Full-Text Extraction
      console.log(`\n[Step 2/6] Clustering & running Technical SEO Schema extraction...`);
      const clustered = clusterFeedItems(rawItems);
      const corroboratedClusters = new Set(clustered.filter(c => c.clusterSize >= 2).map(c => c._clusterId)).size;
      const shortlisted = shortlistCandidates(clustered, PER_SECTION_SHORTLIST, 0.6);

      if (SKIP_EXTRACT) {
        console.log('Skipping live HTML extraction (--skip-extract).');
        articlesPayload = {
          generatedAt: new Date().toISOString(),
          dateStamp,
          sourceFeedsFile: `workspace/daily_inputs/vetted_feeds_${dateStamp}.json`,
          stats: buildStats([], [], [], rawItems.length, corroboratedClusters),
          articles: shortlisted.map(it => ({
            candidateId: it.candidateId,
            category: it.Category,
            region: it.Region,
            feedRegion: it.Region,
            credibilityTier: it.CredibilityTier,
            source: it.Source,
            discoveryChannel: it.DiscoveryChannel,
            signalCount: it.SignalCount,
            signalTag: it.SignalTag,
            clusterSize: it.clusterSize,
            corroboratingSources: it.corroboratingSources,
            corroboratingItems: it.corroboratingItems,
            feedTitle: it.Title,
            feedSummary: it.Summary || '',
            publishedAt: it.PublishedAt,
            rawFeedUrl: it.Url,
            resolvedUrl: it.Url,
            canonicalUrl: it.Url,
            fetchStatus: 'skipped',
            schemaFound: false,
            schemaType: null,
            title: it.Title,
            description: it.Summary || '',
            author: [],
            isBylined: false,
            publisher: it.Source,
            datePublished: it.PublishedAt,
            isBlocked: false,
            blockReasons: [],
            isPaywalled: Boolean(it.Paywalled),
            isSponsored: false,
            extractionMethod: 'rss-only',
            extractedWordCount: (it.Summary || '').split(/\s+/).filter(Boolean).length,
            fullTextAvailable: false,
            bodyText: ''
          })),
          sponsorBlocked: [],
          skippedCandidates: []
        };
      } else {
        const { retained, sponsorBlocked, skipped } = await enrichWithBackfill(clustered, {
          perSection: PER_SECTION_SHORTLIST,
          indiaRatio: 0.6,
          concurrency: 4,
          timeoutMs: 16000
        });
        const stats = buildStats(retained, sponsorBlocked, skipped, rawItems.length, corroboratedClusters);
        articlesPayload = {
          generatedAt: new Date().toISOString(),
          dateStamp,
          sourceFeedsFile: `workspace/daily_inputs/vetted_feeds_${dateStamp}.json`,
          stats,
          articles: retained,
          sponsorBlocked: sponsorBlocked.map(s => ({
            candidateId: s.candidateId,
            source: s.source,
            title: s.title,
            canonicalUrl: s.canonicalUrl,
            sponsorReasons: s.sponsorReasons
          })),
          skippedCandidates: skipped.map(s => ({
            category: s.category,
            region: s.region,
            source: s.source,
            title: s.title,
            fetchStatus: s.fetchStatus,
            isBlocked: s.isBlocked,
            isPaywalled: s.isPaywalled,
            extractedWordCount: s.extractedWordCount
          }))
        };
      }

      fs.writeFileSync(articlesJsonPath, JSON.stringify(articlesPayload, null, 2), 'utf-8');
      fs.writeFileSync(articlesMdPath, formatMarkdownReport(articlesPayload), 'utf-8');
      console.log(`Saved enriched articles -> ${articlesJsonPath}`);
    }

    if (INGEST_ONLY) {
      console.log('\n✅ --ingest-only complete. Skipping Gemini synthesis and web build.');
      return;
    }

    // Step 3: Pass 1 Synthesis + Calibration Retry + Pass 2 Story-Locked Executive Synthesis
    const targetBriefingPath = path.join(ROOT_DIR, 'workspace', 'briefings', `briefing_${dateStamp}.md`);
    if (!GEMINI_API_KEY) {
      console.log(`\n[Step 3/6] GEMINI_API_KEY not set — skipping synthesis (ingestion & schema enrichment completed).`);
      return;
    }

    console.log(`\n[Step 3/6] Synthesizing grounded 6-section stories (Pass 1)...`);
    const iterationRules = readIterationRules();
    const { text: rawPass1, modelUsed: pass1Model } = await callGeminiApi(
      buildGeminiPrompt(articlesPayload, iterationRules),
      { label: '6-section synthesis (Pass 1)', maxOutputTokens: 32768, thinkingLevel: 'LOW', temperature: 0.15 }
    );
    const res1 = resolveCandidatePlaceholders(rawPass1, articlesPayload);
    let bestRaw = rawPass1;
    let bestResolved = res1.markdown;
    let bestUnresolved = res1.unresolved;
    let bestReport = verifyBriefingMarkdown(bestResolved, articlesPayload, rawItems);
    console.log(`Pass 1 (${pass1Model}): passed=${bestReport.passed}, errors=${bestReport.errorCount}, warnings=${bestReport.warningCount}, avgFullText=${bestReport.depthMetrics.averageFullTextWordCount}w, mix=${bestReport.regionMix.India}IN/${bestReport.regionMix.Global}GL`);

    if (needsStructuralRepair(bestReport, bestUnresolved.length)) {
      console.log(`[Step 3/6] Structural/region/URL gap detected — running 1 targeted repair pass...`);
      const repairPrompt = buildRepairPrompt(rawPass1, bestReport, articlesPayload, iterationRules);
      const { text: rawRetry } = await callGeminiApi(repairPrompt, {
        label: 'calibration repair pass',
        maxOutputTokens: 32768,
        thinkingLevel: 'LOW',
        temperature: 0.12
      });
      const res2 = resolveCandidatePlaceholders(rawRetry, articlesPayload);
      const report2 = verifyBriefingMarkdown(res2.markdown, articlesPayload, rawItems);
      console.log(`Repair Pass: passed=${report2.passed}, errors=${report2.errorCount}, warnings=${report2.warningCount}, avgFullText=${report2.depthMetrics.averageFullTextWordCount}w, mix=${report2.regionMix.India}IN/${report2.regionMix.Global}GL`);

      if (res2.unresolved.length === 0 && (bestUnresolved.length > 0 || scoreReportQuality(report2) > scoreReportQuality(bestReport))) {
        bestRaw = rawRetry;
        bestResolved = res2.markdown;
        bestUnresolved = res2.unresolved;
        bestReport = report2;
      }
    }

    if (bestUnresolved.length > 0) {
      throw new Error(`Unresolved Candidate IDs in Gemini output: ${bestUnresolved.join(', ')}`);
    }

    if ((bestReport.depthMetrics?.shallowNarrativeCount || 0) > 0) {
      const expanded = await expandShallowStoriesPass(bestResolved, bestReport, articlesPayload, rawItems);
      bestResolved = expanded.markdown;
      bestReport = expanded.report;
      console.log(`After Depth Expansion (${expanded.expandedCount} updated): avgFullText=${bestReport.depthMetrics.averageFullTextWordCount}w, shallow=${bestReport.depthMetrics.shallowNarrativeCount}`);
    }

    console.log(`[Step 3/6] Synthesizing story-locked Executive Synthesis (Pass 2)...`);
    const pass1SynthMatch = bestResolved.match(/##\s+Executive Synthesis:[^\r\n]*\r?\n[\s\S]*?(?=\r?\n---|\r?\n##\s+1\.)/i);
    const execSynthesis = await generateExecutiveSynthesis(bestResolved, pass1SynthMatch ? pass1SynthMatch[0].trim() : '');
    const calLineMatch = bestRaw.match(/^\*\*Calibration Rules Applied\*\*:\s*([^\r\n]+)/im);
    const finalMarkdown = assembleFullBriefing(
      bestResolved,
      execSynthesis,
      calLineMatch ? calLineMatch[1].trim() : null
    );

    // Step 4: Deterministic URL-lock, sponsor & claim verification
    console.log(`\n[Step 4/6] Verifying final briefing via verify_briefing.js...`);
    const report = verifyBriefingMarkdown(finalMarkdown, articlesPayload, rawItems);
    const reportPath = path.join(inputsDir, `verification_${dateStamp}.json`);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`Verification: ${report.passed ? 'PASS' : 'FAIL'} (errors=${report.errorCount}, warnings=${report.warningCount}, exactUrls=${report.exactUrlMatches}/${report.totalStories}, avgWords=${report.depthMetrics.averageNarrativeWordCount}, mix=${report.regionMix.India}IN/${report.regionMix.Global}GL)`);
    if (report.warnings.length > 0) {
      console.warn('Verification Warnings:');
      report.warnings.forEach(w => console.warn(`  ! ${w}`));
    }
    if (!report.passed) {
      console.error('Verification Errors Sample:');
      report.errors.slice(0, 10).forEach(e => console.error(`  - ${e}`));
      const draftPath = targetBriefingPath.replace(/\.md$/, '.rejected.md');
      fs.writeFileSync(draftPath, finalMarkdown, 'utf-8');
      throw new Error(`Briefing failed verification (${report.errorCount} errors). Saved draft to ${draftPath}. See ${reportPath}.`);
    }

    fs.mkdirSync(path.dirname(targetBriefingPath), { recursive: true });
    fs.writeFileSync(targetBriefingPath, finalMarkdown, 'utf-8');
    console.log(`Saved verified briefing -> ${targetBriefingPath}`);

    const logPath = appendIterationTelemetry(dateStamp, report, { modelUsed: pass1Model });
    console.log(`Updated calibration telemetry -> ${logPath}`);

    // Step 5: Compile Web Data & Sync Portal Files
    console.log(`\n[Step 5/6] Compiling web data (build_web_data.js)...`);
    execSync(`node "${path.join(__dirname, 'build_web_data.js')}"`, { stdio: 'inherit' });

    // Step 6: Publish Verified Stories to Google Sheets & Notion
    if (!SKIP_SYNC) {
      console.log(`\n[Step 6/6] Syncing verified stories to Google Sheets & Notion...`);
      await syncDestinations({
        input: path.join(ROOT_DIR, 'data', 'latest.json'),
        strictSync: false
      });
    } else {
      console.log(`\n[Step 6/6] Skipping destination sync (--skip-sync).`);
    }

    console.log(`\n=======================================================`);
    console.log(`✅ CLOUD PIPELINE SUCCESSFUL: Verified Briefing Published!`);
    console.log(`=======================================================`);
  } catch (err) {
    console.error(`\n❌ Cloud Pipeline Error: ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  ingestAllFeeds,
  resolveCandidatePlaceholders,
  compileRegex,
  readIterationRules,
  appendIterationTelemetry,
  buildGeminiPrompt,
  buildRepairPrompt,
  assembleFullBriefing,
  needsCalibrationRetry,
  needsStructuralRepair,
  replaceStoryPhaseANarrative,
  expandShallowStoriesPass
};
