/**
 * The Strategic Dispatch — Editorial Broadsheet & Flippable Post-It App
 */

const state = {
  archive: [],
  activeEditionId: null,
  latestEditionId: null,
  latestGeneratedAt: null,
  lastUpdateCheckAt: 0,
  pendingLatest: null,
  data: null,
  filteredStories: [],
  flippedIds: new Set(),
  activeCat: 'all',
  activeRegion: 'all',
  activeSignal: 'all',
  searchQuery: '',
  activeReaderId: null
};

const dom = {
  archiveSelect: document.getElementById('archive-select'),
  flipAllBtn: document.getElementById('flip-all-btn'),
  themetoggle: document.getElementById('themetoggle'),
  heroEditionBadge: document.getElementById('hero-edition-badge'),
  heroVerified: document.getElementById('hero-verified'),
  heroMeta: document.getElementById('hero-meta'),
  synthesisSection: document.getElementById('synthesis-section'),
  synthesisSub: document.getElementById('synthesis-sub'),
  synthesisToggle: document.getElementById('synthesis-toggle'),
  synthesisGrid: document.getElementById('synthesis-grid'),
  chipsContainer: document.getElementById('chips-container'),
  regionChips: document.getElementById('region-chips'),
  regionCountIndia: document.getElementById('region-count-india'),
  regionCountGlobal: document.getElementById('region-count-global'),
  signalSelect: document.getElementById('signal-select'),
  searchInput: document.getElementById('search-input'),
  resultsStatus: document.getElementById('results-status'),
  cardsContainer: document.getElementById('main-content'),
  footerEdition: document.getElementById('footer-edition'),
  chipCountAll: document.getElementById('chip-count-all'),
  chipCountMarketing: document.getElementById('chip-count-marketing'),
  chipCountDistribution: document.getElementById('chip-count-distribution'),
  chipCountProduct: document.getElementById('chip-count-product'),
  chipCountFinance: document.getElementById('chip-count-finance'),
  chipCountTech: document.getElementById('chip-count-tech'),
  chipCountStrategy: document.getElementById('chip-count-strategy'),
  readerDialog: document.getElementById('reader-dialog'),
  readerClose: document.getElementById('reader-close'),
  readerTag: document.getElementById('reader-tag'),
  readerMetaLine: document.getElementById('reader-meta-line'),
  readerBody: document.getElementById('reader-body'),
  readerTitle: document.getElementById('reader-title'),
  readerSourceInfo: document.getElementById('reader-source-info'),
  readerSignals: document.getElementById('reader-signals'),
  readerNarrative: document.getElementById('reader-narrative'),
  readerLens: document.getElementById('reader-lens'),
  readerPrev: document.getElementById('reader-prev'),
  readerNext: document.getElementById('reader-next'),
  readerCopyMd: document.getElementById('reader-copy-md'),
  readerExtLink: document.getElementById('reader-ext-link')
};

const LEGACY_VERTICAL_MAP = {
  'Marketing_GTM': 'Marketing',
  'Finance_MA': 'Finance',
  'Tech': 'Technology',
  'Business': 'Strategy_Ops'
};

function normalizeVertical(key) {
  return LEGACY_VERTICAL_MAP[key] || key || 'Strategy_Ops';
}

const CATEGORY_MAP = {
  'Marketing': {
    name: 'Marketing',
    accent: 'var(--indigo)',
    tint: 'var(--wash-indigo)'
  },
  'Distribution_Sales': {
    name: 'Distribution & Sales',
    accent: 'var(--hanko)',
    tint: 'var(--wash-hanko)'
  },
  'Product': {
    name: 'Product',
    accent: 'var(--plum)',
    tint: 'var(--wash-plum)'
  },
  'Finance': {
    name: 'Finance',
    accent: 'var(--moss)',
    tint: 'var(--wash-moss)'
  },
  'Technology': {
    name: 'Technology',
    accent: 'var(--mizu)',
    tint: 'var(--wash-mizu)'
  },
  'Strategy_Ops': {
    name: 'Strategy & Ops',
    accent: 'var(--ochre)',
    tint: 'var(--wash-ochre)'
  }
};

const THEME_TAG_COLORS = {
  'AI & TECH': { accent: 'var(--mizu)', tint: 'var(--wash-mizu)' },
  'CHANNEL & GTM': { accent: 'var(--hanko)', tint: 'var(--wash-hanko)' },
  'CAPITAL & POLICY': { accent: 'var(--moss)', tint: 'var(--wash-moss)' },
  'PRODUCT': { accent: 'var(--plum)', tint: 'var(--wash-plum)' },
  'STRATEGY & OPS': { accent: 'var(--ochre)', tint: 'var(--wash-ochre)' },
  'MACRO THEME': { accent: 'var(--indigo)', tint: 'var(--wash-indigo)' }
};

document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  await loadInitialData();
  setupEvents();
  setupAutoRefresh();
  renderAll();
});

/* =====================================================================
   Theme Handling (Follows system by default; 2-state comfort toggle)
   ===================================================================== */
function getStoredScheme() {
  try {
    const val = localStorage.getItem('color-scheme') || localStorage.getItem('theme');
    return (val === 'light' || val === 'dark') ? val : null;
  } catch {
    return null;
  }
}

