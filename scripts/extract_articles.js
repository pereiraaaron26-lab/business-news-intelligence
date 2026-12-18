/**
 * Stage 2 Article Grounding, Multi-Source Clustering & SEO Schema Enrichment
 * Zero-dependency Node 18+/20+ module and CLI tool.
 *
 * Reads:  workspace/daily_inputs/vetted_feeds_YYYY-MM-DD.json (or --input <path>)
 * Writes: workspace/daily_inputs/vetted_articles_YYYY-MM-DD.json & .md
 *
 * Key guarantees:
 *   1. Re-applies latest config/sources.json exclusion & 2.5x title-weighted classification.
 *   2. Multi-source event clustering: keeps digits & short acronyms (e.g. 10, AI, EV) so
 *      paraphrased headlines ("scale back in 10 cities" vs "exit 10 smaller cities") merge.
 *   3. Exact 60% India / 40% Global default (--per-section 5 = 3 India + 2 Global).
 *   4. Automatic Open-Candidate Backfill: when a shortlisted article is sponsor-blocked,
 *      bot-blocked (401/403/429), paywalled, or snippet-only, pulls the next ranked open
 *      candidate so every section stays grounded with readable full-text stories.
 *   5. Short Candidate IDs (MKT-01, DIST-01, PROD-01, FIN-01, TECH-01, OPS-01).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { fetchAndExtractArticle } = require('./lib/schema_extractor');

const SECTION_PREFIX = {
  Marketing: 'MKT',
  Distribution_Sales: 'DIST',
  Product: 'PROD',
  Finance: 'FIN',
  Technology: 'TECH',
  Strategy_Ops: 'OPS'
};

const SECTIONS = Object.keys(SECTION_PREFIX);

const TIER_SCORE = {
  Tier1_Official: 4,
  Tier1_Editorial: 3,
  Tier2_Trade_Startup: 2,
  Tier3_Primary_Vendor: 1.5
};

const INDIA_ANCHOR_REGEX = /\b(india|indian|mumbai|delhi|ncr|bengaluru|bangalore|chennai|hyderabad|kolkata|pune|ahmedabad|gurugram|noida|surat|rbi|sebi|niti\s+aayog|pib|modi|rupee|inr|rs\.?|₹|crore|lakh|nifty|sensex|upi|ondc|dpdp|lok\s+sabha|pli|gst|tata|reliance|adani|infosys|wipro|indigo|flipkart|zomato|swiggy|blinkit|zepto|bharat|tamil\s+nadu|gujarat|karnataka|maharashtra|telangana|kerala)\b/i;
const GLOBAL_WIRE_BYLINE_REGEX = /\b(reuters|associated\s+press|afp|bloomberg|ap\s+news)\b/i;
const GLOBAL_SUBJECT_REGEX = /\b(bank\s+of\s+japan|boj|federal\s+reserve|u\.?s\.?\s+|united\s+states|new\s+york|wall\s+street|silicon\s+valley|white\s+house|european\s+union|eurozone|britain|uk|london|tokyo|japan|china|chinese|beijing|stellantis|anthropic|openai|google|meta|microsoft|amazon|nvidia|apple)\b/i;

/**
 * Reclassifies syndicated global wire / foreign-subject stories published on India feeds
 * (e.g. Reuters/ANI via ET Tech or Mint Economy) as Global when no India nexus is present.
 */
function inferStoryRegion(feedRegion, title, authorList = [], bodyText = '') {
  if (feedRegion !== 'India') return feedRegion || 'Global';
  const titleStr = String(title || '');
  const leadStr = String(bodyText || '').slice(0, 600);
  if (INDIA_ANCHOR_REGEX.test(`${titleStr} ${leadStr}`)) return 'India';

  const authorStr = Array.isArray(authorList) ? authorList.join(' ') : String(authorList || '');
  if (GLOBAL_WIRE_BYLINE_REGEX.test(authorStr) || GLOBAL_SUBJECT_REGEX.test(titleStr)) {
    return 'Global';
  }
  return feedRegion;
}

