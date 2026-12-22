const fs = require('fs');
const path = require('path');

const SECTION_META = {
  Marketing: {
    key: 'Marketing',
    label: 'Marketing',
    fullName: 'Marketing, Branding, Pricing & Channel Economics',
    color: 'indigo',
    bgLight: 'bg-indigo-50 dark:bg-indigo-950/40',
    borderLight: 'border-indigo-200 dark:border-indigo-800/50',
    textLight: 'text-indigo-700 dark:text-indigo-400',
    icon: 'megaphone'
  },
  Distribution_Sales: {
    key: 'Distribution_Sales',
    label: 'Distribution & Sales',
    fullName: 'Distribution, Supply Chain, Logistics & Omnichannel Sales',
    color: 'hanko',
    bgLight: 'bg-rose-50 dark:bg-rose-950/40',
    borderLight: 'border-rose-200 dark:border-rose-800/50',
    textLight: 'text-rose-700 dark:text-rose-400',
    icon: 'truck'
  },
  Product: {
    key: 'Product',
    label: 'Product',
    fullName: 'Product Launches, Reformulations & Market Whitespaces',
    color: 'plum',
    bgLight: 'bg-purple-50 dark:bg-purple-950/40',
    borderLight: 'border-purple-200 dark:border-purple-800/50',
    textLight: 'text-purple-700 dark:text-purple-400',
    icon: 'layers'
  },
  Finance: {
    key: 'Finance',
    label: 'Finance',
    fullName: 'Finance, M&A, Capital Allocation & Macro Policy',
    color: 'moss',
    bgLight: 'bg-emerald-50 dark:bg-emerald-950/40',
    borderLight: 'border-emerald-200 dark:border-emerald-800/50',
    textLight: 'text-emerald-700 dark:text-emerald-400',
    icon: 'dollar-sign'
  },
  Technology: {
    key: 'Technology',
    label: 'Technology',
    fullName: 'Technology, AI Architecture, FinOps & India DPI',
    color: 'mizu',
    bgLight: 'bg-cyan-50 dark:bg-cyan-950/40',
    borderLight: 'border-cyan-200 dark:border-cyan-800/50',
    textLight: 'text-cyan-700 dark:text-cyan-400',
    icon: 'cpu'
  },
  Strategy_Ops: {
    key: 'Strategy_Ops',
    label: 'Strategy & Ops',
    fullName: 'Corporate Strategy, Governance & Business Operations',
    color: 'ochre',
    bgLight: 'bg-amber-50 dark:bg-amber-950/40',
    borderLight: 'border-amber-200 dark:border-amber-800/50',
    textLight: 'text-amber-700 dark:text-amber-400',
    icon: 'briefcase'
  }
};

function resolveSectionMeta(secNum, secTitle) {
  const title = (secTitle || '').trim();
  if (/calibration|iteration/i.test(title)) return null;

  if (/distribution|sales|supply\s*chain|logistics/i.test(title)) return SECTION_META.Distribution_Sales;
  if (/^product\b|product\s*news/i.test(title)) return SECTION_META.Product;
  if (/marketing|brand|pricing|gtm/i.test(title)) return SECTION_META.Marketing;
  if (/finance|m&a|capital|macro\s*policy/i.test(title)) return SECTION_META.Finance;
  if (/tech|ai|engineering|digital/i.test(title)) return SECTION_META.Technology;
  if (/strategy|business\s*ops|corporate/i.test(title)) return SECTION_META.Strategy_Ops;

  // Numeric fallback for 6-section format if title was customized
  const byNum = {
    '1': SECTION_META.Marketing,
    '2': SECTION_META.Distribution_Sales,
    '3': SECTION_META.Product,
    '4': SECTION_META.Finance,
    '5': SECTION_META.Technology,
    '6': SECTION_META.Strategy_Ops
  };
  return byNum[String(secNum)] || SECTION_META.Strategy_Ops;
}

