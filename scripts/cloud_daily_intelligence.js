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
const { decodeHtmlEntities, stripTagsAndClean } = require('./lib/schema_extractor');
const {
  clusterFeedItems,
  shortlistCandidates,
  enrichShortlist,
  enrichWithBackfill,
  buildStats,
  formatMarkdownReport
} = require('./extract_articles');
const { verifyBriefingMarkdown } = require('./verify_briefing');
const { syncDestinations } = require('./sync_destinations');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(ROOT_DIR, 'config', 'sources.json');
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const HOURS_LOOKBACK = Number(process.env.HOURS_LOOKBACK || 48);
const PER_SECTION_SHORTLIST = Number(process.env.PER_SECTION_SHORTLIST || 5);
const SKIP_EXTRACT = process.argv.includes('--skip-extract');
const INGEST_ONLY = process.argv.includes('--ingest-only');
const SKIP_SYNC = process.argv.includes('--skip-sync');

const today = new Date();
const dateStamp = today.toISOString().split('T')[0];
const formattedDate = today.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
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
  const sections = content.split(/\r?\n(?=##\s+Run Date:)/);
  return sections.slice(-5).join('\n\n').slice(0, 2000);
}

function buildGeminiPrompt(articlesPayload, iterationRules) {
  const candidatePack = articlesPayload.articles.map(a => ({
    id: a.candidateId,
    section: a.category,
    region: a.region,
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
    articleBody: a.fullTextAvailable ? a.bodyText.slice(0, 3200) : ''
  }));

  return `You are the Lead Business News Intelligence Analyst writing for students and working professionals.
Date: ${formattedDate} (${dateStamp})

Calibration Notes from iteration_log.md:
${iterationRules}

STRICT GROUNDING & ANTI-HALLUCINATION RULES (MANDATORY):
1. **STRICT QUOTA (10 TO 12 STORIES TOTAL)**: Select **at most 10 to 12 genuinely material, non-duplicate stories TOTAL across all 6 sections** (roughly 1–2 stories per section, targeting ~60% India / ~40% Global). Do NOT output more than 12 stories total, and do NOT force weak filler into quiet sections.
2. **NO INVENTED URLs**: On the source line for EVERY story, output the EXACT double-bracket token \`[[CANDIDATE_ID]]\` alone after the colon, like:
   \`* **[Source | Region | Date | URL]**: [[MKT-01]]\`
   Do NOT write single brackets \`[MKT-01]\` and do NOT write raw \`https://\` URLs. Our pipeline replaces \`[[CANDIDATE_ID]]\` with the verified canonical URL from disk.
3. **STRICT FACT & NUMBER GROUNDING**:
   - Every rupee/dollar figure, percentage, executive name, company action, and date MUST come verbatim from the candidate's \`summary\`, \`articleBody\`, or \`corroboratingSources\`.
   - Never convert currencies unless the article explicitly states both currencies. Never invent unstated multiples, percentages, or company names.
   - If \`fullTextAvailable\` is \`true\`, write a rich **300–400 word** Phase A narrative grounded strictly in \`articleBody\`.
   - If \`fullTextAvailable\` is \`false\` (paywalled or snippet-only), keep Phase A **concise (80–150 words)** using ONLY verified facts from \`summary\` / \`title\`, and explicitly note limited full-text visibility.
4. For \`Tier3_Primary_Vendor\` items (OpenAI, Google AI, Anthropic), frame metrics explicitly as *company-reported claims* unless corroborated.

Required Markdown Structure:
# Daily Business Intelligence Briefing: 5-Dimensional Strategic Synthesis
**Date**: ${formattedDate}
**Analytical Framework**: Phase A: Grounded News Context + Phase B: 5-Dimensional Strategic Lens
**Coverage Mix**: 60% India / 40% Global across 6 Functional Sections

---

## Executive Synthesis: The Macro Cross-Currents
1. **<Theme 1 Title>**: <2 sentence synthesis referencing selected stories>
2. **<Theme 2 Title>**: <2 sentence synthesis referencing selected stories>
3. **<Theme 3 Title>**: <2 sentence synthesis referencing selected stories>

---

## 1. Marketing News
(campaigns, brand collabs, creator marketing, pricing/PPA, retail media, FMCG/retail consumer demand)

## 2. Distribution & Sales
(SCM/logistics, distributor ROIC, kirana vs Modern Trade vs Quick Commerce conflict, omnichannel, B2B GTM)

## 3. Product News
(new SKU/product/SaaS launches, category extensions, reformulations, underserved market whitespaces)

## 4. Finance
(M&A deals/multiples, PE/VC/private credit, IPOs, RBI/SEBI/Fed/SEC policy, tariffs, structural equity shifts)

## 5. Technology
(AI advancements, enterprise architecture, cloud FinOps, semiconductors, cybersecurity, India DPI)

## 6. Strategy & Business Ops
(turnarounds, manufacturing/workforce restructurings, CEO/board governance, cross-border capex/ops shifts)

For EVERY story inside its section use this exact heading format:
### Story N: <Clear Analytical Headline>
* **[Source | Region | Date | URL]**: [[CANDIDATE_ID]]

#### Comprehensive News Context & Narrative
<Strictly grounded narrative matching fullTextAvailable rule above>

#### The 5-Dimensional Strategic Analytical Lens
1. **What Changed (The Delta)**: <Quantitative before/after strictly from source>
2. **How It Changed (The Mechanism)**: <Pricing, regulatory, supply-chain, or operational driver>
3. **Strategic Impact**: <Margins, ROIC, channel conflict, competitive moats>
4. **Core Lesson (What We Can Learn)**: <Transferable strategic principle>
5. **Cross-Industry Application (Lateral Transfer)**: <2 concise, non-obvious transfers to other sectors>

End with:
## 7. Calibration & Iteration Check
Ask for a 1–5 signal rating and next-run adjustments to log in \`workspace/iteration_log.md\`.

VERIFIED CANDIDATE PACK:
${JSON.stringify(candidatePack, null, 2)}
`;
}

async function generateBriefingWithGemini(articlesPayload, iterationRules) {
  if (!GEMINI_API_KEY) throw new Error('GEMINI_API_KEY environment variable is missing.');
  const prompt = buildGeminiPrompt(articlesPayload, iterationRules);
  console.log(`[Gemini API] Requesting grounded 6-section synthesis from ${GEMINI_MODEL}...`);

  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.15,
        maxOutputTokens: 12288
      }
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Gemini API failed (${response.status}): ${errText}`);
  }
  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error('Empty response received from Gemini API.');
  return text;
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
    // If Gemini already wrote "Source | Region | Date | " before the token, only emit the markdown link
    if (linePrefix && linePrefix.includes('|')) {
      return `[${url}](${url})`;
    }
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
        if (/\[\[([A-Z]+-\d+)\]\]/.test(afterColon)) {
          afterColon = afterColon.replace(/\[\[([A-Z]+-\d+)\]\]/g, (m, id) => replaceLineToken(afterColon.slice(0, afterColon.indexOf(m)), id, m));
        } else if (/\[([A-Z]+-\d+)\](?!\()/.test(afterColon)) {
          afterColon = afterColon.replace(/\[([A-Z]+-\d+)\](?!\()/g, (m, id) => replaceLineToken(afterColon.slice(0, afterColon.indexOf(m)), id, m));
        } else if (/\b((?:MKT|DIST|PROD|FIN|TECH|OPS)-\d+)\b/i.test(afterColon)) {
          afterColon = afterColon.replace(/`?\b((?:MKT|DIST|PROD|FIN|TECH|OPS)-\d+)\b`?/gi, (m, id) => replaceLineToken(afterColon.slice(0, afterColon.indexOf(m)), id, m));
        }
        return `${beforeColon}${afterColon}`;
      }
    }
    return line.replace(/\[\[([A-Z]+-\d+)\]\]/g, (full, rawId) => replaceLineToken('', rawId, full));
  });

  return { markdown: outLines.join('\n'), unresolved };
}

async function main() {
  try {
    console.log(`=======================================================`);
    console.log(`  CLOUD DAILY BUSINESS INTELLIGENCE PIPELINE (v2.0)`);
    console.log(`  Date: ${formattedDate} (${dateStamp})`);
    console.log(`=======================================================\n`);

    if (!fs.existsSync(CONFIG_PATH)) {
      throw new Error(`Source registry missing at ${CONFIG_PATH}`);
    }
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));

    // Step 1: Ingest all configured credible feeds
    console.log(`[Step 1/5] Ingesting ${config.feeds.filter(f => f.enabled).length} endpoints from config/sources.json...`);
    const { items: rawItems, excludedCount } = await ingestAllFeeds(config);
    const inputsDir = path.join(ROOT_DIR, 'workspace', 'daily_inputs');
    fs.mkdirSync(inputsDir, { recursive: true });
    const feedsPath = path.join(inputsDir, `vetted_feeds_${dateStamp}.json`);
    fs.writeFileSync(feedsPath, JSON.stringify(rawItems, null, 2), 'utf-8');
    console.log(`Retained ${rawItems.length} vetted items (${excludedCount} noise/sponsored items excluded) -> ${feedsPath}`);

    // Step 2: Cluster, Shortlist & Enrich with SEO Schema + Full-Text Extraction
    console.log(`\n[Step 2/5] Clustering & running Technical SEO Schema extraction...`);
    const clustered = clusterFeedItems(rawItems);
    const corroboratedClusters = new Set(clustered.filter(c => c.clusterSize >= 2).map(c => c._clusterId)).size;
    const shortlisted = shortlistCandidates(clustered, PER_SECTION_SHORTLIST, 0.6);

    let articlesPayload;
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

    const articlesJsonPath = path.join(inputsDir, `vetted_articles_${dateStamp}.json`);
    const articlesMdPath = path.join(inputsDir, `vetted_articles_${dateStamp}.md`);
    fs.writeFileSync(articlesJsonPath, JSON.stringify(articlesPayload, null, 2), 'utf-8');
    fs.writeFileSync(articlesMdPath, formatMarkdownReport(articlesPayload), 'utf-8');
    console.log(`Saved enriched articles -> ${articlesJsonPath}`);

    if (INGEST_ONLY) {
      console.log('\n✅ --ingest-only complete. Skipping Gemini synthesis and web build.');
      return;
    }

    // Step 3: Synthesize with Gemini API (using Candidate IDs + iteration_log.md)
    const targetBriefingPath = path.join(ROOT_DIR, 'workspace', 'briefings', `briefing_${dateStamp}.md`);
    if (!GEMINI_API_KEY) {
      console.log(`\n[Step 3/5] GEMINI_API_KEY not set — skipping synthesis (ingestion & schema enrichment completed).`);
      return;
    }

    console.log(`\n[Step 3/5] Synthesizing grounded 6-section briefing...`);
    const iterationRules = readIterationRules();
    const rawMarkdown = await generateBriefingWithGemini(articlesPayload, iterationRules);
    const { markdown: resolvedMarkdown, unresolved } = resolveCandidatePlaceholders(rawMarkdown, articlesPayload);
    if (unresolved.length > 0) {
      throw new Error(`Unresolved Candidate IDs in Gemini output: ${unresolved.join(', ')}`);
    }

    // Step 4: Deterministic URL-lock, sponsor & claim verification
    console.log(`\n[Step 4/5] Verifying generated briefing via verify_briefing.js...`);
    const report = verifyBriefingMarkdown(resolvedMarkdown, articlesPayload, rawItems);
    const reportPath = path.join(inputsDir, `verification_${dateStamp}.json`);
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf-8');
    console.log(`Verification: ${report.passed ? 'PASS' : 'FAIL'} (errors=${report.errorCount}, warnings=${report.warningCount}, exactUrls=${report.exactUrlMatches}/${report.totalStories})`);
    if (!report.passed) {
      console.error('Verification Errors Sample:');
      report.errors.slice(0, 10).forEach(e => console.error(`  - ${e}`));
      const draftPath = targetBriefingPath.replace(/\.md$/, '.rejected.md');
      fs.writeFileSync(draftPath, resolvedMarkdown, 'utf-8');
      throw new Error(`Briefing failed verification (${report.errorCount} errors). Saved draft to ${draftPath}. See ${reportPath}.`);
    }

    fs.mkdirSync(path.dirname(targetBriefingPath), { recursive: true });
    fs.writeFileSync(targetBriefingPath, resolvedMarkdown, 'utf-8');
    console.log(`Saved verified briefing -> ${targetBriefingPath}`);

    // Step 5: Compile Web Data & Sync Portal Files
    console.log(`\n[Step 5/6] Compiling web data (build_web_data.js)...`);
    execSync(`node "${path.join(__dirname, 'build_web_data.js')}"`, { stdio: 'inherit' });

    for (const sub of ['docs', 'web']) {
      const targetDir = path.join(ROOT_DIR, sub);
      fs.mkdirSync(targetDir, { recursive: true });
      ['index.html', 'styles.css', 'app.js'].forEach(file => {
        const src = path.join(ROOT_DIR, file);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(targetDir, file));
      });
    }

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
  compileRegex
};