const KEEP_SHORT_TOKENS = new Set(['ai', 'ev', 'us', 'uk', 'pe', 'vc', 'ma', 'gt', 'ip', 'q1', 'q2', 'q3', 'q4', 'h1', 'h2']);

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'amid', 'after',
  'before', 'about', 'more', 'than', 'will', 'says', 'said', 'news', 'india', 'indian',
  'global', 'new', 'how', 'why', 'what', 'when', 'where', 'here', 'check', 'details',
  'report', 'reports', 'plans', 'plan', 'sets', 'makes', 'hits', 'gets', 'year', 'years',
  'crore', 'lakh', 'million', 'billion', 'percent', 'first', 'latest', 'top', 'today',
  'business', 'company', 'companies', 'market', 'markets', 'group', 'ltd', 'scale',
  'back', 'smaller', 'review', 'reset', 'operations', 'around', 'nearly', 'sources',
  'ahead', 'its', 'are', 'has', 'have', 'was', 'were', 'not', 'but', 'out', 'off', 'all',
  'additional', 'turn', 'turns', 'posts', 'jump', 'jumps', 'exit', 'exits', 'shutting', 'down'
]);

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

/**
 * Re-applies the latest config/sources.json exclusion & classification rules so even
 * historical raw feed snapshots immediately benefit from updated rules.
 */
function reapplySourceRules(items, config) {
  if (!config) return items;
  const exUrl = compileRegex(config.exclusion_rules?.url_block_regex);
  const exTitle = compileRegex(config.exclusion_rules?.title_block_regex);
  const exSum = compileRegex(config.exclusion_rules?.summary_block_regex);

  const feedLookup = new Map();
  for (const f of config.feeds || []) {
    feedLookup.set(f.name, f);
  }

  const classRules = {};
  for (const [k, v] of Object.entries(config.classification_rules || {})) {
    classRules[k] = compileRegex(v, true);
  }

  const out = [];
  for (const item of items) {
    const title = item.Title || item.title || '';
    const url = item.Url || item.url || '';
    const summary = item.Summary || item.summary || '';
    if ((exUrl && exUrl.test(url)) || (exTitle && exTitle.test(title)) || (exSum && exSum.test(summary))) {
      continue;
    }

    const feedMeta = feedLookup.get(item.Source);
    const defaultSec = feedMeta ? feedMeta.default_section : item.Category;
    const allowReclass = feedMeta ? Boolean(feedMeta.allow_reclassification) : true;

    let category = defaultSec;
    if (allowReclass) {
      if (/moneycontrol\.com\/(news\/technology|artificial-intelligence)\//i.test(url)) {
        category = 'Technology';
      } else if (/moneycontrol\.com\/news\/business\/(markets|economy)\//i.test(url)) {
        category = 'Finance';
      } else {
        let bestSec = defaultSec;
        let bestScore = 0;
        for (const [secKey, re] of Object.entries(classRules)) {
          if (!re) continue;
          const titleHits = (title.match(re) || []).length;
          const bodyHits = (`${summary} ${url}`.match(re) || []).length;
          let score = titleHits * 2.5 + bodyHits;
          if (secKey === defaultSec && score > 0) score += 0.5;
          if (score > bestScore) {
            bestScore = score;
            bestSec = secKey;
          }
        }
        category = bestSec;
      }
    }

    out.push({ ...item, Category: category });
  }
  return out;
}

