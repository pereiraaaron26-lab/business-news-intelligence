/**
 * Technical SEO Schema & Article Grounding Extractor (Zero-Dependency, Node 18+/20+)
 *
 * Extracts structured metadata embedded by Tier-1 publishers for search engines:
 *   1. JSON-LD (application/ld+json): NewsArticle, ReportageNewsArticle,
 *      AnalysisNewsArticle, Article, BlogPosting, AdvertiserContentArticle (@graph aware)
 *   2. <link rel="canonical"> (order-insensitive, relative-URL safe, tracking-param stripped)
 *   3. OpenGraph / Twitter / Article meta tags (og:*, article:*, twitter:*, name="author")
 *   4. Clean editorial body extraction (JSON-LD articleBody -> <article>/<main> <p> -> meta fallback)
 *   5. Dual sponsor/advertorial detection & paywall detection (isAccessibleForFree / hasPart)
 *   6. Google News RSS article URL resolver (dotsplash batchexecute Fbv4je with graceful fallback)
 *
 * Note: Never attempts to bypass paywalls or access controls; paywalled or blocked
 * pages are explicitly flagged with isPaywalled=true and fullTextAvailable=false.
 */

'use strict';

const DEFAULT_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9'
};

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'msclkid', 'mc_cid', 'mc_eid',
  'igshid', 'ref', 'ref_src', 'ref_url', 'oc', 'sr_share', 'taid'
]);

const KNOWN_PAYWALL_DOMAINS = /(^|\.)(wsj\.com|ft\.com|bloomberg\.com|asia\.nikkei\.com|economist\.com|barrons\.com|theinformation\.com|hbr\.org)$/i;

const SPONSOR_URL_REGEX = /\/(sponsored|sponsor-content|brand-connect|brandconnect|partner-content|paid-content|advertorial|native-ads?|et-spotlight|spotlight)\//i;
const SPONSOR_TYPE_REGEX = /(AdvertiserContentArticle|SponsoredContent|SponsoredArticle)/i;
const SPONSOR_AUTHOR_REGEX = /(sponsor\s*content|brand\s*studio|brand\s*labs?|brand\s*voice|partner\s*studio|brand\s*connect|paid\s*post|advertorial|promoted\s*by|sponsored\s*feature|et\s*spotlight|hbr\s*sponsor|commercial\s*team|branded\s*content)/i;
const SPONSOR_TEXT_REGEX = /\b(sponsor\s+content(\s+from)?|sponsored\s+by|paid\s+content|paid\s+post|advertorial|partner\s+content|brand\s+connect|in\s+association\s+with|presented\s+by\s+[A-Z])\b/i;

const PAYWALL_TEXT_REGEX = /(subscribe\s+to\s+continue\s+reading|already\s+a\s+subscriber\?\s*sign\s+in|you['’]ve\s+reached\s+your\s+(free\s+)?article\s+limit|this\s+article\s+is\s+for\s+subscribers\s+only|unlock\s+this\s+article|sign\s+in\s+to\s+read\s+the\s+full)/i;

const SITE_BOILERPLATE_META_REGEX = /(securities and exchange board of india is made for protect|press information bureau\s*\(pib\)\s*is the nodal agency|reserve bank of india\s*-\s*press releases)/i;

const BOILERPLATE_PARA_REGEX = /^(read\s+(also|more)|also\s+read|follow\s+us\s+on|download\s+the\s+|subscribe\s+to\s+|sign\s+up\s+for\s+|copyright\s*©|all\s+rights\s+reserved|cookie\s+policy|terms\s+of\s+(use|service)|join\s+our\s+(whatsapp|telegram)|click\s+here\s+to|related\s+stories?|recommended\s+for\s+you|advertisement|story\s+continues\s+below)/i;

const ARTICLE_SCHEMA_TYPES = new Set([
  'NewsArticle',
  'ReportageNewsArticle',
  'AnalysisNewsArticle',
  'BackgroundNewsArticle',
  'OpinionNewsArticle',
  'Article',
  'TechArticle',
  'BlogPosting',
  'AdvertiserContentArticle',
  'ScholarlyArticle'
]);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201D', ldquo: '\u201C',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', trade: '\u2122',
  copy: '\u00A9', reg: '\u00AE', rs: '\u20B9', inr: '\u20B9'
};

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&([a-zA-Z]+);/g, (m, name) => {
      const low = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, low) ? NAMED_ENTITIES[low] : m;
    });
}

