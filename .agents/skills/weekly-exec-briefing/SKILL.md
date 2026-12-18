---
name: weekly-exec-briefing
description: Compiles multi-day verified briefings from data/briefings/*.json into a Weekly Strategy Memo and builds a formatted Google Slides Executive Deck via the gslides CLI. Use when the user asks for a weekly summary, executive memo, board deck, or Google Slides presentation from recent briefings.
---

# Weekly Executive Briefing & Google Slides Deck

Synthesize verified daily intelligence JSON bundles (`data/briefings/*.json`) into an executive strategy memo and a polished Google Slides presentation without inventing figures or URLs.

## Prerequisites & Companion Skills
- Enforce [source-verification](../source-verification/SKILL.md) (no ungrounded claims or modified URLs) and [writing-clearly-and-concisely](../writing-clearly-and-concisely/SKILL.md) / [ai-writing-detox](../ai-writing-detox/SKILL.md).
- For all Google Slides operations, follow the `gslides` plugin skill (`gslides` CLI authenticated as `pereiraaaron26@gmail.com`). Never scrape `docs.google.com/presentation/...` URLs directly.

## Steps

### Step 1: Compile Grounded Memo & Deck Outline
Run the deterministic aggregator script over the last N briefing days (default `7`):
```powershell
node .agents/skills/weekly-exec-briefing/scripts/compile_weekly_memo.js --days 7
```
This outputs:
- `workspace/briefings/weekly_memo_YYYY-MM-DD.md` — Scannable weekly synthesis across all functional sections.
- `workspace/daily_inputs/weekly_deck_outline_YYYY-MM-DD.json` — Slide-by-slide structured outline with KPIs, macro themes, vertical deltas, core lessons, and speaker-note source URLs.

### Step 2: Build the Google Slides Deck (Using `gslides`)
1. Verify the `gslides` CLI is available (`gslides --version`; if needed, initialize via the `gslides` skill setup script once).
2. Create a blank presentation:
   ```powershell
   gslides mutate create --title "Weekly Business Intelligence Briefing — YYYY-MM-DD"
   ```
   Capture the returned `PRESENTATION_ID`.
3. Generate a single-pass `batch.json` in the artifact/scratch directory using `weekly_deck_outline_YYYY-MM-DD.json`:
   - Delete default placeholders `i0` and `i1` on slide `p`, then build a clean dark→light→dark executive palette (e.g., `#1E2761` navy title/closing slides, `#F8FAFC` light content slides with crisp `#0F172A` headers and `#334155` body text).
   - Slide 1 (`p`): Title, coverage window, total verified stories.
   - Slide 2: KPI Scorecard (total stories, average narrative depth, India/Global mix, top strategic signals).
   - Slide 3: Top Macro Cross-Currents (concise 2-line bullets per theme).
   - Slides 4–N: One slide per covered vertical (`Marketing`, `Distribution & Sales`, `Product`, `Finance`, `Technology`, `Strategy & Ops`) showing 2–3 key story deltas + core lessons in two-column cards.
   - Populate `set-notes` on every slide with the exact canonical source URLs from the deck outline.
4. Execute the batch:
   ```powershell
   gslides mutate batch <PRESENTATION_ID> -f <scratch>/weekly_deck_batch.json --json
   ```

### Step 3: Visual QA & Delivery
1. Export slide thumbnails via `gslides readonly export-thumbnail <PRESENTATION_ID> <scratch>/slide_N.png --slide <SLIDE_ID>` and inspect them via `read_file` to verify zero text overflow or overlapping boxes.
2. Fix any layout overlap with targeted `gslides mutate` calls.
3. Return clickable links to `workspace/briefings/weekly_memo_YYYY-MM-DD.md` and `https://docs.google.com/presentation/d/<PRESENTATION_ID>/edit`. Never share presentations publicly unless explicitly requested by the user.