function tokenizeTitle(title) {
  if (!title) return new Set();
  const tokens = String(title)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => {
      if (!t || STOPWORDS.has(t)) return false;
      if (/^\d+$/.test(t)) return true; // Keep numbers like "10", "5", "2027"
      if (KEEP_SHORT_TOKENS.has(t)) return true;
      return t.length >= 3;
    });
  return new Set(tokens);
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const tok of setA) {
    if (setB.has(tok)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

function countSharedTokens(setA, setB) {
  let words = 0;
  let numbers = 0;
  for (const tok of setA) {
    if (setB.has(tok)) {
      if (/^\d+$/.test(tok)) numbers++;
      else words++;
    }
  }
  return { total: words + numbers, words, numbers };
}

/**
 * Clusters feed items covering the same event across distinct outlets (handles paraphrases).
 */
function clusterFeedItems(items) {
  const tokenSets = items.map(it => tokenizeTitle(it.Title || it.title || ''));
  const parent = items.map((_, i) => i);

  function find(x) {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }
  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }

  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const shared = countSharedTokens(tokenSets[i], tokenSets[j]);
      if (shared.total < 3) continue;
      const sim = jaccardSimilarity(tokenSets[i], tokenSets[j]);
      // Merge on strong shared vocabulary OR shared entity/numeric anchor (e.g. Instamart + 10 + cities)
      if ((shared.total >= 3 && sim >= 0.30) || (shared.numbers >= 1 && shared.words >= 2 && sim >= 0.24)) {
        union(i, j);
      }
    }
  }

  const groups = new Map();
  for (let i = 0; i < items.length; i++) {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(items[i]);
  }

  const enriched = [];
  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    const root = find(i);
    const members = groups.get(root) || [m];
    const distinctSources = Array.from(new Set(members.map(x => x.Source || x.source)));
    const others = members
      .filter(o => (o.Url || o.url) !== (m.Url || m.url) && (o.Source || o.source) !== (m.Source || m.source))
      .slice(0, 4)
      .map(o => ({
        source: o.Source || o.source,
        region: o.Region || o.region,
        title: o.Title || o.title,
        url: o.Url || o.url,
        credibilityTier: o.CredibilityTier || o.credibilityTier
      }));

    enriched.push({
      ...m,
      _clusterId: root,
      clusterSize: distinctSources.length,
      corroboratingSources: distinctSources.filter(s => s !== (m.Source || m.source)),
      corroboratingItems: others
    });
  }

  return enriched;
}

function scoreCandidate(item) {
  const tier = TIER_SCORE[item.CredibilityTier] || 1;
  const signal = Math.min(Number(item.SignalCount || 0), 4) * 0.7;
  const corroboration = Math.min(Math.max(Number(item.clusterSize || 1) - 1, 0), 3) * 1.25;
  const openBonus = item.Paywalled ? -0.9 : 0.9;
  const directBonus = item.DiscoveryChannel === 'google_news_rss' ? -0.35 : 0.35;
  const phPenalty = item.Source === 'Product Hunt' ? -0.8 : 0;
  // Deprioritize hosts frequently bot-blocking scrapers on tie (YourStory/Reuters still kept if open via fallback)
  const wafPenalty = /^(YourStory|Reuters Business|Bloomberg|Nikkei Asia|Financial Times|WSJ US Business)$/i.test(item.Source || '') ? -0.5 : 0;
  return tier + signal + corroboration + openBonus + directBonus + phPenalty + wafPenalty;
}

function shortlistCandidates(clusteredItems, perSection = 5, indiaRatio = 0.6) {
  const indiaTarget = Math.max(1, Math.round(perSection * indiaRatio));
  const globalTarget = Math.max(1, perSection - indiaTarget);
  const usedClusters = new Set();
  const shortlisted = [];

  for (const sec of SECTIONS) {
    const pool = clusteredItems
      .filter(it => it.Category === sec)
      .sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

    const chosen = [];
    const pick = (arr, limit) => {
      for (const it of arr) {
        if (chosen.length >= perSection) break;
        if (limit !== null && chosen.filter(c => c.Region === it.Region).length >= limit) break;
        if (usedClusters.has(it._clusterId)) continue;
        usedClusters.add(it._clusterId);
        chosen.push(it);
      }
    };

    pick(pool.filter(it => it.Region === 'India'), indiaTarget);
    pick(pool.filter(it => it.Region === 'Global'), globalTarget);
    if (chosen.length < perSection) pick(pool, null);

    const prefix = SECTION_PREFIX[sec] || 'GEN';
    chosen.forEach((it, idx) => {
      const { _clusterId, ...clean } = it;
      shortlisted.push({ candidateId: `${prefix}-${String(idx + 1).padStart(2, '0')}`, ...clean });
    });
  }

  return shortlisted;
}

