/**
 * Weekly Strategy Memo & Google Slides Deck Outline Compiler
 * Zero-dependency Node 18+/20+ module and CLI tool.
 *
 * Reads:  data/briefings/*.json (latest N briefing files, default 7)
 * Writes: workspace/briefings/weekly_memo_YYYY-MM-DD.md
 *         workspace/daily_inputs/weekly_deck_outline_YYYY-MM-DD.json
 */

'use strict';

const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const opts = {
    days: 7,
    outMemo: null,
    outDeck: null
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--days' && argv[i + 1]) opts.days = Math.max(1, parseInt(argv[++i], 10));
    else if (a === '--out-memo' && argv[i + 1]) opts.outMemo = argv[++i];
    else if (a === '--out-deck' && argv[i + 1]) opts.outDeck = argv[++i];
  }
  return opts;
}

function loadBriefings(rootDir, maxFiles) {
  const briefingsDir = path.join(rootDir, 'data', 'briefings');
  if (!fs.existsSync(briefingsDir)) {
    throw new Error(`No briefings directory at ${briefingsDir}. Run scripts/build_web_data.js first.`);
  }
  const files = fs.readdirSync(briefingsDir)
    .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse()
    .slice(0, maxFiles);

  if (files.length === 0) {
    throw new Error(`No YYYY-MM-DD.json files found in ${briefingsDir}.`);
  }

  return files.map(f => JSON.parse(fs.readFileSync(path.join(briefingsDir, f), 'utf-8').replace(/^\uFEFF/, '')));
}

function aggregateBriefings(briefings) {
  const ordered = [...briefings].sort((a, b) => String(a.briefingId).localeCompare(String(b.briefingId)));
  const startId = ordered[0].briefingId;
  const endId = ordered[ordered.length - 1].briefingId;

  const verticalCounts = {};
  const verticalLabels = {};
  const signalCounts = {};
  const sourceCounts = {};
  const regionCounts = { India: 0, Global: 0, Unspecified: 0 };
  const macroThemes = [];
  const storiesByVertical = {};
  let totalStories = 0;
  let totalWords = 0;

  for (const b of ordered) {
    for (const t of b.macroThemes || []) {
      macroThemes.push({
        date: b.briefingId,
        tag: t.tag || 'MACRO THEME',
        title: t.title || '',
        summary: t.summary || ''
      });
    }

    for (const s of b.stories || []) {
      totalStories++;
      totalWords += Number(s.narrativeWordCount || 0);

      const vKey = s.vertical || 'Strategy_Ops';
      verticalCounts[vKey] = (verticalCounts[vKey] || 0) + 1;
      verticalLabels[vKey] = s.verticalLabel || vKey;
      if (!storiesByVertical[vKey]) storiesByVertical[vKey] = [];
      storiesByVertical[vKey].push({
        date: s.date || b.briefingId,
        headline: s.headline,
        source: s.source,
        region: s.region || 'Unspecified',
        url: s.url,
        signals: s.signals || [],
        wordCount: Number(s.narrativeWordCount || 0),
        delta: s.lens?.delta || '',
        strategicImpact: s.lens?.strategicImpact || '',
        coreLesson: s.lens?.coreLesson || ''
      });

      const reg = /^india$/i.test(s.region || '')
        ? 'India'
        : (/^global$/i.test(s.region || '') ? 'Global' : 'Unspecified');
      regionCounts[reg]++;

      const src = s.source || 'Unknown';
      sourceCounts[src] = (sourceCounts[src] || 0) + 1;

      for (const sig of s.signals || []) {
        signalCounts[sig] = (signalCounts[sig] || 0) + 1;
      }
    }
  }

  const avgWords = totalStories > 0 ? Math.round(totalWords / totalStories) : 0;
  const topSignals = Object.entries(signalCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([signal, count]) => ({ signal, count }));
  const topSources = Object.entries(sourceCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([source, count]) => ({ source, count }));

  return {
    window: { startDate: startId, endDate: endId, briefingDays: ordered.length },
    totals: { totalStories, avgWords, regionCounts },
    verticalCounts,
    verticalLabels,
    topSignals,
    topSources,
    macroThemes,
    storiesByVertical
  };
}