function getSystemDark() {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function getEffectiveScheme() {
  return getStoredScheme() || (getSystemDark() ? 'dark' : 'light');
}

function applyScheme(storedOverride) {
  const effective = storedOverride || (getSystemDark() ? 'dark' : 'light');
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = storedOverride || 'light dark';
  }
  document.documentElement.setAttribute('data-theme', effective);
  document.documentElement.classList.toggle('dark', effective === 'dark');

  if (dom.themetoggle) {
    const nextLabel = effective === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    dom.themetoggle.setAttribute('aria-label', nextLabel);
  }
}

function initTheme() {
  applyScheme(getStoredScheme());

  window.addEventListener('storage', (e) => {
    if (e.key === 'color-scheme' || e.key === 'theme') {
      applyScheme(getStoredScheme());
    }
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!getStoredScheme()) {
      applyScheme(null);
    }
  });
}

function toggleTheme() {
  const currentRendered = getEffectiveScheme();
  const target = currentRendered === 'dark' ? 'light' : 'dark';
  const systemScheme = getSystemDark() ? 'dark' : 'light';

  try {
    if (target === systemScheme) {
      localStorage.removeItem('color-scheme');
      localStorage.removeItem('theme');
      applyScheme(null);
    } else {
      localStorage.setItem('color-scheme', target);
      localStorage.setItem('theme', target);
      applyScheme(target);
    }
  } catch {
    applyScheme(target);
  }
}

/* =====================================================================
   Data Loading & Archive Switching
   ===================================================================== */