function buildCombinedRecord(item, extracted, candidateId) {
  const isKeywordOnlySummary = /^Keywords:/i.test(item.Summary || '');
  const mergedSummary = (isKeywordOnlySummary && extracted.description)
    ? extracted.description
    : (item.Summary || extracted.description || '');
  const finalTitle = extracted.title || item.Title;
  const effectiveRegion = inferStoryRegion(item.Region, finalTitle, extracted.author, extracted.bodyText);

  return {
    candidateId,
    category: item.Category,
    region: effectiveRegion,
    feedRegion: item.Region,
    credibilityTier: item.CredibilityTier,
    source: item.Source,
    discoveryChannel: item.DiscoveryChannel,
    signalCount: item.SignalCount,
    signalTag: item.SignalTag,
    clusterSize: item.clusterSize,
    corroboratingSources: item.corroboratingSources,
    corroboratingItems: item.corroboratingItems,
    feedTitle: item.Title,
    feedSummary: item.Summary || '',
    publishedAt: item.PublishedAt,
    rawFeedUrl: extracted.rawFeedUrl,
    resolvedUrl: extracted.resolvedUrl,
    canonicalUrl: extracted.canonicalUrl,
    fetchStatus: extracted.fetchStatus,
    httpStatus: extracted.httpStatus,
    schemaFound: extracted.schemaFound,
    schemaType: extracted.schemaType,
    title: finalTitle,
    description: mergedSummary,
    author: extracted.author,
    isBylined: extracted.isBylined,
    publisher: extracted.publisher || item.Source,
    datePublished: extracted.datePublished || item.PublishedAt,
    dateModified: extracted.dateModified || '',
    articleSection: extracted.section || '',
    keywords: extracted.keywords,
    isBlocked: Boolean(extracted.isBlocked),
    blockReasons: extracted.blockReasons || [],
    isPaywalled: Boolean(extracted.isPaywalled),
    paywallReasons: extracted.paywallReasons || [],
    isSponsored: Boolean(extracted.isSponsored),
    sponsorReasons: extracted.sponsorReasons || [],
    extractionMethod: extracted.extractionMethod,
    extractedWordCount: extracted.extractedWordCount,
    fullTextAvailable: Boolean(extracted.fullTextAvailable),
    bodyText: extracted.bodyText,
    error: extracted.error
  };
}

function isUsableRecord(rec) {
  if (rec.isSponsored || rec.isBlocked || rec.isPaywalled) return false;
  if (rec.fullTextAvailable) return true;
  // Allow official regulator releases if they extracted meaningful text (>= 60w)
  if (rec.credibilityTier === 'Tier1_Official' && rec.extractedWordCount >= 60) return true;
  return false;
}

/**
 * Enriches each section sequentially with concurrent probes + automatic backfill from
 * ranked reserve candidates whenever an item is sponsor-blocked, bot-blocked, paywalled,
 * or snippet-only — ensuring exact 60/40 balance and maximum full-text grounding.
 */
