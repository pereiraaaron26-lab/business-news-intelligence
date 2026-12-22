/**
 * Deterministic Briefing Provenance & Credibility Verifier
 * Zero-dependency Node 18+/20+ module and CLI tool.
 *
 * Audits any workspace/briefings/briefing_YYYY-MM-DD.md against:
 *   - workspace/daily_inputs/vetted_articles_YYYY-MM-DD.json (preferred, full text + schema)
 *   - workspace/daily_inputs/vetted_feeds_YYYY-MM-DD.json (raw feed pool)
 *
 * Checks enforced:
 *   1. Exact URL-Lock: cited href must match rawFeedUrl, resolvedUrl, or canonicalUrl.
 *   2. Anchor-vs-Href Match: catches markdown links displaying domain A while linking domain B.
 *   3. Zero Sponsored/Advertorial Content: rejects /sponsored/, SPONSOR CONTENT, or schema-flagged ads.
 *   4. Full-Text Grounding Gate: warns/flags >180w narratives backed only by snippets/paywalls.
 *   5. Numeric / Currency Claim Audit: flags currency/deal figures absent from source & corroboration text.
 *   6. Region & Section Mix Telemetry: reports 6-section coverage and India% / Global%.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeCanonicalUrl, countWords } = require('./lib/schema_extractor');

const SPONSOR_URL_REGEX = /\/(sponsored|sponsor-content|brand-connect|partner-content|paid-content|advertorial)\//i;
const SPONSOR_TEXT_REGEX = /\b(SPONSOR\s+CONTENT(\s+FROM)?|paid\s+post|advertorial|AdvertiserContentArticle)\b/i;

function extractHost(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function tokenize(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(t => t.length >= 4 && !new Set(['with', 'from', 'that', 'this', 'into', 'amid', 'over', 'after', 'story', 'strategy', 'news', 'global', 'india', 'indian', 'market', 'markets']).has(t))
  );
}

function parseBriefingStories(markdown) {
  const stories = [];
  const sections = markdown.split(/\r?\n(?=##\s+\d+\.)/);

  for (const secChunk of sections) {
    const secHead = secChunk.match(/^##\s+(\d+)\.\s+([^\r\n]+)/);
    if (!secHead) continue;
    const secNum = secHead[1];
    const secTitle = secHead[2].trim();
    if (/calibration|iteration/i.test(secTitle)) continue;

    const storyChunks = secChunk.split(/\r?\n(?=###\s+Story\s+\d+:)/);
    for (const sChunk of storyChunks) {
      const sHead = sChunk.match(/^###\s+Story\s+\d+:\s+([^\r\n]+)/);
      if (!sHead) continue;

      const headline = sHead[1].trim();
      let sourceLabel = '';
      let regionLabel = '';
      let dateLabel = '';
      let anchorText = '';
      let href = '';

      // Supports [Source | Date | URL], [Source | Region | Date | URL], or filled labels like [ET Tech | India | 2026-12-18 | URL]
      const metaLineMatch = sChunk.match(/(?:^|\r?\n)\s*[-*]?\s*\*\*\[?(?:Source[^\]\r\n]*|[^\]\r\n]*\|[^\]\r\n]*)\]?\*\*:\s*([^\r\n]+)/i);
      if (metaLineMatch) {
        const line = metaLineMatch[1];
        const parts = line.split('|').map(p => p.trim());
        sourceLabel = parts[0] || '';
        if (parts.length >= 4) {
          regionLabel = parts[1] || '';
          dateLabel = parts[2] || '';
        } else if (parts.length >= 3) {
          dateLabel = parts[1] || '';
        }
        const mdLink = line.match(/\[([^\]]*)\]\(([^)]+)\)/);
        if (mdLink) {
          anchorText = mdLink[1].trim();
          href = mdLink[2].trim();
        } else {
          const bareUrl = line.match(/(https?:\/\/\S+)/);
          if (bareUrl) {
            anchorText = bareUrl[1];
            href = bareUrl[1];
          }
        }
      }

      let narrative = '';
      const narrMatch = sChunk.match(/####\s+Comprehensive News Context & Narrative[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n####\s+The 5-Dimensional|\r?\n---|\r?\n###|$)/i);
      if (narrMatch) narrative = narrMatch[1].trim();

      let delta = '';
      const deltaMatch = sChunk.match(/1\.\s+\*\*What Changed[^\*]*\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|\r?\n---|\r?\n###|$)/i);
      if (deltaMatch) delta = deltaMatch[1].trim();

      const hasMechanism = /2\.\s+\*\*How It Changed[^\*]*\*\*:/i.test(sChunk);
      const hasImpact = /3\.\s+\*\*Strategic Impact[^\*]*\*\*:/i.test(sChunk);
      const hasLesson = /4\.\s+\*\*Core Lesson[^\*]*\*\*:/i.test(sChunk);
      const hasLateral = /5\.\s+\*\*Cross-Industry[^\*]*\*\*:/i.test(sChunk);
      const hasCanonicalLens = Boolean(delta && hasMechanism && hasImpact && hasLesson && hasLateral);

      stories.push({
        sectionNumber: secNum,
        sectionTitle: secTitle,
        headline,
        sourceLabel,
        regionLabel,
        dateLabel,
        anchorText,
        href,
        narrative,
        narrativeWordCount: countWords(narrative),
        delta,
        hasCanonicalLens
      });
    }
  }

  return stories;
}

/**
 * Extracts notable currency figures & scale amounts from text (e.g. "₹85,000", "$69.3 billion", "Rs 1.25 lakh", "₹56.7 Cr").
 */