function buildMemoMarkdown(agg) {
  const { window: win, totals, verticalCounts, verticalLabels, topSignals, macroThemes, storiesByVertical } = agg;
  const lines = [
    `# Weekly Executive Strategy Memo (${win.startDate} to ${win.endDate})`,
    `**Coverage Window**: ${win.briefingDays} verified briefing day(s) | **Total Stories**: ${totals.totalStories} | **Avg Phase A Depth**: ${totals.avgWords} words`,
    `**Region Breakdown**: India ${totals.regionCounts.India} | Global ${totals.regionCounts.Global}${totals.regionCounts.Unspecified ? ` | Unspecified (Legacy) ${totals.regionCounts.Unspecified}` : ''}`,
    '',
    '---',
    '',
    '## 1. Macro Cross-Currents Across the Window',
    ''
  ];

  for (const m of macroThemes) {
    lines.push(`- **[${m.date} | ${m.tag}] ${m.title}**: ${m.summary}`);
  }

  lines.push('', '## 2. Signal & Functional Density', '');
  lines.push('### Top Strategic Signals');
  for (const s of topSignals) {
    lines.push(`- \`${s.signal}\`: ${s.count} stories`);
  }

  lines.push('', '### Functional Section Coverage');
  for (const [vKey, count] of Object.entries(verticalCounts)) {
    lines.push(`- **${verticalLabels[vKey] || vKey}**: ${count} stories`);
  }

  lines.push('', '## 3. Verified Vertical Highlights & Strategic Deltas', '');
  for (const [vKey, items] of Object.entries(storiesByVertical)) {
    lines.push(`### ${verticalLabels[vKey] || vKey}`);
    for (const it of items) {
      lines.push(`- **${it.headline}** (*${it.source} | ${it.region} | ${it.date}*) — [Source](${it.url})`);
      if (it.delta) lines.push(`  - *Delta*: ${it.delta}`);
      if (it.coreLesson) lines.push(`  - *Core Lesson*: ${it.coreLesson}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function buildDeckOutline(agg) {
  const { window: win, totals, topSignals, macroThemes, storiesByVertical } = agg;
  const slides = [
    {
      slideIndex: 1,
      type: 'title',
      title: 'Business Intelligence Executive Briefing',
      subtitle: `${win.startDate} to ${win.endDate} | ${totals.totalStories} Verified Stories (${win.briefingDays} Days)`,
      notes: `Compiled from verified daily JSON bundles (${win.startDate} to ${win.endDate}).`
    },
    {
      slideIndex: 2,
      type: 'kpi_overview',
      title: 'Coverage & Grounding Scorecard',
      stats: [
        { label: 'Verified Stories', value: String(totals.totalStories) },
        { label: 'Avg Narrative Depth', value: `${totals.avgWords}w` },
        { label: 'India / Global', value: `${totals.regionCounts.India} IN / ${totals.regionCounts.Global} GL` }
      ],
      topSignals: topSignals.slice(0, 5),
      notes: `Top signals: ${topSignals.slice(0, 5).map(s => `${s.signal} (${s.count})`).join(', ')}`
    },
    {
      slideIndex: 3,
      type: 'macro_themes',
      title: 'Macro Cross-Currents',
      bullets: macroThemes.slice(-5).map(m => `[${m.tag}] ${m.title}: ${m.summary}`),
      notes: 'Macro themes synthesized strictly from verified daily briefings.'
    }
  ];

  for (const [vKey, items] of Object.entries(storiesByVertical)) {
    const label = agg.verticalLabels[vKey] || vKey;
    const topItems = items.slice(-3);
    slides.push({
      slideIndex: slides.length + 1,
      type: 'vertical_brief',
      vertical: vKey,
      title: `${label}: Key Deltas & Lessons`,
      cards: topItems.map(it => ({
        headline: it.headline,
        meta: `${it.source} | ${it.region} | ${it.date}`,
        delta: it.delta,
        lesson: it.coreLesson,
        url: it.url
      })),
      notes: topItems.map(it => `${it.headline} — ${it.url}`).join('\n')
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    window: win,
    totals,
    slides
  };
}

function runCli() {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = path.resolve(__dirname, '..', '..', '..', '..');
  const briefings = loadBriefings(rootDir, opts.days);
  const agg = aggregateBriefings(briefings);
  const endDate = agg.window.endDate;

  const outMemo = opts.outMemo
    ? path.resolve(opts.outMemo)
    : path.join(rootDir, 'workspace', 'briefings', `weekly_memo_${endDate}.md`);
  const outDeck = opts.outDeck
    ? path.resolve(opts.outDeck)
    : path.join(rootDir, 'workspace', 'daily_inputs', `weekly_deck_outline_${endDate}.json`);

  fs.mkdirSync(path.dirname(outMemo), { recursive: true });
  fs.mkdirSync(path.dirname(outDeck), { recursive: true });
  fs.writeFileSync(outMemo, buildMemoMarkdown(agg), 'utf-8');
  fs.writeFileSync(outDeck, JSON.stringify(buildDeckOutline(agg), null, 2), 'utf-8');

  console.log(`✅ Compiled Weekly Strategy Memo -> ${outMemo}`);
  console.log(`✅ Compiled Slides Deck Outline (${agg.totals.totalStories} stories) -> ${outDeck}`);
}

if (require.main === module) {
  runCli();
}

module.exports = {
  loadBriefings,
  aggregateBriefings,
  buildMemoMarkdown,
  buildDeckOutline
};