async function fetchJsonSafe(url, bustCache = false) {
  try {
    const targetUrl = bustCache
      ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`
      : url;
    const res = await fetch(targetUrl, { cache: 'no-store' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function loadInitialData() {
  const archiveFromNet = await fetchJsonSafe('data/archive.json', true);
  state.archive = Array.isArray(archiveFromNet)
    ? archiveFromNet
    : (Array.isArray(window.BUSINESS_INTELLIGENCE_ARCHIVE) ? window.BUSINESS_INTELLIGENCE_ARCHIVE : []);

  const latestFromNet = await fetchJsonSafe('data/latest.json', true);
  const latestFallback = window.BUSINESS_INTELLIGENCE_DATA || null;
  const latestData = latestFromNet || latestFallback;
  state.latestEditionId = latestData?.briefingId || state.archive[0]?.id || null;
  state.latestGeneratedAt = latestData?.generatedAt || null;

  const urlParams = new URLSearchParams(window.location.search);
  const requestedDate = urlParams.get('date');

  if (requestedDate && requestedDate !== state.latestEditionId) {
    const loaded = await loadEditionData(requestedDate);
    if (loaded) {
      state.data = loaded;
      state.activeEditionId = loaded.briefingId || requestedDate;
    } else {
      state.data = latestData;
      state.activeEditionId = state.latestEditionId;
    }
  } else {
    state.data = latestData;
    state.activeEditionId = state.latestEditionId;
  }

  populateArchiveSelect();
}

async function loadEditionData(editionId) {
  if (!editionId) return null;
  if (editionId === state.latestEditionId) {
    const netLatest = await fetchJsonSafe('data/latest.json', true);
    if (netLatest) return netLatest;
    if (window.BUSINESS_INTELLIGENCE_DATA?.briefingId === editionId) {
      return window.BUSINESS_INTELLIGENCE_DATA;
    }
  }

  const netEdition = await fetchJsonSafe(`data/briefings/${encodeURIComponent(editionId)}.json`);
  if (netEdition) return netEdition;

  if (window.BUSINESS_INTELLIGENCE_BRIEFINGS && window.BUSINESS_INTELLIGENCE_BRIEFINGS[editionId]) {
    return window.BUSINESS_INTELLIGENCE_BRIEFINGS[editionId];
  }

  if (window.BUSINESS_INTELLIGENCE_DATA?.briefingId === editionId) {
    return window.BUSINESS_INTELLIGENCE_DATA;
  }

  return null;
}

function populateArchiveSelect() {
  if (!dom.archiveSelect) return;

  if (!state.archive || state.archive.length === 0) {
    const id = state.data?.briefingId || 'latest';
    const label = state.data?.briefingDate || 'Latest Edition';
    dom.archiveSelect.innerHTML = `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`;
    return;
  }

  dom.archiveSelect.innerHTML = state.archive.map((entry, idx) => {
    const isLatest = idx === 0;
    const label = `${entry.date}${isLatest ? ' (Latest)' : ''} · ${entry.totalStories} stories`;
    return `<option value="${escapeHtml(entry.id)}">${escapeHtml(label)}</option>`;
  }).join('');

  if (state.activeEditionId) {
    dom.archiveSelect.value = state.activeEditionId;
  }
}

async function switchEdition(editionId) {
  if (!editionId || editionId === state.activeEditionId) return;
  const loaded = await loadEditionData(editionId);
  if (!loaded) return;

  state.data = loaded;
  state.activeEditionId = loaded.briefingId || editionId;
  state.flippedIds.clear();

  state.activeSignal = 'all';
  const hasRegions = (loaded.stories || []).some(s => Boolean(s.region));
  if (!hasRegions) state.activeRegion = 'all';

  try {
    const url = new URL(window.location.href);
    if (state.activeEditionId === state.latestEditionId) {
      url.searchParams.delete('date');
    } else {
      url.searchParams.set('date', state.activeEditionId);
    }
    window.history.replaceState({}, '', url);
  } catch {
    // Ignore on file:// or restricted origins
  }

  renderAll();
}

/* =====================================================================
   Event Wiring
   ===================================================================== */
function setupEvents() {
  if (dom.themetoggle) {
    dom.themetoggle.addEventListener('click', toggleTheme);
  }

  if (dom.flipAllBtn) {
    dom.flipAllBtn.addEventListener('click', toggleFlipAll);
  }

  if (dom.archiveSelect) {
    dom.archiveSelect.addEventListener('change', (e) => {
      switchEdition(e.target.value);
    });
  }

  if (dom.synthesisToggle && dom.synthesisGrid) {
    dom.synthesisToggle.addEventListener('click', () => {
      const expanded = dom.synthesisToggle.getAttribute('aria-expanded') === 'true';
      const next = !expanded;
      dom.synthesisToggle.setAttribute('aria-expanded', String(next));
      dom.synthesisToggle.textContent = next ? 'Hide Macro Wire' : 'Show Macro Wire';
      dom.synthesisGrid.hidden = !next;
    });
  }

  if (dom.chipsContainer) {
    dom.chipsContainer.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      setActiveCategory(chip.dataset.cat);
    });
  }

  if (dom.regionChips) {
    dom.regionChips.addEventListener('click', (e) => {
      const pill = e.target.closest('.pill');
      if (!pill) return;
      setActiveRegion(pill.dataset.region);
    });
  }

  if (dom.signalSelect) {
    dom.signalSelect.addEventListener('change', (e) => {
      state.activeSignal = e.target.value || 'all';
      renderCards();
    });
  }

  if (dom.searchInput) {
    dom.searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.toLowerCase().trim();
      renderCards();
    });
  }

  if (dom.cardsContainer) {
    dom.cardsContainer.addEventListener('click', (e) => {
      const flipTrigger = e.target.closest('[data-flip-story]');
      if (flipTrigger) {
        toggleStoryFlip(flipTrigger.dataset.flipStory, flipTrigger);
        return;
      }

      const openTrigger = e.target.closest('[data-open-story]');
      if (openTrigger) {
        openReader(openTrigger.dataset.openStory);
        return;
      }

      const resetTrigger = e.target.closest('#reset-filters-btn');
      if (resetTrigger) {
        resetAllFilters();
        return;
      }

      // Tap anywhere on a clipping surface to flip (unless clicking a link/button or selecting text)
      if (e.target.closest('a, button, input, select')) return;
      const selection = window.getSelection ? window.getSelection().toString().trim() : '';
      if (selection.length > 0) return;

      const clippingEl = e.target.closest('.clipping[data-story-id]');
      if (clippingEl) {
        toggleStoryFlip(clippingEl.dataset.storyId);
      }
    });
  }

  setupReaderEvents();
}

function setActiveCategory(cat) {
  state.activeCat = cat || 'all';
  if (dom.chipsContainer) {
    dom.chipsContainer.querySelectorAll('.chip').forEach(c => {
      const isMatch = c.dataset.cat === state.activeCat;
      c.classList.toggle('is-on', isMatch);
      c.setAttribute('aria-pressed', String(isMatch));
    });
  }
  renderCards();
}

function setActiveRegion(region) {
  state.activeRegion = region || 'all';
  if (dom.regionChips) {
    dom.regionChips.querySelectorAll('.pill').forEach(p => {
      const isMatch = p.dataset.region === state.activeRegion;
      p.classList.toggle('is-on', isMatch);
      p.setAttribute('aria-pressed', String(isMatch));
    });
  }
  renderCards();
}

function resetAllFilters() {
  state.searchQuery = '';
  state.activeSignal = 'all';
  if (dom.searchInput) dom.searchInput.value = '';
  if (dom.signalSelect) dom.signalSelect.value = 'all';
  setActiveCategory('all');
  setActiveRegion('all');
}

/* =====================================================================
   Post-It Flip Interaction & Accessibility Sync
   ===================================================================== */
function syncClippingFaceState(clippingEl, isFlipped) {
  if (!clippingEl) return;
  clippingEl.classList.toggle('is-flipped', isFlipped);

  const front = clippingEl.querySelector('.clipping__face--front');
  const back = clippingEl.querySelector('.clipping__face--back');
  if (front) {
    front.inert = isFlipped;
    front.setAttribute('aria-hidden', String(isFlipped));
  }
  if (back) {
    back.inert = !isFlipped;
    back.setAttribute('aria-hidden', String(!isFlipped));
  }

  clippingEl.querySelectorAll('[data-flip-story]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(isFlipped));
  });
}

function toggleStoryFlip(storyId, triggerEl) {
  if (!storyId || !dom.cardsContainer) return;
  const isCurrentlyFlipped = state.flippedIds.has(storyId);
  const nextFlipped = !isCurrentlyFlipped;

  if (nextFlipped) {
    state.flippedIds.add(storyId);
  } else {
    state.flippedIds.delete(storyId);
  }

  const clippingEl = Array.from(dom.cardsContainer.querySelectorAll('.clipping'))
    .find(el => el.dataset.storyId === storyId);

  if (clippingEl) {
    syncClippingFaceState(clippingEl, nextFlipped);

    // Move keyboard focus onto the newly revealed face's flip button so focus is never trapped in inert subtree
    if (triggerEl && document.activeElement === triggerEl) {
      const targetFaceSelector = nextFlipped ? '.clipping__face--back' : '.clipping__face--front';
      const nextBtn = clippingEl.querySelector(`${targetFaceSelector} .clipping__flip-btn`) ||
                      clippingEl.querySelector(`${targetFaceSelector} [data-flip-story]`);
      if (nextBtn) {
        requestAnimationFrame(() => nextBtn.focus({ preventScroll: true }));
      }
    }
  }

  updateFlipAllButton();
}

function toggleFlipAll() {
  const visible = state.filteredStories || [];
  if (visible.length === 0) return;

  const allFlipped = visible.every(s => state.flippedIds.has(s.id));
  for (const s of visible) {
    if (allFlipped) {
      state.flippedIds.delete(s.id);
    } else {
      state.flippedIds.add(s.id);
    }
  }

  if (dom.cardsContainer) {
    dom.cardsContainer.querySelectorAll('.clipping').forEach(el => {
      const id = el.dataset.storyId;
      syncClippingFaceState(el, state.flippedIds.has(id));
    });
  }

  updateFlipAllButton();
}

function updateFlipAllButton() {
  if (!dom.flipAllBtn) return;
  const visible = state.filteredStories || [];
  const allFlipped = visible.length > 0 && visible.every(s => state.flippedIds.has(s.id));
  dom.flipAllBtn.setAttribute('aria-pressed', String(allFlipped));
  const labelSpan = dom.flipAllBtn.querySelector('span');
  if (labelSpan) {
    labelSpan.textContent = allFlipped ? 'Show Front Page' : 'Flip All Notes';
  }
}

/* =====================================================================
   Formatting Helpers (XSS-safe Markdown & Timezone-safe Dates)
   ===================================================================== */
function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(text) {
  let safe = escapeHtml(text || '');
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  safe = safe.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  safe = safe.replace(/`([^`\n]+)`/g, '<code class="inline-code">$1</code>');
  return safe;
}

function formatRichLensText(text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  const lines = normalized.split('\n').map(l => l.trim()).filter(Boolean);
  const bulletPattern = /^-\s+/;
  const hasBullets = lines.some(l => bulletPattern.test(l));

  if (!hasBullets) {
    return formatInlineMarkdown(lines.join(' '));
  }

  let html = '';
  const listItems = [];
  const proseLines = [];

  for (const line of lines) {
    if (bulletPattern.test(line)) {
      listItems.push(line.replace(bulletPattern, ''));
    } else {
      proseLines.push(line);
    }
  }

  if (proseLines.length > 0) {
    html += `<span>${formatInlineMarkdown(proseLines.join(' '))}</span>`;
  }
  if (listItems.length > 0) {
    html += `<ul class="lens-sublist">${listItems.map(item => `<li>${formatInlineMarkdown(item)}</li>`).join('')}</ul>`;
  }
  return html;
}

function splitParagraphs(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean);
}

function truncateAtWord(text, maxLen = 280) {
  if (!text || text.length <= maxLen) return text;
  const slice = text.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(' ');
  const floor = Math.floor(maxLen * 0.6);
  return (lastSpace > floor ? slice.slice(0, lastSpace) : slice) + '…';
}

function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const isoMatch = String(dateStr).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const monthIdx = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const d = new Date(Date.UTC(year, monthIdx, day));
    if (!Number.isNaN(d.getTime())) {
      const month = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
      return `${day} ${month}`;
    }
  }
  const parsed = Date.parse(dateStr);
  if (Number.isFinite(parsed)) {
    const d = new Date(parsed);
    const day = d.getUTCDate();
    const month = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    return `${day} ${month}`;
  }
  return String(dateStr);
}