function extractCurrencyClaims(text) {
  if (!text) return [];
  const regex = /(?:₹|\bRs\.?\s*|\bINR\s*|\$|\bUSD\s*|€|£)\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:billion|bn|million|mn|trillion|tn|crore|crores|cr|lakh|lakhs|thousand|k|b|m))?/gi;
  const rawMatches = text.match(regex) || [];
  const normalized = [];
  const seen = new Set();
  for (const m of rawMatches) {
    const clean = m.replace(/\s+/g, ' ').trim();
    const key = clean.toLowerCase().replace(/[,.\s]/g, '');
    if (!seen.has(key)) {
      seen.add(key);
      normalized.push(clean);
    }
  }
  return normalized;
}

function normalizeNumberCore(claim) {
  // Extract core digits + optional scale unit for comparison against source text
  const digitsMatch = claim.match(/\d[\d,]*(?:\.\d+)?/);
  if (!digitsMatch) return null;
  return digitsMatch[0].replace(/,/g, '');
}

function checkClaimSupported(claim, corpusText) {
  if (!corpusText) return false;
  const corpusLower = corpusText.toLowerCase();
  const corpusNoCommas = corpusLower.replace(/,/g, '');
  const claimLower = claim.toLowerCase().replace(/\s+/g, ' ').trim();
  const numCore = normalizeNumberCore(claimLower);
  if (!numCore) return true;

  // Direct substring match (comma-insensitive)
  if (corpusNoCommas.includes(claimLower.replace(/,/g, ''))) return true;

  // Flexible number + currency/unit check (handles "Rs 56.7 Cr" vs "₹56.7 crore")
  const hasRupee = /₹|\brs\.?|\binr\b/i.test(claimLower);
  const hasDollar = /\$|\busd\b/i.test(claimLower);
  const hasNum = corpusNoCommas.includes(numCore);
  if (!hasNum) return false;

  // If the number exists, check currency compatibility so "$1,500" doesn't match "₹1,500"
  if (hasRupee && /(?:₹|rs\.?|inr)\s*[\d,.]*/i.test(corpusLower)) {
    const nearRupee = new RegExp(`(?:₹|rs\\.?|inr)\\s*${numCore.replace('.', '\\.')}`, 'i');
    if (nearRupee.test(corpusNoCommas)) return true;
  }
  if (hasDollar && /(?:\$|usd)\s*[\d,.]*/i.test(corpusLower)) {
    const nearDollar = new RegExp(`(?:\\$|usd)\\s*${numCore.replace('.', '\\.')}`, 'i');
    if (nearDollar.test(corpusNoCommas)) return true;
  }
  if (!hasRupee && !hasDollar && hasNum) return true;

  return false;
}