async function enrichWithBackfill(clusteredItems, options = {}) {
  const perSection = options.perSection || 5;
  const indiaRatio = options.indiaRatio || 0.6;
  const timeoutMs = options.timeoutMs || 16000;
  const maxAttemptsPerRegion = options.maxAttemptsPerRegion || 3; // extra backups per slot budget
  const log = options.log || console.log;

  const indiaTarget = Math.max(1, Math.round(perSection * indiaRatio));
  const globalTarget = Math.max(1, perSection - indiaTarget);

  const usedClusters = new Set();
  const retained = [];
  const sponsorBlocked = [];
  const skipped = [];

  for (const sec of SECTIONS) {
    const prefix = SECTION_PREFIX[sec] || 'GEN';
    const secPool = clusteredItems
      .filter(it => it.Category === sec)
      .map(it => ({
        ...it,
        _preRegion: inferStoryRegion(it.Region, it.Title, [], it.Summary || '')
      }))
      .sort((a, b) => scoreCandidate(b) - scoreCandidate(a));

    const indiaQueue = secPool.filter(it => it._preRegion === 'India');
    // Prefer native Global feeds first, then syndicated global-subject wire items
    const globalQueue = [
      ...secPool.filter(it => it.Region === 'Global'),
      ...secPool.filter(it => it.Region === 'India' && it._preRegion === 'Global')
    ];

    const regionSpecs = [
      { region: 'India', target: indiaTarget, queue: indiaQueue },
      { region: 'Global', target: globalTarget, queue: globalQueue }
    ];

    const secRetained = [];
    const reclassifiedGlobal = [];

    for (const spec of regionSpecs) {
      let accepted = 0;
      let attempts = 0;
      const attemptCap = spec.target + maxAttemptsPerRegion + 2;
      const shortDepthPool = [];
      const fallbackPool = [];

      if (spec.region === 'Global' && reclassifiedGlobal.length > 0) {
        for (const rg of reclassifiedGlobal) {
          if (accepted >= spec.target) break;
          if (isUsableRecord(rg) && rg.extractedWordCount >= 280) {
            secRetained.push(rg);
            accepted++;
            log(`  [OK-RECLASS] ${sec} | Global | ${rg.source.slice(0, 22).padEnd(22)} | FULL(${rg.extractedWordCount}w|${rg.extractionMethod})`);
          } else {
            shortDepthPool.push(rg);
          }
        }
      }

      for (const item of spec.queue) {
        if (accepted >= spec.target || attempts >= attemptCap) break;
        if (usedClusters.has(item._clusterId)) continue;
        usedClusters.add(item._clusterId);
        attempts++;

        const extracted = await fetchAndExtractArticle(item, { timeoutMs });
        const rec = buildCombinedRecord(item, extracted, `${prefix}-TMP`);

        if (rec.isSponsored) {
          sponsorBlocked.push(rec);
          log(`  [SKIP SPONSOR] ${sec} | ${spec.region} | ${rec.source} | ${rec.title.slice(0, 58)}`);
          continue;
        }

        if (spec.region === 'India' && rec.region === 'Global') {
          reclassifiedGlobal.push(rec);
          log(`  [RECLASS->GLOBAL] ${sec} | ${rec.source.slice(0, 22).padEnd(22)} | ${rec.title.slice(0, 48)} — reserving India slot`);
          continue;
        }

        if (isUsableRecord(rec)) {
          if (rec.extractedWordCount >= 280 || attempts >= attemptCap - 1) {
            secRetained.push(rec);
            accepted++;
            log(`  [OK] ${sec} | ${spec.region.padEnd(6)} | ${rec.source.slice(0, 22).padEnd(22)} | FULL(${rec.extractedWordCount}w|${rec.extractionMethod}) | schema=${rec.schemaFound ? rec.schemaType : 'none'}`);
          } else {
            shortDepthPool.push(rec);
            log(`  [SHORT-FULL] ${sec} | ${spec.region.padEnd(6)} | ${rec.source.slice(0, 22).padEnd(22)} | FULL(${rec.extractedWordCount}w) — checking deeper candidate`);
          }
        } else {
          const reason = rec.isBlocked
            ? `BOT-BLOCK(${rec.fetchStatus})`
            : rec.isPaywalled
              ? `PAYWALL(${rec.fetchStatus})`
              : `${rec.fetchStatus}(${rec.extractedWordCount}w)`;
          skipped.push(rec);
          fallbackPool.push(rec);
          log(`  [BACKFILL] ${sec} | ${spec.region.padEnd(6)} | ${rec.source.slice(0, 22).padEnd(22)} | ${reason} — trying next candidate`);
        }
      }

      // Fill any remaining slots first from short full-text articles, then non-sponsored fallbacks
      shortDepthPool.sort((a, b) => b.extractedWordCount - a.extractedWordCount);
      while (accepted < spec.target && shortDepthPool.length > 0) {
        const sd = shortDepthPool.shift();
        secRetained.push(sd);
        accepted++;
        log(`  [SHORT-KEPT] ${sec} | ${spec.region.padEnd(6)} | ${sd.source.slice(0, 22).padEnd(22)} | ${sd.extractedWordCount}w`);
      }

      fallbackPool.sort((a, b) => b.extractedWordCount - a.extractedWordCount);
      while (accepted < spec.target && fallbackPool.length > 0) {
        const fb = fallbackPool.shift();
        secRetained.push(fb);
        accepted++;
        log(`  [FALLBACK-KEPT] ${sec} | ${spec.region.padEnd(6)} | ${fb.source.slice(0, 22).padEnd(22)} | ${fb.extractedWordCount}w`);
      }
    }

    secRetained.forEach((rec, idx) => {
      rec.candidateId = `${prefix}-${String(idx + 1).padStart(2, '0')}`;
      retained.push(rec);
    });
  }

  return { retained, sponsorBlocked, skipped };
}