function extractDomain(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return 'source';
  }
}

/* =====================================================================
   Rendering: Masthead, Wire, Section Tabs, and Flippable Clippings
   ===================================================================== */
function renderAll() {
  if (!state.data) {
    if (dom.heroMeta) dom.heroMeta.textContent = 'No briefing data found.';
    return;
  }

  renderHero();
  renderSynthesis();
  renderFilterMetadata();
  renderCards();
}

function renderHero() {
  const data = state.data;
  const stories = data.stories || [];
  const isLatest = !state.latestEditionId || data.briefingId === state.latestEditionId;

  if (dom.heroEditionBadge) {
    dom.heroEditionBadge.textContent = isLatest ? 'Morning Edition' : 'Archive Edition';
  }

  if (dom.heroVerified) {
    if (data.verification?.passed) {
      dom.heroVerified.textContent = `✓ Verified · ${data.verification.exactUrlMatches}/${data.verification.totalStories} URLs`;
      dom.heroVerified.hidden = false;
    } else {
      dom.heroVerified.textContent = '';
      dom.heroVerified.hidden = true;
    }
  }

  if (dom.heroMeta) {
    const parts = [];
    if (data.briefingDate) parts.push(data.briefingDate);
    parts.push(`${stories.length} Dispatches`);
    const india = data.regionMix?.India || 0;
    const global = data.regionMix?.Global || 0;
    if (india + global > 0) {
      parts.push(`${india} India / ${global} Global`);
    }
    if (data.stats?.averageWordCount) {
      parts.push(`${data.stats.averageWordCount}w avg`);
    }
    dom.heroMeta.textContent = parts.join(' · ');
  }

  if (dom.footerEdition) {
    dom.footerEdition.textContent = data.briefingDate
      ? `Edition: ${data.briefingDate}`
      : 'Updated Daily';
  }
}