function buildSourceIndex(articlesPayload, feedsArray) {
  const exactUrlMap = new Map();
  const canonUrlMap = new Map();
  const allRecords = [];

  if (articlesPayload && Array.isArray(articlesPayload.articles)) {
    for (const a of articlesPayload.articles) {
      const rec = {
        kind: 'article',
        title: a.title || a.feedTitle || '',
        source: a.source || a.publisher || '',
        region: a.region || '',
        category: a.category || '',
        credibilityTier: a.credibilityTier || '',
        isSponsored: Boolean(a.isSponsored),
        isBlocked: Boolean(a.isBlocked),
        isPaywalled: Boolean(a.isPaywalled),
        fullTextAvailable: Boolean(a.fullTextAvailable),
        extractedWordCount: Number(a.extractedWordCount || 0),
        rawFeedUrl: a.rawFeedUrl || '',
        resolvedUrl: a.resolvedUrl || '',
        canonicalUrl: a.canonicalUrl || '',
        corpusText: [
          a.title, a.feedTitle, a.description, a.feedSummary, a.bodyText,
          ...(Array.isArray(a.corroboratingItems) ? a.corroboratingItems.map(ci => ci.title) : [])
        ].filter(Boolean).join('\n'),
        titleTokens: tokenize(a.title || a.feedTitle || '')
      };
      allRecords.push(rec);
      for (const u of [rec.rawFeedUrl, rec.resolvedUrl, rec.canonicalUrl]) {
        if (!u) continue;
        exactUrlMap.set(u.trim(), rec);
        const norm = normalizeCanonicalUrl(u);
        if (norm) canonUrlMap.set(norm, rec);
      }
    }
  }

  if (Array.isArray(feedsArray)) {
    for (const f of feedsArray) {
      const rawUrl = (f.Url || f.url || '').trim();
      const normUrl = normalizeCanonicalUrl(rawUrl);
      if (rawUrl && exactUrlMap.has(rawUrl)) continue;
      if (normUrl && canonUrlMap.has(normUrl)) continue;

      const summary = f.Summary || f.summary || '';
      const title = f.Title || f.title || '';
      const isSponsored = SPONSOR_URL_REGEX.test(rawUrl) || SPONSOR_TEXT_REGEX.test(`${title} ${summary}`);
      const rec = {
        kind: 'feed',
        title,
        source: f.Source || f.source || '',
        region: f.Region || f.region || '',
        category: f.Category || f.category || '',
        credibilityTier: f.CredibilityTier || f.credibilityTier || '',
        isSponsored,
        isPaywalled: Boolean(f.Paywalled ?? f.paywalled),
        fullTextAvailable: false,
        extractedWordCount: countWords(summary),
        rawFeedUrl: rawUrl,
        resolvedUrl: rawUrl,
        canonicalUrl: normUrl,
        corpusText: `${title}\n${summary}`,
        titleTokens: tokenize(title)
      };
      allRecords.push(rec);
      if (rawUrl) exactUrlMap.set(rawUrl, rec);
      if (normUrl) canonUrlMap.set(normUrl, rec);
    }
  }

  return { exactUrlMap, canonUrlMap, allRecords };
}

function findFuzzyRecord(headline, allRecords) {
  const hTokens = tokenize(headline);
  let best = null;
  let bestScore = 0;
  for (const rec of allRecords) {
    let overlap = 0;
    for (const t of hTokens) {
      if (rec.titleTokens.has(t)) overlap++;
    }
    const score = overlap / Math.max(Math.min(hTokens.size, rec.titleTokens.size), 1);
    if (overlap >= 2 && score > bestScore) {
      bestScore = score;
      best = rec;
    }
  }
  return bestScore >= 0.4 ? best : null;
}

/**
 * Verifies a markdown briefing string against enriched articles and raw feeds.
 */