function deriveThemeTag(title, summary) {
  const matchTag = (text) => {
    if (/\b(ai|llm|compute|gpu|semiconductor|cloud|finops|software|token)\b/i.test(text)) return 'AI & TECH';
    if (/\b(supply\s*chain|logistics|kirana|distribution|quick\s*commerce|dark\s*store|channel|retail|fmcg|ppa|pricing)\b/i.test(text)) return 'CHANNEL & GTM';
    if (/\b(ipo|m&a|debt|buyback|treasury|rbi|sebi|fed|capital|valuation|equity|lock-in|fii|dii|yield|liquidity|hedg)/i.test(text)) return 'CAPITAL & POLICY';
    if (/\b(product|sku|launch|reformulat|saas|hardware|wearable)\b/i.test(text)) return 'PRODUCT';
    if (/\b(manufacturing|capex|turnaround|governance|board|antitrust|restructur|tariff|infrastructure|localization|regulat)/i.test(text)) return 'STRATEGY & OPS';
    return null;
  };
  return matchTag(title || '') || matchTag(summary || '') || 'MACRO THEME';
}

function deriveSignals(text, sourcesSignals) {
  const signals = [];
  if (sourcesSignals && typeof sourcesSignals === 'object') {
    for (const [tag, rawPattern] of Object.entries(sourcesSignals)) {
      let pat = String(rawPattern || '');
      let flags = '';
      if (pat.startsWith('(?i)')) {
        pat = pat.slice(4);
        flags = 'i';
      }
      try {
        if (new RegExp(pat, flags).test(text)) signals.push(tag);
      } catch { /* ignore invalid regex */ }
    }
  }
  if (signals.length > 0) return signals;

  // Fallback generic signal rules if config/sources.json wasn't loaded
  if (/\b(campaign|brand|pricing|ppa|retail media|ad-tech|fmcg)\b/i.test(text)) signals.push('MARKETING_PRICING');
  if (/\b(supply chain|logistics|distributor|kirana|quick commerce|dark store|omnichannel|working capital|credit days|fill rate)\b/i.test(text)) signals.push('CHANNEL_SCM');
  if (/\b(launches|unveils|new product|new sku|whitespace|reformulat)\b/i.test(text)) signals.push('PRODUCT_WHITESPACE');
  if (/\b(merger|acquisition|m&a|buyout|stake|valuation|ipo|private credit|private equity|buyback|capex|debt)\b/i.test(text)) signals.push('MA_CAPITAL');
  if (/\b(rbi|sebi|federal reserve|sec|pib|tariff|pli|antitrust|cci|gst|dpdp|regulation)\b/i.test(text)) signals.push('POLICY_REGULATION');
  if (/\b(ai|llm|agentic|semiconductor|gpu|finops|cybersecurity|architecture|upi|ondc|robotics|cloud)\b/i.test(text)) signals.push('TECH_IMPL');
  if (/\b(turnaround|restructur|layoff|governance|ceo|factory|manufacturing)\b/i.test(text)) signals.push('OPS_TURNAROUND');
  return signals;
}

function loadConfigSignals(baseDir) {
  try {
    const cfgPath = path.join(baseDir, 'config', 'sources.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      return cfg.signals || null;
    }
  } catch { /* ignore */ }
  return null;
}

function inferLegacyRegion(source, url, headline, narrative) {
  const sample = `${headline || ''}\n${String(narrative || '').slice(0, 700)}`;
  if (/\b(india|indian|mumbai|delhi|bengaluru|tamil\s+nadu|rupee|inr|rs\.?|₹|crore|lakh|rbi|sebi|upi|ondc|nifty|sensex|kirana|reliance|britannia|honasa|zomato|adani|parag\s+parikh|coca-cola\s+india)\b/i.test(sample)) {
    return 'India';
  }
  if (/\b(u\.?s\.?|united\s+states|berkshire|softbank|anthropic|jpmorgan|boeing|uber|coreweave|azuna|beijing|european|asian\s+domestic|modern\s+retail|harvard\s+business)\b/i.test(`${source || ''} ${sample}`)) {
    return 'Global';
  }
  if (/\.(indiatimes|livemint|moneycontrol|inc42|yourstory|gov\.in)\b/i.test(url || '')) {
    return 'India';
  }
  return 'Global';
}