/**
 * Legacy fixed-shortlist enrichment helper (kept for compatibility).
 */
async function enrichShortlist(shortlisted, options = {}) {
  const concurrency = options.concurrency || 4;
  const timeoutMs = options.timeoutMs || 16000;
  const results = new Array(shortlisted.length);
  let cursor = 0;

  async function worker() {
    while (cursor < shortlisted.length) {
      const idx = cursor++;
      const item = shortlisted[idx];
      const extracted = await fetchAndExtractArticle(item, { timeoutMs });
      results[idx] = buildCombinedRecord(item, extracted, item.candidateId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, shortlisted.length) }, () => worker()));
  return {
    all: results,
    retained: results.filter(r => !r.isSponsored),
    sponsorBlocked: results.filter(r => r.isSponsored)
  };
}

function buildStats(retained, sponsorBlocked, skipped, totalRaw, clusterCount) {
  const bySection = {};
  for (const s of SECTIONS) bySection[s] = 0;
  for (const r of retained) {
    bySection[r.category] = (bySection[r.category] || 0) + 1;
  }
  const indiaCount = retained.filter(r => r.region === 'India').length;
  const globalCount = retained.filter(r => r.region === 'Global').length;
  const total = retained.length || 1;
  return {
    rawFeedItems: totalRaw,
    clustersWithCorroboration: clusterCount,
    retainedTotal: retained.length,
    sponsorBlockedTotal: sponsorBlocked.length,
    backfillSkippedTotal: skipped.length,
    botBlockedTotal: [...retained, ...skipped].filter(r => r.isBlocked).length,
    schemaFoundCount: retained.filter(r => r.schemaFound).length,
    fullTextAvailableCount: retained.filter(r => r.fullTextAvailable).length,
    paywalledCount: retained.filter(r => r.isPaywalled).length,
    bylinedCount: retained.filter(r => r.isBylined).length,
    gnewsResolvedCount: retained.filter(r => r.discoveryChannel === 'google_news_rss' && r.resolvedUrl !== r.rawFeedUrl).length,
    gnewsTotalCount: retained.filter(r => r.discoveryChannel === 'google_news_rss').length,
    regionMix: {
      India: indiaCount,
      IndiaPct: Number(((indiaCount / total) * 100).toFixed(1)),
      Global: globalCount,
      GlobalPct: Number(((globalCount / total) * 100).toFixed(1))
    },
    bySection
  };
}