function renderSynthesis() {
  if (!dom.synthesisSection || !dom.synthesisGrid) return;
  const themes = state.data?.macroThemes || [];

  if (themes.length === 0) {
    dom.synthesisSection.hidden = true;
    return;
  }

  dom.synthesisSection.hidden = false;
  if (dom.synthesisSub) {
    dom.synthesisSub.textContent = `${themes.length} Cross-Currents · ${state.data.briefingDate || ''}`.trim();
  }

  dom.synthesisGrid.innerHTML = themes.map((theme, i) => {
    const tag = theme.tag || 'MACRO THEME';
    const colors = THEME_TAG_COLORS[tag] || THEME_TAG_COLORS['MACRO THEME'];
    const numStr = String(theme.index || i + 1).padStart(2, '0');

    return `
      <article class="wire-col" style="--accent:${colors.accent}; --tint:${colors.tint}">
        <div class="wire-col__meta">
          <span class="wire-col__num">No. ${escapeHtml(numStr)}</span>
          <span class="wire-col__tag">${escapeHtml(tag)}</span>
        </div>
        <h3 class="wire-col__title">${escapeHtml(theme.title)}</h3>
        <p class="wire-col__summary">${formatInlineMarkdown(theme.summary)}</p>
      </article>
    `;
  }).join('');
}

