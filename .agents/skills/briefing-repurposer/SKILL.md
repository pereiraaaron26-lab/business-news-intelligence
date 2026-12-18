---
name: briefing-repurposer
description: Repurposes a verified daily briefing (data/latest.json or data/briefings/YYYY-MM-DD.json) into LinkedIn posts/carousels, founder/student email newsletters, or spoken morning audio scripts while preserving exact figures and canonical URLs. Use when the user asks to turn a briefing into social posts, newsletters, or audio/podcast scripts.
---

# Briefing Repurposer

Transform verified stories from `data/latest.json` (or `data/briefings/YYYY-MM-DD.json`) into publication-ready external formats strictly grounded in the briefing's verified figures, deltas, and URLs.

## Companion Skills to Enforce
- [newsroom-style](../newsroom-style/SKILL.md) — Sharp ledes, numerals, `"said"` attribution.
- [ai-writing-detox](../ai-writing-detox/SKILL.md) & [writing-clearly-and-concisely](../writing-clearly-and-concisely/SKILL.md) — Active voice, zero engagement-bait filler, zero banned AI-slop words (*delve, landscape, leverage, robust, ecosystem, game-changer, "It's not about X, it's about Y"*).
- [source-verification](../source-verification/SKILL.md) — Never alter currencies, percentages, or canonical URLs from the source JSON.

---

## Supported Output Formats

### 1. LinkedIn Executive Post or Carousel (`--format linkedin`)
- **Single Post (180–260 words)**:
  - **Line 1–2 (Hook)**: Concrete quantitative tension or surprising strategic delta (no clickbait questions or emoji spam).
  - **Body (3–4 short paragraphs / bullets)**: Synthesize 1 macro theme or 3 connected stories with exact metrics (`₹`/`$` figures verbatim) and the transferable **Core Lesson** / **Lateral Transfer**.
  - **Attribution & CTA**: Cite exact outlet names and canonical source URLs at the bottom (`Sources: ...`).
- **Carousel Outline (6–8 slides)**:
  - Slide 1: Cover headline + core tension (`<= 12 words`).
  - Slides 2–6: One story or dimension per slide (`Delta` -> `Mechanism` -> `Impact`, `<= 45 words/slide`).
  - Final Slide: Synthesis takeaway + source attribution list.

### 2. 3-Minute Founder & Student Newsletter (`--format newsletter`)
- **Subject Line**: 2 options (`<= 55 chars`, concrete metric + sector).
- **The Big Picture (3 Macro Cross-Currents)**: Distill `macroThemes` in 3 crisp 2-sentence blocks.
- **6-Section Rapid Scan**: One 2-sentence takeaway per covered vertical (`Marketing`, `Distribution & Sales`, `Product`, `Finance`, `Technology`, `Strategy & Ops`) linking `[Source](url)` and highlighting the **Core Lesson**.

### 3. 5-Minute Spoken Audio Briefing Script (`--format audio`)
- **Length**: ~650–750 words (~5 minutes at 135 wpm).
- **Broadcast Formatting**:
  - Write for the ear: short sentences, natural spoken transitions, no markdown tables, no raw URLs read aloud, and spell out acronyms on first mention (`SEBI`, `FTC`, `CNG`, `ARPU`) or format currencies cleanly (`1,800 crore rupees`, `29 billion dollars`).
  - Structure: 20-second cold open (top macro theme) -> 6 concise section beats -> 20-second closing strategic takeaway.

---

## Workflow
1. Read `data/latest.json` (or the requested `data/briefings/YYYY-MM-DD.json`) and verify `verification.passed === true` (if present).
2. Select the format requested by the user (or ask which of LinkedIn, Newsletter, or Audio they want if unspecified).
3. Draft strictly from `executiveSynthesis`, `stories[].narrative`, `stories[].lens`, and `stories[].url`.
4. Run a final self-check against [ai-writing-detox](../ai-writing-detox/SKILL.md) and confirm every number and URL matches the JSON bundle verbatim before saving or presenting.