function formatMarkdownReport(payload) {
  const st = payload.stats;
  const lines = [
    `# Grounded Article Candidates & SEO Schema Report (${payload.dateStamp})`,
    `Generated UTC: ${payload.generatedAt}`,
    `Raw Feeds: ${st.rawFeedItems} | Corroborated Clusters: ${st.clustersWithCorroboration} | Retained: ${st.retainedTotal} | Sponsor-Blocked: ${st.sponsorBlockedTotal} | Backfill-Skipped: ${st.backfillSkippedTotal}`,
    `Schema (JSON-LD): ${st.schemaFoundCount}/${st.retainedTotal} | Full Text: ${st.fullTextAvailableCount}/${st.retainedTotal} | Paywalled: ${st.paywalledCount} | Bot-Blocked (total tried): ${st.botBlockedTotal} | Bylined: ${st.bylinedCount}`,
    `Google News Resolved: ${st.gnewsResolvedCount}/${st.gnewsTotalCount} | Region Mix: India ${st.regionMix.India} (${st.regionMix.IndiaPct}%) / Global ${st.regionMix.Global} (${st.regionMix.GlobalPct}%)`,
    ''
  ];

  for (const sec of SECTIONS) {
    const items = payload.articles.filter(a => a.category === sec);
    lines.push(`## ${sec} (${items.length} candidates)`);
    lines.push('');
    for (const a of items) {
      const groundFlag = a.fullTextAvailable
        ? `FULL-TEXT (${a.extractedWordCount}w)`
        : a.isBlocked
          ? `BOT-BLOCKED (${a.fetchStatus})`
          : a.isPaywalled
            ? `PAYWALLED (${a.extractedWordCount}w)`
            : `SNIPPET-ONLY (${a.extractedWordCount}w)`;
      const corrob = a.corroboratingSources.length > 0 ? ` | Corroborated by: ${a.corroboratingSources.join(', ')}` : '';
      lines.push(`- **\`${a.candidateId}\` [${a.region} | ${a.credibilityTier}] ${a.title}**`);
      lines.push(`  - Source: ${a.source} | Byline: ${a.isBylined ? a.author.join(', ') : 'None'} | Schema: ${a.schemaFound ? a.schemaType : 'none'} (${a.extractionMethod}) | Grounding: ${groundFlag}${corrob}`);
      lines.push(`  - Canonical URL: ${a.canonicalUrl}`);
      if (a.canonicalUrl !== a.rawFeedUrl) {
        lines.push(`  - Feed URL: ${a.rawFeedUrl}`);
      }
    }
    lines.push('');
  }

  if (payload.sponsorBlocked && payload.sponsorBlocked.length > 0) {
    lines.push('## Blocked by Schema/HTML Sponsor Gate');
    for (const s of payload.sponsorBlocked) {
      lines.push(`- \`${s.candidateId}\` [${s.source}] ${s.title} — Reasons: ${s.sponsorReasons.join(', ')}`);
    }
    lines.push('');
  }

  return lines.join('\r\n');
}

function parseArgs(argv) {
  const opts = {
    input: null,
    output: null,
    perSection: 5,
    timeoutMs: 16000
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) opts.input = argv[++i];
    else if (arg === '--output' && argv[i + 1]) opts.output = argv[++i];
    else if (arg === '--per-section' && argv[i + 1]) opts.perSection = Math.max(1, parseInt(argv[++i], 10));
    else if (arg === '--timeout' && argv[i + 1]) opts.timeoutMs = Math.max(3000, parseInt(argv[++i], 10));
  }
  return opts;
}