function renderFilterMetadata() {
  const stories = state.data?.stories || [];

  if (dom.chipCountAll) dom.chipCountAll.textContent = stories.length;
  if (dom.chipCountMarketing) dom.chipCountMarketing.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Marketing').length;
  if (dom.chipCountDistribution) dom.chipCountDistribution.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Distribution_Sales').length;
  if (dom.chipCountProduct) dom.chipCountProduct.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Product').length;
  if (dom.chipCountFinance) dom.chipCountFinance.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Finance').length;
  if (dom.chipCountTech) dom.chipCountTech.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Technology').length;
  if (dom.chipCountStrategy) dom.chipCountStrategy.textContent = stories.filter(s => normalizeVertical(s.vertical) === 'Strategy_Ops').length;

  const indiaCount = stories.filter(s => /^india$/i.test(s.region || '')).length;
  const globalCount = stories.filter(s => /^global$/i.test(s.region || '')).length;
  if (dom.regionChips) {
    if (indiaCount + globalCount > 0) {
      dom.regionChips.hidden = false;
      if (dom.regionCountIndia) dom.regionCountIndia.textContent = indiaCount;
      if (dom.regionCountGlobal) dom.regionCountGlobal.textContent = globalCount;
    } else {
      dom.regionChips.hidden = true;
      state.activeRegion = 'all';
    }
  }

  if (dom.signalSelect) {
    const counts = new Map();
    for (const s of stories) {
      for (const sig of (s.signals || [])) {
        counts.set(sig, (counts.get(sig) || 0) + 1);
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    dom.signalSelect.innerHTML = [
      `<option value="all">All Signals (${counts.size})</option>`,
      ...sorted.map(([sig, n]) => `<option value="${escapeHtml(sig)}">${escapeHtml(sig)} (${n})</option>`)
    ].join('');
    dom.signalSelect.value = counts.has(state.activeSignal) ? state.activeSignal : 'all';
    state.activeSignal = dom.signalSelect.value;
  }
}

function buildClippingMarkup(story) {
  const normVert = normalizeVertical(story.vertical);
  const cat = CATEGORY_MAP[normVert] || {
    name: story.verticalLabel || normVert,
    accent: 'var(--ochre)',
    tint: 'var(--wash-ochre)'
  };

  const isFlipped = state.flippedIds.has(story.id);
  const shortDate = formatShortDate(story.date);
  const sourceLabel = story.source || extractDomain(story.url);
  const paragraphs = splitParagraphs(story.narrative);
  const narrativeHtml = paragraphs.map(p => `<p>${formatInlineMarkdown(p)}</p>`).join('');
  const wordBadge = story.narrativeWordCount ? `${story.narrativeWordCount}w` : '';
  const metaBits = [story.region, shortDate, wordBadge].filter(Boolean).join(' · ');

  return `
    <article class="clipping${isFlipped ? ' is-flipped' : ''}" data-story-id="${escapeHtml(story.id)}" style="--accent:${cat.accent}; --tint:${cat.tint}">
      <div class="clipping__flipper">

        <!-- Front Face: Full News Summary -->
        <section class="clipping__face clipping__face--front" aria-label="News summary" ${isFlipped ? 'inert aria-hidden="true"' : 'aria-hidden="false"'}>
          <button type="button" class="clipping__dogear" data-flip-story="${escapeHtml(story.id)}" aria-pressed="${isFlipped}" aria-label="Flip to 5-D strategic Post-It note for ${escapeHtml(story.headline)}" title="Flip to 5-D Post-It">
            <span class="clipping__dogear-hint" aria-hidden="true">5-D Note ↻</span>
          </button>

          <div class="clipping__top">
            <span class="clipping__tag">
              <span class="clipping__tag-dot" aria-hidden="true"></span>
              ${escapeHtml(cat.name)}
            </span>
            ${metaBits ? `<span class="clipping__meta">${escapeHtml(metaBits)}</span>` : ''}
          </div>

          <h3 class="clipping__h">${escapeHtml(story.headline)}</h3>

          <div class="clipping__scroll">
            <div class="clipping__narrative">${narrativeHtml}</div>
          </div>

          <footer class="clipping__footer">
            <a class="clipping__src" href="${escapeHtml(story.url)}" target="_blank" rel="noopener noreferrer">
              <span>${escapeHtml(sourceLabel)}</span>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M7 17L17 7M17 7H8M17 7v9"></path>
              </svg>
            </a>

            <div class="clipping__actions">
              <button type="button" class="clipping__flip-btn" data-flip-story="${escapeHtml(story.id)}" aria-pressed="${isFlipped}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M3 12a9 9 0 0 1 15-6.7L21 8"></path>
                  <path d="M21 3v5h-5"></path>
                </svg>
                <span>5-D Note</span>
              </button>
              <button type="button" class="clipping__read-btn" data-open-story="${escapeHtml(story.id)}">
                Expand
                <span class="visually-hidden"> reader for ${escapeHtml(story.headline)}</span>
              </button>
            </div>
          </footer>
        </section>

        <!-- Back Face: Mini Post-It 5-D Strategic Breakdown -->
        <section class="clipping__face clipping__face--back" aria-label="5-D strategic Post-It note" ${isFlipped ? 'aria-hidden="false"' : 'inert aria-hidden="true"'}>
          <button type="button" class="clipping__dogear" data-flip-story="${escapeHtml(story.id)}" aria-pressed="${isFlipped}" aria-label="Flip back to news summary for ${escapeHtml(story.headline)}" title="Flip back to summary">
            <span class="clipping__dogear-hint" aria-hidden="true">Summary ↺</span>
          </button>

          <div class="postit__kicker">
            <span class="postit__stamp">5-D Desk Note · ${escapeHtml(cat.name)}</span>
            ${story.region ? `<span class="clipping__meta">${escapeHtml(story.region)}</span>` : ''}
          </div>

          <h4 class="postit__ref">${escapeHtml(story.headline)}</h4>

          <div class="clipping__scroll">
            <dl class="postit__lens">
              ${story.lens?.delta ? `<div class="postit__row"><dt class="postit__label">1. Delta</dt><dd style="display:inline;margin:0">${formatRichLensText(story.lens.delta)}</dd></div>` : ''}
              ${story.lens?.mechanism ? `<div class="postit__row"><dt class="postit__label">2. Mechanism</dt><dd style="display:inline;margin:0">${formatRichLensText(story.lens.mechanism)}</dd></div>` : ''}
              ${story.lens?.strategicImpact ? `<div class="postit__row"><dt class="postit__label">3. Impact</dt><dd style="display:inline;margin:0">${formatRichLensText(story.lens.strategicImpact)}</dd></div>` : ''}
              ${story.lens?.coreLesson ? `<div class="postit__row"><dt class="postit__label">4. Core Lesson</dt><dd style="display:inline;margin:0">${formatRichLensText(story.lens.coreLesson)}</dd></div>` : ''}
              ${story.lens?.lateralTransfer ? `<div class="postit__row"><dt class="postit__label">5. Lateral Transfer</dt><dd style="display:inline;margin:0">${formatRichLensText(story.lens.lateralTransfer)}</dd></div>` : ''}
            </dl>
          </div>

          <footer class="clipping__footer">
            <button type="button" class="clipping__flip-btn clipping__flip-btn--back" data-flip-story="${escapeHtml(story.id)}" aria-pressed="${isFlipped}">
              <span>↺ Back to Summary</span>
            </button>
            <button type="button" class="clipping__read-btn" data-open-story="${escapeHtml(story.id)}">
              Expand
              <span class="visually-hidden"> reader for ${escapeHtml(story.headline)}</span>
            </button>
          </footer>
        </section>

      </div>
    </article>
  `;
}

function renderCards() {
  if (!dom.cardsContainer || !state.data) return;

  const stories = state.data.stories || [];
  const q = state.searchQuery;

  const filtered = stories.filter(story => {
    const normVert = normalizeVertical(story.vertical);
    if (state.activeCat !== 'all' && normVert !== state.activeCat) return false;

    if (state.activeRegion !== 'all') {
      if ((story.region || '').toLowerCase() !== state.activeRegion.toLowerCase()) return false;
    }

    if (state.activeSignal !== 'all') {
      if (!Array.isArray(story.signals) || !story.signals.includes(state.activeSignal)) return false;
    }

    if (q) {
      const haystack = [
        story.headline,
        story.narrative,
        story.source,
        story.region,
        story.verticalLabel,
        ...(story.signals || []),
        story.lens?.delta,
        story.lens?.mechanism,
        story.lens?.strategicImpact,
        story.lens?.coreLesson,
        story.lens?.lateralTransfer
      ].filter(Boolean).join(' ').toLowerCase();

      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  state.filteredStories = filtered;

  if (dom.resultsStatus) {
    const activeFilters = [];
    if (state.activeCat !== 'all') activeFilters.push(CATEGORY_MAP[state.activeCat]?.name || state.activeCat);
    if (state.activeRegion !== 'all') activeFilters.push(state.activeRegion);
    if (state.activeSignal !== 'all') activeFilters.push(state.activeSignal);
    if (q) activeFilters.push(`“${q}”`);
    const suffix = activeFilters.length > 0 ? ` matching ${activeFilters.join(' · ')}` : '';
    dom.resultsStatus.textContent = `Showing ${filtered.length} of ${stories.length} dispatches${suffix}`;
  }

  if (filtered.length === 0) {
    dom.cardsContainer.innerHTML = `
      <div class="empty-state">
        <p class="empty-state__title">No matching dispatches found</p>
        <p class="empty-state__sub">Try clearing your search query or switching section, desk, or signal filters.</p>
        <button type="button" class="empty-state__reset" id="reset-filters-btn">Reset all filters</button>
      </div>
    `;
    updateFlipAllButton();
    return;
  }

  dom.cardsContainer.innerHTML = `
    <section class="clippings-grid" aria-label="Dispatches">
      ${filtered.map(s => buildClippingMarkup(s)).join('')}
    </section>
  `;

  updateFlipAllButton();
}

/* =====================================================================
   Slide-Out Full-Narrative Reader (Native <dialog> + Top-Layer Motion)
   ===================================================================== */
let supportsDisplayTransition;
function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return Boolean(window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay());
}

function applyLatestUpdate(latestData) {
  if (!latestData) return;
  const wasViewingLatest = !state.activeEditionId || state.activeEditionId === state.latestEditionId;

  state.latestEditionId = latestData.briefingId || state.latestEditionId;
  state.latestGeneratedAt = latestData.generatedAt || state.latestGeneratedAt;

  if (wasViewingLatest) {
    state.data = latestData;
    state.activeEditionId = state.latestEditionId;
    state.activeSignal = 'all';
    if (!(latestData.stories || []).some(s => Boolean(s.region))) {
      state.activeRegion = 'all';
    }
  }

  populateArchiveSelect();
  renderAll();
}

async function checkForLatestUpdate(force = false) {
  const now = Date.now();
  if (!force && now - state.lastUpdateCheckAt < 60000) return;
  state.lastUpdateCheckAt = now;

  const latestFromNet = await fetchJsonSafe('data/latest.json', true);
  if (!latestFromNet) return;

  const idChanged = latestFromNet.briefingId && latestFromNet.briefingId !== state.latestEditionId;
  const genChanged = latestFromNet.generatedAt && latestFromNet.generatedAt !== state.latestGeneratedAt;
  if (!idChanged && !genChanged) return;

  const archiveFromNet = await fetchJsonSafe('data/archive.json', true);
  if (Array.isArray(archiveFromNet)) {
    state.archive = archiveFromNet;
  }

  if (dom.readerDialog?.open) {
    state.pendingLatest = latestFromNet;
    return;
  }

  applyLatestUpdate(latestFromNet);
}

function setupAutoRefresh() {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForLatestUpdate(false);
    }
  });
  window.addEventListener('focus', () => {
    checkForLatestUpdate(false);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      checkForLatestUpdate(true);
    }
  }, 10 * 60 * 1000);
}