function parseSourceLine(line, fallbackDate) {
  const parts = line.split('|').map(s => s.trim());
  let source = 'Tier-1 Media';
  let region = '';
  let storyDate = fallbackDate;
  let url = '#';

  if (parts.length >= 4) {
    // Format: Source | Region | Date | URL
    if (parts[0]) source = parts[0];
    if (parts[1]) region = parts[1];
    if (parts[2]) storyDate = parts[2];
  } else {
    // Legacy format: Source | Date | URL
    if (parts[0]) source = parts[0];
    if (parts[1]) storyDate = parts[1];
  }

  const mdLink = line.match(/\[([^\]]*)\]\(([^)]+)\)/);
  if (mdLink) {
    url = mdLink[2].trim();
  } else {
    const bareUrl = line.match(/(https?:\/\/\S+)/);
    if (bareUrl) url = bareUrl[1].trim();
  }

  return { source, region, storyDate, url };
}

function extractIsoDateFromFilename(filePath, fallbackDate) {
  const m = path.basename(filePath).match(/briefing_(\d{4}-\d{2}-\d{2})\.md$/);
  if (m) return m[1];
  const parsed = Date.parse(fallbackDate);
  if (Number.isFinite(parsed)) return new Date(parsed).toISOString().split('T')[0];
  return new Date().toISOString().split('T')[0];
}