function stripTagsAndClean(raw) {
  if (!raw) return '';
  // Unwrap CDATA BEFORE stripping HTML tags so <![CDATA[...]]> content is never deleted
  const unwrapped = String(raw).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const withoutBlocks = unwrapped
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const text = decodeHtmlEntities(withoutBlocks.replace(/<[^>]+>/g, ' '));
  return text.replace(/\s+/g, ' ').trim();
}

function normalizeCanonicalUrl(rawUrl, baseUrl = '') {
  if (!rawUrl) return '';
  let candidate = decodeHtmlEntities(String(rawUrl)).trim();
  if (!candidate || candidate.startsWith('javascript:') || candidate.startsWith('mailto:')) return '';
  try {
    const parsed = baseUrl ? new URL(candidate, baseUrl) : new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    for (const key of Array.from(parsed.searchParams.keys())) {
      const low = key.toLowerCase();
      if (TRACKING_PARAMS.has(low) || low.startsWith('utm_')) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function parseAttributes(tagText) {
  const attrs = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m;
  while ((m = re.exec(tagText)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : m[4]);
    attrs[key] = decodeHtmlEntities(val || '').trim();
  }
  return attrs;
}

function flattenJsonLdNodes(parsed, out = []) {
  if (!parsed) return out;
  if (Array.isArray(parsed)) {
    for (const item of parsed) flattenJsonLdNodes(item, out);
    return out;
  }
  if (typeof parsed === 'object') {
    out.push(parsed);
    if (Array.isArray(parsed['@graph'])) {
      flattenJsonLdNodes(parsed['@graph'], out);
    }
  }
  return out;
}

function getSchemaTypes(node) {
  const raw = node && node['@type'];
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : [raw];
  return arr.map(t => String(t).replace(/^https?:\/\/schema\.org\//i, '').trim()).filter(Boolean);
}

function parseAuthorField(authorField) {
  if (!authorField) return [];
  const list = Array.isArray(authorField) ? authorField : [authorField];
  const names = [];
  for (const a of list) {
    if (typeof a === 'string') {
      const c = stripTagsAndClean(a);
      if (c) names.push(c);
    } else if (a && typeof a === 'object') {
      const name = stripTagsAndClean(a.name || a.alternateName || '');
      if (name) names.push(name);
    }
  }
  return Array.from(new Set(names));
}

function parsePublisherField(pubField) {
  if (!pubField) return '';
  if (typeof pubField === 'string') return stripTagsAndClean(pubField);
  if (typeof pubField === 'object') return stripTagsAndClean(pubField.name || '');
  return '';
}

function parseKeywordsField(kwField) {
  if (!kwField) return [];
  const items = Array.isArray(kwField) ? kwField : String(kwField).split(',');
  return Array.from(new Set(items.map(k => stripTagsAndClean(k)).filter(k => k && k.length < 80))).slice(0, 20);
}

function parseBooleanish(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'false' || low === '0' || low === 'no') return false;
    if (low === 'true' || low === '1' || low === 'yes') return true;
  }
  return null;
}

function extractBodyFromHtmlContainers(html) {
  const cleaned = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    // Strip only small UI/search/newsletter forms — preserve ASP.NET full-page <form> wrappers (SEBI, PIB)
    .replace(/<form\b[^>]*>[\s\S]{0,2000}?<\/form>/gi, ' ')
    .replace(/<figure[\s\S]*?<\/figure>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');

  // Prefer <article>, then <main>, then gov/editorial content sections, then full document
  let scope = '';
  const articleMatches = cleaned.match(/<article\b[^>]*>[\s\S]*?<\/article>/gi) || [];
  if (articleMatches.length > 0) {
    // Pick the longest <article> block to avoid teaser cards
    scope = articleMatches.sort((a, b) => b.length - a.length)[0];
  } else {
    const mainMatch = cleaned.match(/<main\b[^>]*>[\s\S]*?<\/main>/i);
    if (mainMatch) {
      scope = mainMatch[0];
    } else {
      const govSection = cleaned.match(/<div\b[^>]*(?:id=["'](?:main_section|member-wrapper|content|pr_content|dvContent|innerText)["']|class=["'][^"']*(?:innertxt|article[-_]?body|story[-_]?body|main[-_]?section|press[-_]?release)[^"']*["'])[^>]*>[\s\S]*?<\/div>/i);
      scope = govSection ? govSection[0] : cleaned;
    }
  }

  const pMatches = scope.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
  const paragraphs = [];
  const seen = new Set();

  for (const pHtml of pMatches) {
    const txt = stripTagsAndClean(pHtml);
    if (txt.length < 40) continue;
    if (BOILERPLATE_PARA_REGEX.test(txt)) continue;
    const norm = txt.toLowerCase().slice(0, 80);
    if (seen.has(norm)) continue;
    seen.add(norm);
    paragraphs.push(txt);
  }

  // Fallback to full document <p> tags if scoped block had almost nothing
  if (paragraphs.join(' ').split(/\s+/).filter(Boolean).length < 100 && scope !== cleaned) {
    const docMatches = cleaned.match(/<p\b[^>]*>[\s\S]*?<\/p>/gi) || [];
    for (const pHtml of docMatches) {
      const txt = stripTagsAndClean(pHtml);
      if (txt.length < 55) continue;
      if (BOILERPLATE_PARA_REGEX.test(txt)) continue;
      const norm = txt.toLowerCase().slice(0, 80);
      if (seen.has(norm)) continue;
      seen.add(norm);
      paragraphs.push(txt);
    }
  }

  return paragraphs.join('\n\n');
}

function countWords(text) {
  if (!text) return 0;
  return String(text).trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Fallback extractor for Next.js SSR newsrooms (e.g., ET Retail, ET BrandEquity, ET Infra)
 * that embed full article body text inside <script id="__NEXT_DATA__"> instead of <p> tags.
 */
function extractBodyFromNextData(html) {
  const m = String(html).match(/<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return '';
  let data;
  try {
    data = JSON.parse(m[1].trim());
  } catch {
    return '';
  }

  const BODY_KEY_RE = /^(body|story|story_?body|article_?body|article_?text|content|full_?text|text|description|html|summary)$/i;
  const SKIP_KEY_RE = /(menu|header|footer|nav|related|recommend|trending|adslot|ads|cookie|privacy|disclaimer|comment|faq|sidebar|breadcrumb|ticker|widget)/i;
  const candidates = [];

  function walk(node, keyPath = '', depth = 0) {
    if (!node || depth > 12) return;
    if (typeof node === 'string') {
      const lastKey = keyPath.split('.').pop() || '';
      if (!BODY_KEY_RE.test(lastKey)) return;
      if (SKIP_KEY_RE.test(keyPath)) return;
      const cleaned = stripTagsAndClean(node);
      const wc = countWords(cleaned);
      if (wc >= 60) {
        candidates.push({ text: cleaned, wc, key: lastKey, path: keyPath });
      }
      return;
    }
    if (Array.isArray(node)) {
      // Handle arrays of paragraph objects or strings (common in Next.js CMS blocks)
      if (node.length >= 2 && node.every(el => typeof el === 'string')) {
        const lastKey = keyPath.split('.').pop() || '';
        if (!SKIP_KEY_RE.test(keyPath) && /^(paragraphs?|body|content|blocks?|story)$/i.test(lastKey)) {
          const joined = node.map(stripTagsAndClean).filter(s => s.length >= 30 && !BOILERPLATE_PARA_REGEX.test(s)).join('\n\n');
          const wc = countWords(joined);
          if (wc >= 80) candidates.push({ text: joined, wc, key: lastKey, path: keyPath });
        }
      }
      for (let i = 0; i < Math.min(node.length, 80); i++) {
        walk(node[i], `${keyPath}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        if (SKIP_KEY_RE.test(k)) continue;
        walk(v, keyPath ? `${keyPath}.${k}` : k, depth + 1);
      }
    }
  }

  walk(data);
  if (candidates.length === 0) return '';

  // Prioritize keys explicitly named articleBody/story/body over generic description/content
  candidates.sort((a, b) => {
    const bonusA = /^(article_?body|story_?body|story|body)$/i.test(a.key) ? 200 : 0;
    const bonusB = /^(article_?body|story_?body|story|body)$/i.test(b.key) ? 200 : 0;
    return (b.wc + bonusB) - (a.wc + bonusA);
  });

  // Return clean text from best candidate, filtering out huge serialized JSON strings
  const best = candidates.find(c => c.wc <= 4000 && !c.text.startsWith('{'));
  return best ? best.text : '';
}

/**
 * Parses JSON-LD, <link rel="canonical">, OpenGraph/meta tags, and body text from raw HTML.
 */
function extractSeoSchema(html, pageUrl = '') {
  const result = {
    schemaFound: false,
    schemaType: null,
    canonicalUrl: '',
    title: '',
    description: '',
    author: [],
    isBylined: false,
    publisher: '',
    datePublished: '',
    dateModified: '',
    section: '',
    keywords: [],
    isAccessibleForFree: null,
    paywallCssSelector: null,
    hasPartRestricted: null,
    og: {},
    meta: {},
    articleBodyFromSchema: '',
    bodyText: '',
    extractedWordCount: 0,
    fullTextAvailable: false,
    extractionMethod: 'none',
    isSponsored: false,
    sponsorReasons: [],
    isPaywalled: false,
    paywallReasons: []
  };

  if (!html || typeof html !== 'string') return result;

  // 1. Parse <link rel="canonical">
  const linkTags = html.match(/<link\b[^>]*>/gi) || [];
  for (const tag of linkTags) {
    const attrs = parseAttributes(tag);
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (rel.includes('canonical') && attrs.href) {
      const norm = normalizeCanonicalUrl(attrs.href, pageUrl);
      if (norm) {
        result.canonicalUrl = norm;
        break;
      }
    }
  }

  // 2. Parse <meta> OpenGraph, Twitter, and Article tags
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  const metaAuthors = [];
  const metaTagsList = [];
  for (const tag of metaTags) {
    const attrs = parseAttributes(tag);
    const key = (attrs.property || attrs.name || '').toLowerCase();
    const val = attrs.content || '';
    if (!key || !val) continue;

    if (key.startsWith('og:') || key.startsWith('article:') || key.startsWith('twitter:')) {
      if (!result.og[key]) result.og[key] = val;
    } else {
      if (!result.meta[key]) result.meta[key] = val;
    }

    if (key === 'article:author' || key === 'author' || key === 'parsely-author' || key === 'byl') {
      const cleanA = stripTagsAndClean(val);
      if (cleanA && !/^https?:\/\//i.test(cleanA)) metaAuthors.push(cleanA);
    }
    if (key === 'article:tag' || key === 'news_keywords' || key === 'keywords') {
      for (const kw of val.split(',')) {
        const cleanK = stripTagsAndClean(kw);
        if (cleanK && cleanK.length < 80) metaTagsList.push(cleanK);
      }
    }
  }

  // 3. Parse all <script type="application/ld+json"> blocks
  const jsonLdNodes = [];
  const ldRegex = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRegex.exec(html)) !== null) {
    const rawJson = ldMatch[1]
      .replace(/^\s*<!--/, '')
      .replace(/-->\s*$/, '')
      .replace(/^\s*\/\*<!\[CDATA\[\*\//, '')
      .replace(/\/\*\]\]>\*\/\s*$/, '')
      .trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      flattenJsonLdNodes(parsed, jsonLdNodes);
    } catch {
      // Retry after decoding HTML entities or stripping control chars
      try {
        const sanitized = decodeHtmlEntities(rawJson).replace(/[\u0000-\u001F\u007F]/g, ' ');
        const parsed = JSON.parse(sanitized);
        flattenJsonLdNodes(parsed, jsonLdNodes);
      } catch {
        // Ignore unparseable JSON-LD block
      }
    }
  }

  let bestNode = null;
  let bestNodeTypes = [];
  let bestScore = -1;
  for (const node of jsonLdNodes) {
    const types = getSchemaTypes(node);
    const matching = types.filter(t => ARTICLE_SCHEMA_TYPES.has(t));
    if (matching.length === 0) continue;
    let score = matching.some(t => /NewsArticle|AdvertiserContentArticle/i.test(t)) ? 10 : 5;
    if (node.articleBody) score += 8;
    if (node.author) score += 3;
    if (node.datePublished) score += 2;
    if (score > bestScore) {
      bestScore = score;
      bestNode = node;
      bestNodeTypes = types;
    }
  }

  if (bestNode) {
    result.schemaFound = true;
    result.schemaType = bestNodeTypes.find(t => ARTICLE_SCHEMA_TYPES.has(t)) || bestNodeTypes[0];
    result.title = stripTagsAndClean(bestNode.headline || bestNode.alternativeHeadline || '');
    result.description = stripTagsAndClean(bestNode.description || '');
    result.author = parseAuthorField(bestNode.author);
    result.publisher = parsePublisherField(bestNode.publisher);
    result.datePublished = bestNode.datePublished ? String(bestNode.datePublished).trim() : '';
    result.dateModified = bestNode.dateModified ? String(bestNode.dateModified).trim() : '';
    const secRaw = Array.isArray(bestNode.articleSection) ? bestNode.articleSection[0] : bestNode.articleSection;
    result.section = stripTagsAndClean(secRaw || '');
    result.keywords = parseKeywordsField(bestNode.keywords);
    result.isAccessibleForFree = parseBooleanish(bestNode.isAccessibleForFree);

    if (bestNode.articleBody) {
      result.articleBodyFromSchema = stripTagsAndClean(bestNode.articleBody);
    }

    if (!result.canonicalUrl && bestNode.mainEntityOfPage) {
      const mId = typeof bestNode.mainEntityOfPage === 'string'
        ? bestNode.mainEntityOfPage
        : (bestNode.mainEntityOfPage['@id'] || bestNode.mainEntityOfPage.url || '');
      const norm = normalizeCanonicalUrl(mId, pageUrl);
      if (norm) result.canonicalUrl = norm;
    }

    // Check hasPart paywall markers (supports single object or array)
    const parts = Array.isArray(bestNode.hasPart) ? bestNode.hasPart : (bestNode.hasPart ? [bestNode.hasPart] : []);
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const partFree = parseBooleanish(part.isAccessibleForFree);
      if (partFree === false) {
        result.hasPartRestricted = true;
        if (part.cssSelector) result.paywallCssSelector = String(part.cssSelector);
      }
    }

    // Check sponsor flags directly on schema node
    if (SPONSOR_TYPE_REGEX.test(result.schemaType || '')) {
      result.isSponsored = true;
      result.sponsorReasons.push(`json-ld:@type=${result.schemaType}`);
    }
    if (bestNode.sponsor) {
      result.isSponsored = true;
      result.sponsorReasons.push('json-ld:sponsor-field');
    }
  }

  // Fallback canonical / title / description / author / date from OpenGraph & meta tags
  if (!result.canonicalUrl && result.og['og:url']) {
    result.canonicalUrl = normalizeCanonicalUrl(result.og['og:url'], pageUrl);
  }
  if (!result.canonicalUrl && pageUrl) {
    result.canonicalUrl = normalizeCanonicalUrl(pageUrl);
  }
  if (!result.title) {
    const titleTagMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    result.title = stripTagsAndClean(result.og['og:title'] || result.og['twitter:title'] || (titleTagMatch ? titleTagMatch[1] : ''));
  }
  if (!result.description) {
    result.description = stripTagsAndClean(result.og['og:description'] || result.meta['description'] || result.og['twitter:description'] || '');
  }
  if (result.author.length === 0 && metaAuthors.length > 0) {
    result.author = Array.from(new Set(metaAuthors));
  }
  result.isBylined = result.author.length > 0;
  if (!result.publisher && result.og['og:site_name']) {
    result.publisher = stripTagsAndClean(result.og['og:site_name']);
  }
  if (!result.datePublished) {
    result.datePublished = result.og['article:published_time'] || result.meta['publish-date'] || result.meta['pubdate'] || '';
  }
  if (!result.dateModified) {
    result.dateModified = result.og['article:modified_time'] || result.meta['last-modified'] || '';
  }
  if (!result.section && result.og['article:section']) {
    result.section = stripTagsAndClean(result.og['article:section']);
  }
  if (result.keywords.length === 0 && metaTagsList.length > 0) {
    result.keywords = Array.from(new Set(metaTagsList)).slice(0, 20);
  }

  // 4. Body extraction (tiered: JSON-LD articleBody -> HTML <article>/<main> -> Next.js __NEXT_DATA__ -> meta description)
  const schemaBodyWords = countWords(result.articleBodyFromSchema);
  if (schemaBodyWords >= 120) {
    result.bodyText = result.articleBodyFromSchema;
    result.extractionMethod = 'json-ld';
  } else {
    const htmlBody = extractBodyFromHtmlContainers(html);
    const htmlBodyWords = countWords(htmlBody);
    if (htmlBodyWords > schemaBodyWords && htmlBodyWords >= 80) {
      result.bodyText = htmlBody;
      result.extractionMethod = 'html-article';
    } else {
      const nextBody = extractBodyFromNextData(html);
      const nextBodyWords = countWords(nextBody);
      if (nextBodyWords > Math.max(schemaBodyWords, htmlBodyWords) && nextBodyWords >= 80) {
        result.bodyText = nextBody;
        result.extractionMethod = 'next-data';
      } else if (schemaBodyWords > 0) {
        result.bodyText = result.articleBodyFromSchema;
        result.extractionMethod = 'json-ld-short';
      } else if (result.description && !SITE_BOILERPLATE_META_REGEX.test(result.description)) {
        result.bodyText = result.description;
        result.extractionMethod = 'meta-only';
      }
    }
  }
  if (SITE_BOILERPLATE_META_REGEX.test(result.description || '')) {
    result.description = '';
  }

  // Cap body text to keep JSON bundles compact while preserving full context for ~400w briefings
  if (result.bodyText.length > 6500) {
    result.bodyText = result.bodyText.slice(0, 6497).replace(/\s+\S*$/, '') + '...';
  }
  result.extractedWordCount = countWords(result.bodyText);

  // 5. Dual Paywall Detection
  if (result.isAccessibleForFree === false) {
    result.isPaywalled = true;
    result.paywallReasons.push('json-ld:isAccessibleForFree=false');
  }
  if (result.hasPartRestricted === true) {
    result.isPaywalled = true;
    result.paywallReasons.push(`json-ld:hasPart${result.paywallCssSelector ? `(${result.paywallCssSelector})` : ''}`);
  }
  try {
    const host = new URL(result.canonicalUrl || pageUrl).hostname;
    if (KNOWN_PAYWALL_DOMAINS.test(host) && result.extractedWordCount < 250) {
      result.isPaywalled = true;
      result.paywallReasons.push(`paywall-domain:${host}`);
    }
  } catch { /* ignore */ }
  if (result.extractedWordCount < 220 && PAYWALL_TEXT_REGEX.test(html.slice(0, 200000))) {
    result.isPaywalled = true;
    result.paywallReasons.push('html:paywall-marker');
  }

  // Grounding flag: require >= 150 words of actual non-paywall body text (or explicit schema body)
  result.fullTextAvailable = result.extractedWordCount >= 150 && !result.isPaywalled;
  if (result.isPaywalled && result.extractionMethod === 'json-ld' && schemaBodyWords >= 200) {
    // Some publishers publish full body in JSON-LD while marking paywall cssSelector
    // Still honor paywall flag honestly for transparency & legal/editorial caution.
    result.fullTextAvailable = false;
  }

  // 6. Dual Sponsor / Advertorial Detection
  const urlToCheck = `${pageUrl} ${result.canonicalUrl}`;
  if (SPONSOR_URL_REGEX.test(urlToCheck)) {
    result.isSponsored = true;
    result.sponsorReasons.push('url:sponsored-path');
  }
  const authorJoined = result.author.join(' | ');
  if (authorJoined && SPONSOR_AUTHOR_REGEX.test(authorJoined)) {
    result.isSponsored = true;
    result.sponsorReasons.push(`author:${authorJoined.slice(0, 60)}`);
  }
  if (SPONSOR_AUTHOR_REGEX.test(result.section || '')) {
    result.isSponsored = true;
    result.sponsorReasons.push(`section:${result.section}`);
  }
  const leadText = `${result.title} ${result.description} ${result.bodyText.slice(0, 350)}`;
  if (SPONSOR_TEXT_REGEX.test(leadText)) {
    result.isSponsored = true;
    result.sponsorReasons.push('text:sponsor-disclosure');
  }
  result.sponsorReasons = Array.from(new Set(result.sponsorReasons));
  result.paywallReasons = Array.from(new Set(result.paywallReasons));

  return result;
}

/**
 * Resolves a Google News RSS redirect link (news.google.com/rss/articles/...)
 * to the publisher's real URL using DotsSplashUi batchexecute (Fbv4je).
 */
async function resolveGoogleNewsUrl(googleUrl, timeoutMs = 10000) {
  if (!googleUrl || !/^https?:\/\/news\.google\.com\/(rss\/)?articles\//i.test(googleUrl)) {
    return googleUrl;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(googleUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: DEFAULT_HEADERS
    });
    clearTimeout(timer);

    // If Google redirected straight to the publisher, we're already done
    if (res.url && !res.url.includes('news.google.com')) {
      return res.url;
    }

    const html = await res.text();
    const idMatch = googleUrl.match(/\/articles\/([^?/#]+)/i);
    const articleId = idMatch ? idMatch[1] : null;
    if (!articleId) return googleUrl;

    const sgMatch = html.match(/data-n-a-sg="([^"]+)"/);
    const tsMatch = html.match(/data-n-a-ts="([^"]+)"/);
    if (!sgMatch || !tsMatch) {
      // Fallback: check canonical/refresh link if present
      const metaRefresh = html.match(/<meta[^>]+http-equiv=["']refresh["'][^>]+url=([^"'>]+)/i);
      if (metaRefresh && !metaRefresh[1].includes('news.google.com')) {
        return decodeHtmlEntities(metaRefresh[1]).trim();
      }
      return googleUrl;
    }

    const signature = sgMatch[1];
    const timestamp = tsMatch[1];

    const gartReq = [
      'garturlreq',
      [
        ['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1],
        'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0
      ],
      articleId,
      Number(timestamp),
      signature
    ];

    const freq = [[['Fbv4je', JSON.stringify(gartReq), null, 'generic']]];
    const body = `f.req=${encodeURIComponent(JSON.stringify(freq))}`;

    const ctrl2 = new AbortController();
    const timer2 = setTimeout(() => ctrl2.abort(), timeoutMs);
    const batchRes = await fetch('https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je', {
      method: 'POST',
      signal: ctrl2.signal,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': DEFAULT_HEADERS['User-Agent']
      },
      body
    });
    clearTimeout(timer2);

    if (!batchRes.ok) return googleUrl;
    const text = await batchRes.text();
    const cleaned = text.replace(/^\)\]\}'\s*/, '');
    const lines = cleaned.split('\n').filter(Boolean);
    for (const line of lines) {
      if (!line.includes('Fbv4je')) continue;
      try {
        const parsed = JSON.parse(line);
        const innerStr = parsed?.[0]?.[2];
        if (typeof innerStr === 'string') {
          const inner = JSON.parse(innerStr);
          const decodedUrl = inner?.[1];
          if (typeof decodedUrl === 'string' && /^https?:\/\//i.test(decodedUrl)) {
            return decodedUrl;
          }
        }
      } catch { /* continue */ }
    }
    return googleUrl;
  } catch {
    clearTimeout(timer);
    return googleUrl;
  }
}

/**
 * Fetches an article URL (resolving Google News redirects if needed) and extracts
 * structured SEO schema metadata + clean body text + sponsor/paywall flags.
 */
async function fetchAndExtractArticle(feedItem, options = {}) {
  const timeoutMs = options.timeoutMs || 16000;
  const rawFeedUrl = (feedItem.Url || feedItem.url || '').trim();
  const baseRecord = {
    rawFeedUrl,
    resolvedUrl: rawFeedUrl,
    canonicalUrl: normalizeCanonicalUrl(rawFeedUrl),
    fetchStatus: 'skipped',
    httpStatus: null,
    schemaFound: false,
    schemaType: null,
    title: feedItem.Title || feedItem.title || '',
    description: feedItem.Summary || feedItem.summary || '',
    author: [],
    isBylined: false,
    publisher: feedItem.Source || feedItem.source || '',
    datePublished: feedItem.PublishedAt || feedItem.publishedAt || '',
    dateModified: '',
    section: '',
    keywords: [],
    bodyText: '',
    extractedWordCount: 0,
    fullTextAvailable: false,
    extractionMethod: 'none',
    isBlocked: false,
    blockReasons: [],
    isPaywalled: Boolean(feedItem.Paywalled ?? feedItem.paywalled),
    paywallReasons: (feedItem.Paywalled ?? feedItem.paywalled) ? ['feed-registry:paywalled'] : [],
    isSponsored: false,
    sponsorReasons: [],
    error: null
  };

  if (!rawFeedUrl || !/^https?:\/\//i.test(rawFeedUrl)) {
    baseRecord.fetchStatus = 'invalid-url';
    return baseRecord;
  }

  // Step 1: Resolve Google News redirect URL if applicable
  let targetUrl = rawFeedUrl;
  if (/^https?:\/\/news\.google\.com\/(rss\/)?articles\//i.test(rawFeedUrl)) {
    const resolved = await resolveGoogleNewsUrl(rawFeedUrl, timeoutMs);
    if (resolved && resolved !== rawFeedUrl) {
      targetUrl = resolved;
      baseRecord.resolvedUrl = resolved;
      baseRecord.canonicalUrl = normalizeCanonicalUrl(resolved);
    } else {
      baseRecord.fetchStatus = 'gnews-unresolved';
      baseRecord.error = 'Could not resolve Google News redirect URL';
      return baseRecord;
    }
  }

  // Skip direct PDF/binary downloads cleanly
  if (/\.(pdf|zip|xlsx?|docx?|mp3|mp4)(\?|$)/i.test(targetUrl)) {
    baseRecord.fetchStatus = 'binary-skipped';
    baseRecord.extractionMethod = 'binary-doc';
    return baseRecord;
  }

  // Step 2: Fetch target HTML
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(targetUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: DEFAULT_HEADERS
    });
    clearTimeout(timer);

    baseRecord.httpStatus = res.status;
    if (res.url) {
      baseRecord.resolvedUrl = res.url;
    }

    if (res.status === 401 || res.status === 402 || res.status === 403 || res.status === 429) {
      baseRecord.fetchStatus = `http-${res.status}`;
      let host = '';
      try { host = new URL(baseRecord.resolvedUrl || targetUrl).hostname; } catch { /* ignore */ }
      if (res.status === 402 || KNOWN_PAYWALL_DOMAINS.test(host)) {
        baseRecord.isPaywalled = true;
        baseRecord.paywallReasons.push(`http:${res.status}`);
      } else {
        // Distinguish anti-bot / WAF blocks (e.g., YourStory 403, Reuters 401) from subscription paywalls
        baseRecord.isBlocked = true;
        baseRecord.blockReasons.push(`http:${res.status}`);
      }
      return baseRecord;
    }
    if (!res.ok) {
      baseRecord.fetchStatus = `http-${res.status}`;
      baseRecord.error = `HTTP ${res.status}`;
      return baseRecord;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('html') && !contentType.includes('xml') && !contentType.includes('text')) {
      baseRecord.fetchStatus = 'non-html';
      baseRecord.error = `Content-Type: ${contentType}`;
      return baseRecord;
    }

    const html = await res.text();
    const extracted = extractSeoSchema(html, baseRecord.resolvedUrl || targetUrl);

    baseRecord.fetchStatus = 'ok';
    baseRecord.schemaFound = extracted.schemaFound;
    baseRecord.schemaType = extracted.schemaType;
    if (extracted.canonicalUrl) baseRecord.canonicalUrl = extracted.canonicalUrl;
    if (extracted.title) baseRecord.title = extracted.title;
    if (extracted.description) baseRecord.description = extracted.description;
    baseRecord.author = extracted.author;
    baseRecord.isBylined = extracted.isBylined;
    if (extracted.publisher) baseRecord.publisher = extracted.publisher;
    if (extracted.datePublished) baseRecord.datePublished = extracted.datePublished;
    baseRecord.dateModified = extracted.dateModified;
    baseRecord.section = extracted.section;
    baseRecord.keywords = extracted.keywords;
    baseRecord.bodyText = extracted.bodyText;
    baseRecord.extractedWordCount = extracted.extractedWordCount;
    baseRecord.extractionMethod = extracted.extractionMethod;
    baseRecord.isSponsored = extracted.isSponsored;
    baseRecord.sponsorReasons = extracted.sponsorReasons;

    if (extracted.isPaywalled) {
      baseRecord.isPaywalled = true;
      baseRecord.paywallReasons = Array.from(new Set([...baseRecord.paywallReasons, ...extracted.paywallReasons]));
    }
    baseRecord.fullTextAvailable = extracted.fullTextAvailable && !baseRecord.isPaywalled;
    return baseRecord;
  } catch (err) {
    clearTimeout(timer);
    baseRecord.fetchStatus = err.name === 'AbortError' ? 'timeout' : 'fetch-error';
    baseRecord.error = err.message;
    return baseRecord;
  }
}

module.exports = {
  extractSeoSchema,
  resolveGoogleNewsUrl,
  fetchAndExtractArticle,
  normalizeCanonicalUrl,
  decodeHtmlEntities,
  stripTagsAndClean,
  countWords
};