async function closeReaderDialog() {
  const dialog = dom.readerDialog;
  if (!dialog || !dialog.open) return;

  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map(a => a.finished)),
        new Promise(r => setTimeout(r, 400))
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

function setupReaderEvents() {
  const dialog = dom.readerDialog;
  if (!dialog) return;

  if (dom.readerClose) {
    dom.readerClose.addEventListener('click', () => closeReaderDialog());
  }

  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeReaderDialog();
  });

  dialog.addEventListener('close', () => {
    if (state.pendingLatest) {
      const pending = state.pendingLatest;
      state.pendingLatest = null;
      applyLatestUpdate(pending);
    }
  });

  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => {
      pressedOutside = isOutside(e);
    });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && isOutside(e)) {
        closeReaderDialog();
      }
      pressedOutside = false;
    });
  }

  if (dom.readerPrev) {
    dom.readerPrev.addEventListener('click', () => navigateReader(-1));
  }
  if (dom.readerNext) {
    dom.readerNext.addEventListener('click', () => navigateReader(1));
  }
  if (dom.readerCopyMd) {
    dom.readerCopyMd.addEventListener('click', copyActiveStoryMarkdown);
  }
}

function openReader(storyId) {
  const list = state.filteredStories.length > 0 ? state.filteredStories : (state.data?.stories || []);
  const story = list.find(s => s.id === storyId) || (state.data?.stories || []).find(s => s.id === storyId);
  if (!story || !dom.readerDialog) return;

  populateReader(story);
  if (!dom.readerDialog.open) {
    dom.readerDialog.removeAttribute('data-closing');
    dom.readerDialog.showModal();
  }
}