function parseMarkdownBriefing(filePath, options = {}) {
  const baseDir = options.baseDir || path.resolve(__dirname, '..');
  const sourcesSignals = options.sourcesSignals || loadConfigSignals(baseDir);
  const content = fs.readFileSync(filePath, 'utf-8');

  let title = 'Daily Business Intelligence Briefing: 5-Dimensional Strategic Synthesis';
  const titleMatch = content.match(/^#\s+([^\r\n]+)/m);
  if (titleMatch) title = titleMatch[1].trim();

  let date = 'Unknown Date';
  const dateMatch = content.match(/\*\*Date\*\*:\s*([^\r\n]+)/i);
  if (dateMatch) date = dateMatch[1].trim();
  const isoDate = extractIsoDateFromFilename(filePath, date);

  let framework = '';
  const fwMatch = content.match(/\*\*Analytical Framework\*\*:\s*([^\r\n]+)/i);
  if (fwMatch) framework = fwMatch[1].trim();

  let calibration = '';
  const calMatch = content.match(/\*\*Calibration Rules Applied\*\*:\s*([^\r\n]+)/i);
  if (calMatch) calibration = calMatch[1].trim();

  let coverageMix = '';
  const mixMatch = content.match(/\*\*Coverage Mix\*\*:\s*([^\r\n]+)/i);
  if (mixMatch) coverageMix = mixMatch[1].trim();

  // Executive Synthesis
  let executiveSynthesis = '';
  let macroThemes = [];
  const execSectionMatch = content.match(/## Executive Synthesis:[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n##\s+\d|\r?\n---)/i);
  if (execSectionMatch) {
    executiveSynthesis = execSectionMatch[1].trim();
    const themeMatches = executiveSynthesis.match(/\d+\.\s+\*\*([^*]+)\*\*:\s*([^\r\n]+(?:\r?\n(?!\d+\.|\r?\n)[^\r\n]+)*)/g);
    if (themeMatches) {
      macroThemes = themeMatches.map((t, idx) => {
        const m = t.match(/\d+\.\s+\*\*([^*]+)\*\*:\s*([\s\S]+)/);
        if (!m) {
          return { index: idx + 1, title: `Macro Theme ${idx + 1}`, summary: t.trim(), tag: 'MACRO THEME' };
        }
        const tTitle = m[1].trim();
        const tSummary = m[2].trim();
        return {
          index: idx + 1,
          title: tTitle,
          summary: tSummary,
          tag: deriveThemeTag(tTitle, tSummary)
        };
      });
    }
  }

  // Split into numbered sections
  const sectionChunks = content.split(/\r?\n(?=##\s+\d+\.)/);
  const stories = [];

  for (const chunk of sectionChunks) {
    const secHeadMatch = chunk.match(/^##\s+(\d+)\.\s+([^\r\n]+)/);
    if (!secHeadMatch) continue;

    const secNum = secHeadMatch[1];
    const secTitle = secHeadMatch[2].trim();
    const vInfo = resolveSectionMeta(secNum, secTitle);
    if (!vInfo) continue; // Skip Calibration / Iteration Check section

    const storyChunks = chunk.split(/\r?\n(?=###\s+Story\s+\d+:)/);
    for (const sChunk of storyChunks) {
      const sHeadMatch = sChunk.match(/^###\s+Story\s+\d+:\s+([^\r\n]+)/);
      if (!sHeadMatch) continue;

      const headline = sHeadMatch[1].trim();

      let source = 'Tier-1 Media';
      let region = '';
      let storyDate = isoDate;
      let url = '#';
      const sourceLineMatch = sChunk.match(/(?:^|\r?\n)\s*[-*]?\s*\*\*\[?(?:Source[^\]\r\n]*|[^\]\r\n]*\|[^\]\r\n]*)\]?\*\*:\s*([^\r\n]+)/i);
      if (sourceLineMatch) {
        const parsedLine = parseSourceLine(sourceLineMatch[1], isoDate);
        source = parsedLine.source;
        region = parsedLine.region;
        storyDate = parsedLine.storyDate;
        url = parsedLine.url;
      }

      let narrative = '';
      const narrMatch = sChunk.match(/####\s+Comprehensive News Context & Narrative[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n####\s+The 5-Dimensional|\r?\n---|\r?\n###|$)/i);
      if (narrMatch) narrative = narrMatch[1].trim();

      let delta = '';
      let mechanism = '';
      let strategicImpact = '';
      let coreLesson = '';
      let lateralTransfer = '';
      let lensItems = [];

      const lensBlockMatch = sChunk.match(/####\s+The 5-Dimensional[^\r\n]*\r?\n([\s\S]*?)(?=\r?\n---|\r?\n###|\r?\n##|$)/i);
      const lensSource = lensBlockMatch ? lensBlockMatch[1] : sChunk;

      const deltaMatch = lensSource.match(/1\.\s+\*\*What Changed\s*\((?:The\s+)?Delta\)\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|\r?\n---|\r?\n###|$)/i);
      if (deltaMatch) delta = deltaMatch[1].trim();

      const mechMatch = lensSource.match(/2\.\s+\*\*How It Changed\s*\((?:The\s+)?Mechanism\)\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|\r?\n---|\r?\n###|$)/i);
      if (mechMatch) mechanism = mechMatch[1].trim();

      const impactMatch = lensSource.match(/3\.\s+\*\*Strategic Impact\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|\r?\n---|\r?\n###|$)/i);
      if (impactMatch) strategicImpact = impactMatch[1].trim();

      const lessonMatch = lensSource.match(/4\.\s+\*\*Core Lesson[^*]*\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|\r?\n---|\r?\n###|$)/i);
      if (lessonMatch) coreLesson = lessonMatch[1].trim();

      const lateralMatch = lensSource.match(/5\.\s+\*\*Cross-Industry[^*]*\*\*:\s*([\s\S]*?)(?=\r?\n---|\r?\n###|\r?\n##|$)/i);
      if (lateralMatch) lateralTransfer = lateralMatch[1].trim();

      // Generic numbered fallback for briefings using custom analytical pillar headings (e.g. 2026-12-22)
      if (lensBlockMatch) {
        const numberedMatches = Array.from(
          lensSource.matchAll(/(?:^|\r?\n)(\d+)\.\s+\*\*([^*]+)\*\*:\s*([\s\S]*?)(?=\r?\n\d+\.\s+\*\*|$)/g)
        );
        lensItems = numberedMatches
          .map(m => ({
            index: Number(m[1]),
            label: m[2].trim(),
            value: m[3].trim()
          }))
          .filter(item => item.value.length > 0);

        if (!delta && !mechanism && !strategicImpact && !coreLesson && !lateralTransfer && lensItems.length > 0) {
          delta = lensItems[0]?.value || '';
          mechanism = lensItems[1]?.value || '';
          strategicImpact = lensItems[2]?.value || '';
          coreLesson = lensItems[3]?.value || '';
          lateralTransfer = lensItems[4]?.value || '';
        }
      }

      if (lensItems.length === 0) {
        lensItems = [
          { index: 1, label: 'Delta', value: delta },
          { index: 2, label: 'Mechanism', value: mechanism },
          { index: 3, label: 'Impact', value: strategicImpact },
          { index: 4, label: 'Core Lesson', value: coreLesson },
          { index: 5, label: 'Lateral Transfer', value: lateralTransfer }
        ].filter(item => Boolean(item.value));
      }

      const signalText = `${headline}\n${delta}\n${mechanism}\n${strategicImpact}\n${narrative}`;
      const signals = deriveSignals(signalText, sourcesSignals);
      const resolvedRegion = region || inferLegacyRegion(source, url, headline, narrative);

      stories.push({
        id: `story-${stories.length + 1}`,
        vertical: vInfo.key,
        verticalLabel: vInfo.label,
        verticalFullName: vInfo.fullName,
        verticalColor: vInfo.color,
        verticalStyle: {
          bg: vInfo.bgLight,
          border: vInfo.borderLight,
          text: vInfo.textLight
        },
        headline,
        source,
        region: resolvedRegion,
        date: storyDate,
        url,
        signals,
        narrative,
        narrativeWordCount: narrative ? narrative.split(/\s+/).filter(Boolean).length : 0,
        lens: {
          delta,
          mechanism,
          strategicImpact,
          coreLesson,
          lateralTransfer,
          items: lensItems
        }
      });
    }
  }

  // Optional verification telemetry if verification_YYYY-MM-DD.json exists
  let verification = null;
  const verifPath = path.join(baseDir, 'workspace', 'daily_inputs', `verification_${isoDate}.json`);
  if (fs.existsSync(verifPath)) {
    try {
      const v = JSON.parse(fs.readFileSync(verifPath, 'utf-8'));
      verification = {
        passed: Boolean(v.passed),
        errorCount: Number(v.errorCount || 0),
        warningCount: Number(v.warningCount || 0),
        exactUrlMatches: Number(v.exactUrlMatches || 0),
        totalStories: Number(v.totalStories || stories.length),
        regionMix: v.regionMix || null
      };
    } catch { /* ignore */ }
  }

  const indiaCount = stories.filter(s => /^india$/i.test(s.region)).length;
  const globalCount = stories.filter(s => /^global$/i.test(s.region)).length;

  return {
    generatedAt: new Date().toISOString(),
    schemaVersion: '2.0.0',
    briefingId: isoDate,
    briefingDate: date,
    title,
    framework,
    calibration,
    coverageMix,
    executiveSynthesis,
    macroThemes,
    totalStories: stories.length,
    sourcesCount: Array.from(new Set(stories.map(s => s.source))).length,
    regionMix: {
      India: indiaCount,
      Global: globalCount
    },
    verification,
    stats: {
      totalStories: stories.length,
      averageWordCount: Math.round(stories.reduce((acc, s) => acc + s.narrativeWordCount, 0) / (stories.length || 1)),
      verticalsRepresented: Array.from(new Set(stories.map(s => s.vertical))).length,
      totalSignals: stories.reduce((acc, s) => acc + s.signals.length, 0)
    },
    integrations: {
      googleSheets: {
        tab: 'Feed_Ledger',
        status: 'Connected'
      },
      notion: {
        databaseId: process.env.NOTION_DATABASE_ID || '412c9631-ecc0-809c-968f-d9e6ebcaac04',
        pageTitle: 'Daily Business Intelligence',
        url: 'https://app.notion.com/p/Daily-Business-Intelligence-412c9631ecc080d7966ecaeb72d3285f',
        status: 'Connected'
      }
    },
    stories
  };
}

function buildWebData(options = {}) {
  const baseDir = options.baseDir || path.resolve(__dirname, '..');
  const dirs = [
    path.join(baseDir, 'data'),
    path.join(baseDir, 'docs', 'data'),
    path.join(baseDir, 'web', 'data')
  ];

  dirs.forEach(d => fs.mkdirSync(d, { recursive: true }));

  const briefingsDir = path.join(baseDir, 'workspace', 'briefings');
  const mdFiles = fs.existsSync(briefingsDir)
    ? fs.readdirSync(briefingsDir)
      .filter(f => /^briefing_\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .sort()
      .reverse()
    : [];

  if (mdFiles.length === 0) {
    throw new Error(`No briefing_*.md files found in ${briefingsDir}`);
  }

  const sourcesSignals = loadConfigSignals(baseDir);
  const parsedAll = mdFiles.map(f => parseMarkdownBriefing(path.join(briefingsDir, f), { baseDir, sourcesSignals }));
  const latest = parsedAll[0];

  const archiveEntries = parsedAll.map(b => ({
    id: b.briefingId,
    date: b.briefingDate,
    title: b.title,
    totalStories: b.totalStories,
    averageWordCount: b.stats.averageWordCount,
    regionMix: b.regionMix,
    macroThemes: b.macroThemes.map(t => `${t.title}: ${t.summary}`)
  }));

  const offlineBriefingsMap = {};
  for (const b of parsedAll.slice(0, 14)) {
    offlineBriefingsMap[b.briefingId] = b;
  }

  const jsonString = JSON.stringify(latest, null, 2);
  const archiveString = JSON.stringify(archiveEntries, null, 2);
  const offlineBriefingsString = JSON.stringify(offlineBriefingsMap);
  const jsPayload = `// Auto-generated by scripts/build_web_data.js\nwindow.BUSINESS_INTELLIGENCE_DATA = ${jsonString};\nwindow.BUSINESS_INTELLIGENCE_ARCHIVE = ${archiveString};\nwindow.BUSINESS_INTELLIGENCE_BRIEFINGS = ${offlineBriefingsString};\n`;

  dirs.forEach(d => {
    fs.writeFileSync(path.join(d, 'latest.json'), jsonString, 'utf-8');
    fs.writeFileSync(path.join(d, 'archive.json'), archiveString, 'utf-8');
    fs.writeFileSync(path.join(d, 'briefing_data.js'), jsPayload, 'utf-8');

    const perDateDir = path.join(d, 'briefings');
    fs.mkdirSync(perDateDir, { recursive: true });
    for (const b of parsedAll) {
      fs.writeFileSync(path.join(perDateDir, `${b.briefingId}.json`), JSON.stringify(b, null, 2), 'utf-8');
    }
  });

  // Keep docs/ and web/ static portal shells synced with root
  for (const sub of ['docs', 'web']) {
    const targetDir = path.join(baseDir, sub);
    fs.mkdirSync(targetDir, { recursive: true });
    for (const file of ['index.html', 'styles.css', 'app.js']) {
      const src = path.join(baseDir, file);
      if (fs.existsSync(src)) {
        fs.copyFileSync(src, path.join(targetDir, file));
      }
    }
  }

  return { latest, archiveEntries, dirs };
}

if (require.main === module) {
  const { latest, archiveEntries, dirs } = buildWebData();
  console.log('✅ Web data successfully built and synced:');
  console.log(`- Briefing Date: ${latest.briefingDate} (${latest.briefingId})`);
  console.log(`- Stories: ${latest.stories.length}`);
  console.log(`- Archive Days: ${archiveEntries.length}`);
  console.log(`- Average narrative word count: ${latest.stats.averageWordCount}`);
  dirs.forEach(d => console.log(`- Target: ${d}`));
}

module.exports = {
  SECTION_META,
  resolveSectionMeta,
  parseSourceLine,
  parseMarkdownBriefing,
  buildWebData
};