function verifyBriefingMarkdown(markdown, articlesPayload = null, feedsArray = null) {
  const stories = parseBriefingStories(markdown);
  const { exactUrlMap, canonUrlMap, allRecords } = buildSourceIndex(articlesPayload, feedsArray);

  const errors = [];
  const warnings = [];
  const storyReports = [];

  if (stories.length === 0) {
    errors.push('[NO_STORIES_PARSED] Briefing contains 0 parseable stories (missing section/story headers).');
  }

  // Check Executive Synthesis completeness if present
  const execMatch = markdown.match(/##\s+Executive Synthesis:[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n---|\r?\n##\s+1\.)/i);
  if (execMatch) {
    const execBody = execMatch[1].trim();
    const themeBullets = execBody.match(/^\d+\.\s+\*\*[^*]+\*\*:/gm) || [];
    if (themeBullets.length < 3) {
      warnings.push(`[INCOMPLETE_SYNTHESIS] Executive Synthesis has ${themeBullets.length}/3 macro themes.`);
    }
    if (execBody && !/[.!?'"”)]$/.test(execBody)) {
      warnings.push('[TRUNCATED_SYNTHESIS] Executive Synthesis appears truncated mid-sentence.');
    }
  }

  for (let i = 0; i < stories.length; i++) {
    const s = stories[i];
    const label = `Story ${i + 1} (${s.headline.slice(0, 52)})`;
    const findings = [];

    // 1. Anchor-vs-Href domain check
    if (s.anchorText && s.href && /^https?:\/\//i.test(s.anchorText) && /^https?:\/\//i.test(s.href)) {
      const anchorHost = extractHost(s.anchorText);
      const hrefHost = extractHost(s.href);
      if (anchorHost && hrefHost && anchorHost !== hrefHost) {
        const msg = `[ANCHOR_HREF_MISMATCH] ${label}: anchor displays '${anchorHost}' but href links to '${hrefHost}'`;
        errors.push(msg);
        findings.push(msg);
      }
    }

    // 2. Exact URL-Lock lookup
    const normHref = normalizeCanonicalUrl(s.href);
    let matched = exactUrlMap.get(s.href) || null;
    let urlMatchType = matched ? 'exact' : 'none';

    if (!matched && normHref && canonUrlMap.has(normHref)) {
      matched = canonUrlMap.get(normHref);
      urlMatchType = 'canonical';
      const msg = `[URL_NORMALIZED_DIFF] ${label}: href matches canonical URL after stripping tracking params (feed: ${matched.rawFeedUrl})`;
      warnings.push(msg);
      findings.push(msg);
    }

    if (!matched) {
      const msg = `[URL_NOT_IN_SOURCES] ${label}: URL not found in raw feeds or extracted articles -> ${s.href || '(missing)'}`;
      errors.push(msg);
      findings.push(msg);
    }

    // Fallback fuzzy lookup strictly for sponsor & numeric-conflict auditing
    const auditRecord = matched || findFuzzyRecord(s.headline, allRecords);

    // 3. Sponsor / Advertorial check
    if (SPONSOR_URL_REGEX.test(s.href) || (auditRecord && auditRecord.isSponsored)) {
      const msg = `[SPONSOR_CONTENT] ${label}: story originates from sponsored/advertorial content (${auditRecord ? auditRecord.rawFeedUrl : s.href})`;
      errors.push(msg);
      findings.push(msg);
    }

    // 3b. Canonical 5-D Strategic Lens header check
    if (!s.hasCanonicalLens) {
      const msg = `[NON_CANONICAL_LENS] ${label}: 5-D Lens must use the exact numbered headers (1. What Changed (The Delta), 2. How It Changed (The Mechanism), 3. Strategic Impact, 4. Core Lesson, 5. Cross-Industry Application).`;
      errors.push(msg);
      findings.push(msg);
    }

    // 4. Full-text grounding gate (over-expansion on snippets vs under-expansion on rich full text)
    if (auditRecord && !auditRecord.fullTextAvailable && s.narrativeWordCount > 180) {
      const reason = auditRecord.isBlocked ? 'bot-blocked' : (auditRecord.isPaywalled ? 'paywalled' : `snippet-only (${auditRecord.extractedWordCount}w)`);
      const msg = `[UNGROUNDED_LENGTH] ${label}: Phase A narrative is ${s.narrativeWordCount}w, but source is ${reason}`;
      warnings.push(msg);
      findings.push(msg);
    } else if (auditRecord && auditRecord.fullTextAvailable) {
      const minExpected = auditRecord.extractedWordCount >= 350
        ? 250
        : (auditRecord.extractedWordCount >= 220 ? Math.floor(auditRecord.extractedWordCount * 0.72) : 0);
      if (minExpected > 0 && s.narrativeWordCount < minExpected) {
        const msg = `[SHALLOW_NARRATIVE] ${label}: Phase A narrative is ${s.narrativeWordCount}w (< ${minExpected}w target despite ${auditRecord.extractedWordCount}w full text)`;
        warnings.push(msg);
        findings.push(msg);
      }
    }

    // 5. Currency & numeric claim check against matched/fuzzy source corpus
    const claims = extractCurrencyClaims(`${s.narrative}\n${s.delta}`);
    const unverifiedClaims = [];
    if (auditRecord && claims.length > 0) {
      for (const claim of claims) {
        if (!checkClaimSupported(claim, auditRecord.corpusText)) {
          unverifiedClaims.push(claim);
        }
      }
      if (unverifiedClaims.length > 0) {
        const msg = `[UNVERIFIED_NUMBERS] ${label}: figures not found in source text -> ${unverifiedClaims.join(', ')}`;
        warnings.push(msg);
        findings.push(msg);
      }
    }

    storyReports.push({
      index: i + 1,
      section: s.sectionTitle,
      headline: s.headline,
      url: s.href,
      urlMatchType,
      matchedSource: auditRecord ? auditRecord.source : null,
      matchedRegion: (auditRecord && auditRecord.region) || s.regionLabel || 'Unknown',
      fullTextAvailable: auditRecord ? auditRecord.fullTextAvailable : false,
      narrativeWordCount: s.narrativeWordCount,
      currencyClaimsChecked: claims.length,
      unverifiedNumbers: unverifiedClaims,
      findings
    });
  }

  const indiaCount = storyReports.filter(r => /^india$/i.test(r.matchedRegion)).length;
  const globalCount = storyReports.filter(r => /^global$/i.test(r.matchedRegion)).length;
  const total = storyReports.length || 1;
  const indiaPct = Number(((indiaCount / total) * 100).toFixed(1));
  const globalPct = Number(((globalCount / total) * 100).toFixed(1));

  if (storyReports.length >= 8 && (globalPct < 30 || globalPct > 50)) {
    warnings.push(`[REGION_MIX_DRIFT] Region mix is India ${indiaCount} (${indiaPct}%) / Global ${globalCount} (${globalPct}%), outside target 60/40 band (30-50% Global)`);
  }

  const allWords = storyReports.map(r => r.narrativeWordCount);
  const fullTextReports = storyReports.filter(r => r.fullTextAvailable);
  const averageNarrativeWordCount = storyReports.length
    ? Math.round(allWords.reduce((a, b) => a + b, 0) / storyReports.length)
    : 0;
  const averageFullTextWordCount = fullTextReports.length
    ? Math.round(fullTextReports.reduce((a, r) => a + r.narrativeWordCount, 0) / fullTextReports.length)
    : 0;
  const shallowNarrativeCount = storyReports.filter(r => r.findings.some(f => f.startsWith('[SHALLOW_NARRATIVE]'))).length;

  return {
    passed: errors.length === 0,
    totalStories: storyReports.length,
    errorCount: errors.length,
    warningCount: warnings.length,
    exactUrlMatches: storyReports.filter(r => r.urlMatchType === 'exact').length,
    canonicalUrlMatches: storyReports.filter(r => r.urlMatchType === 'canonical').length,
    missingUrls: storyReports.filter(r => r.urlMatchType === 'none').length,
    depthMetrics: {
      averageNarrativeWordCount,
      averageFullTextWordCount,
      fullTextStories: fullTextReports.length,
      shallowNarrativeCount
    },
    regionMix: {
      India: indiaCount,
      IndiaPct: indiaPct,
      Global: globalCount,
      GlobalPct: globalPct
    },
    errors,
    warnings,
    stories: storyReports
  };
}

function parseArgs(argv) {
  const opts = { briefing: null, articles: null, feeds: null, strict: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--briefing' && argv[i + 1]) opts.briefing = argv[++i];
    else if (a === '--articles' && argv[i + 1]) opts.articles = argv[++i];
    else if (a === '--feeds' && argv[i + 1]) opts.feeds = argv[++i];
    else if (a === '--strict') opts.strict = true;
    else if (a === '--json') opts.json = true;
  }
  return opts;
}

function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const baseDir = path.resolve(__dirname, '..');

  let briefingPath = opts.briefing ? path.resolve(opts.briefing) : null;
  if (!briefingPath) {
    const bDir = path.join(baseDir, 'workspace', 'briefings');
    const files = fs.existsSync(bDir)
      ? fs.readdirSync(bDir).filter(f => /^briefing_\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse()
      : [];
    if (files.length === 0) {
      console.error('Error: No briefing markdown file found.');
      process.exit(1);
    }
    briefingPath = path.join(bDir, files[0]);
  }

  const dateMatch = path.basename(briefingPath).match(/(\d{4}-\d{2}-\d{2})/);
  const dateStamp = dateMatch ? dateMatch[1] : null;
  const inputsDir = path.join(baseDir, 'workspace', 'daily_inputs');

  const articlesPath = opts.articles
    ? path.resolve(opts.articles)
    : (dateStamp && fs.existsSync(path.join(inputsDir, `vetted_articles_${dateStamp}.json`))
      ? path.join(inputsDir, `vetted_articles_${dateStamp}.json`)
      : null);

  const feedsPath = opts.feeds
    ? path.resolve(opts.feeds)
    : (dateStamp && fs.existsSync(path.join(inputsDir, `vetted_feeds_${dateStamp}.json`))
      ? path.join(inputsDir, `vetted_feeds_${dateStamp}.json`)
      : null);

  const markdown = fs.readFileSync(briefingPath, 'utf-8');
  const articlesPayload = articlesPath && fs.existsSync(articlesPath)
    ? JSON.parse(fs.readFileSync(articlesPath, 'utf-8').replace(/^\uFEFF/, ''))
    : null;
  const feedsArray = feedsPath && fs.existsSync(feedsPath)
    ? JSON.parse(fs.readFileSync(feedsPath, 'utf-8').replace(/^\uFEFF/, ''))
    : null;

  const report = verifyBriefingMarkdown(markdown, articlesPayload, feedsArray);

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=======================================================`);
    console.log(`  BRIEFING VERIFICATION REPORT`);
    console.log(`  Briefing: ${briefingPath}`);
    console.log(`  Articles: ${articlesPath || '(none)'}`);
    console.log(`  Feeds:    ${feedsPath || '(none)'}`);
    console.log(`=======================================================`);
    console.log(`Status:       ${report.passed ? 'PASS' : 'FAIL'}`);
    console.log(`Stories:      ${report.totalStories} (Exact URLs: ${report.exactUrlMatches}, Canonical: ${report.canonicalUrlMatches}, Missing: ${report.missingUrls})`);
    console.log(`Errors:       ${report.errorCount} | Warnings: ${report.warningCount}`);
    console.log(`Depth:        Avg ${report.depthMetrics.averageNarrativeWordCount}w | Full-Text Avg ${report.depthMetrics.averageFullTextWordCount}w (${report.depthMetrics.shallowNarrativeCount} shallow)`);
    console.log(`Region Mix:   India ${report.regionMix.India} (${report.regionMix.IndiaPct}%) | Global ${report.regionMix.Global} (${report.regionMix.GlobalPct}%)`);

    if (report.errors.length > 0) {
      console.log(`\nERRORS:`);
      for (const e of report.errors) console.log(`  ✗ ${e}`);
    }
    if (report.warnings.length > 0) {
      console.log(`\nWARNINGS:`);
      for (const w of report.warnings) console.log(`  ! ${w}`);
    }
    console.log(`=======================================================`);
  }

  if (opts.strict && !report.passed) {
    process.exit(1);
  }
}

if (require.main === module) {
  runCli();
}

module.exports = {
  verifyBriefingMarkdown,
  parseBriefingStories,
  extractCurrencyClaims
};