function populateReader(story) {
  state.activeReaderId = story.id;
  const normVert = normalizeVertical(story.vertical);
  const cat = CATEGORY_MAP[normVert] || {
    name: story.verticalLabel || normVert,
    accent: 'var(--ochre)',
    tint: 'var(--wash-ochre)'
  };

  dom.readerDialog.style.setProperty('--accent', cat.accent);
  dom.readerDialog.style.setProperty('--tint', cat.tint);

  if (dom.readerTag) {
    dom.readerTag.innerHTML = `<span class="clipping__tag-dot" aria-hidden="true"></span> ${escapeHtml(cat.name)}`;
  }

  if (dom.readerMetaLine) {
    const bits = [story.region, formatShortDate(story.date), story.narrativeWordCount ? `${story.narrativeWordCount} words` : ''].filter(Boolean);
    dom.readerMetaLine.textContent = bits.join(' · ');
  }

  if (dom.readerTitle) {
    dom.readerTitle.textContent = story.headline || '';
  }

  if (dom.readerSourceInfo) {
    const sourceName = story.source || extractDomain(story.url);
    dom.readerSourceInfo.textContent = `Source: ${sourceName} (${extractDomain(story.url)})`;
  }

  if (dom.readerSignals) {
    dom.readerSignals.innerHTML = (story.signals || [])
      .map(sig => `<span class="signal-badge">${escapeHtml(sig)}</span>`)
      .join('');
  }

  if (dom.readerNarrative) {
    const paras = splitParagraphs(story.narrative);
    dom.readerNarrative.innerHTML = paras
      .map(p => `<p>${formatInlineMarkdown(p)}</p>`)
      .join('');
  }

  if (dom.readerLens) {
    const items = [
      { label: '1. What Changed (The Delta)', value: story.lens?.delta },
      { label: '2. How It Changed (The Mechanism)', value: story.lens?.mechanism },
      { label: '3. Strategic Impact', value: story.lens?.strategicImpact },
      { label: '4. Core Lesson', value: story.lens?.coreLesson },
      { label: '5. Cross-Industry Lateral Transfer', value: story.lens?.lateralTransfer }
    ].filter(item => Boolean(item.value));

    dom.readerLens.innerHTML = items.map(item => `
      <div class="reader__lens-item">
        <dt>${escapeHtml(item.label)}</dt>
        <dd>${formatRichLensText(item.value)}</dd>
      </div>
    `).join('');
  }

  if (dom.readerExtLink) {
    dom.readerExtLink.href = story.url || '#';
  }

  if (dom.readerCopyMd) {
    dom.readerCopyMd.textContent = 'Copy Markdown';
  }

  const list = state.filteredStories;
  const idx = list.findIndex(s => s.id === story.id);
  if (dom.readerPrev) dom.readerPrev.disabled = idx <= 0;
  if (dom.readerNext) dom.readerNext.disabled = idx < 0 || idx >= list.length - 1;

  if (dom.readerBody) {
    dom.readerBody.scrollTop = 0;
  }
}

function navigateReader(delta) {
  const list = state.filteredStories;
  const idx = list.findIndex(s => s.id === state.activeReaderId);
  if (idx < 0) return;
  const next = list[idx + delta];
  if (next) populateReader(next);
}

async function copyActiveStoryMarkdown() {
  const story = (state.data?.stories || []).find(s => s.id === state.activeReaderId);
  if (!story || !dom.readerCopyMd) return;

  const md = [
    `### ${story.headline}`,
    `- **Source**: ${story.source || extractDomain(story.url)} | ${story.region || 'Global'} | ${story.date || ''} | ${story.url}`,
    '',
    '#### Phase A: Comprehensive News Context',
    splitParagraphs(story.narrative).join('\n\n'),
    '',
    '#### Phase B: 5-Dimensional Strategic Lens',
    story.lens?.delta ? `1. **The Delta**: ${story.lens.delta}` : '',
    story.lens?.mechanism ? `2. **The Mechanism**: ${story.lens.mechanism}` : '',
    story.lens?.strategicImpact ? `3. **Strategic Impact**: ${story.lens.strategicImpact}` : '',
    story.lens?.coreLesson ? `4. **Core Lesson**: ${story.lens.coreLesson}` : '',
    story.lens?.lateralTransfer ? `5. **Lateral Transfer**:\n${story.lens.lateralTransfer}` : ''
  ].filter(Boolean).join('\n');

  try {
    await navigator.clipboard.writeText(md);
    dom.readerCopyMd.textContent = 'Copied!';
    setTimeout(() => {
      if (dom.readerCopyMd) dom.readerCopyMd.textContent = 'Copy Markdown';
    }, 1800);
  } catch {
    dom.readerCopyMd.textContent = 'Copy failed';
  }
}