function findLatestVettedFeedsFile(baseDir) {
  const dir = path.join(baseDir, 'workspace', 'daily_inputs');
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter(f => /^vetted_feeds_\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse();
  return files.length > 0 ? path.join(dir, files[0]) : null;
}

async function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = path.resolve(__dirname, '..');
  const inputPath = opts.input ? path.resolve(opts.input) : findLatestVettedFeedsFile(baseDir);
  const configPath = path.join(baseDir, 'config', 'sources.json');
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf-8')) : null;

  if (!inputPath || !fs.existsSync(inputPath)) {
    console.error('Error: Could not find a vetted_feeds_YYYY-MM-DD.json file.');
    process.exit(1);
  }

  const dateMatch = path.basename(inputPath).match(/(\d{4}-\d{2}-\d{2})/);
  const dateStamp = dateMatch ? dateMatch[1] : new Date().toISOString().split('T')[0];

  console.log(`=======================================================`);
  console.log(`  STAGE 2: SEO SCHEMA & FULL-TEXT EXTRACTOR (+BACKFILL)`);
  console.log(`  Input: ${inputPath}`);
  console.log(`  Target: ${opts.perSection}/section (60% India / 40% Global)`);
  console.log(`=======================================================\n`);

  const rawText = fs.readFileSync(inputPath, 'utf-8').replace(/^\uFEFF/, '');
  const loadedItems = JSON.parse(rawText);
  const filteredItems = reapplySourceRules(loadedItems, config);
  const clustered = clusterFeedItems(filteredItems);
  const corroboratedClusters = new Set(clustered.filter(c => c.clusterSize >= 2).map(c => c._clusterId)).size;

  console.log(`Loaded ${loadedItems.length} raw items (${loadedItems.length - filteredItems.length} dropped by updated rules) | ${corroboratedClusters} multi-source clusters.\n`);

  const { retained, sponsorBlocked, skipped } = await enrichWithBackfill(clustered, {
    perSection: opts.perSection,
    indiaRatio: 0.6,
    timeoutMs: opts.timeoutMs
  });

  const stats = buildStats(retained, sponsorBlocked, skipped, filteredItems.length, corroboratedClusters);
  const payload = {
    generatedAt: new Date().toISOString(),
    dateStamp,
    sourceFeedsFile: path.relative(baseDir, inputPath).replace(/\\/g, '/'),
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

  const outJson = opts.output
    ? path.resolve(opts.output)
    : path.join(baseDir, 'workspace', 'daily_inputs', `vetted_articles_${dateStamp}.json`);
  const outMd = outJson.replace(/\.json$/i, '.md');

  fs.mkdirSync(path.dirname(outJson), { recursive: true });
  fs.writeFileSync(outJson, JSON.stringify(payload, null, 2), 'utf-8');
  fs.writeFileSync(outMd, formatMarkdownReport(payload), 'utf-8');

  console.log(`\n=======================================================`);
  console.log(`  EXTRACTION TELEMETRY SUMMARY`);
  console.log(`  Retained: ${stats.retainedTotal} | Sponsor-Blocked: ${stats.sponsorBlockedTotal} | Backfill-Skipped: ${stats.backfillSkippedTotal}`);
  console.log(`  JSON-LD Schema Found: ${stats.schemaFoundCount}/${stats.retainedTotal}`);
  console.log(`  Full Text Available:  ${stats.fullTextAvailableCount}/${stats.retainedTotal}`);
  console.log(`  Paywalled: ${stats.paywalledCount} | Bot-Blocked (tried): ${stats.botBlockedTotal} | Bylined: ${stats.bylinedCount}`);
  console.log(`  GNews Resolved: ${stats.gnewsResolvedCount}/${stats.gnewsTotalCount}`);
  console.log(`  Region Mix: India ${stats.regionMix.India} (${stats.regionMix.IndiaPct}%) | Global ${stats.regionMix.Global} (${stats.regionMix.GlobalPct}%)`);
  console.log(`  Saved JSON: ${outJson}`);
  console.log(`  Saved MD:   ${outMd}`);
  console.log(`=======================================================`);
}

if (require.main === module) {
  runCli().catch(err => {
    console.error('Extraction failed:', err);
    process.exit(1);
  });
}

module.exports = {
  SECTION_PREFIX,
  inferStoryRegion,
  reapplySourceRules,
  clusterFeedItems,
  shortlistCandidates,
  enrichShortlist,
  enrichWithBackfill,
  buildStats,
  formatMarkdownReport
};
