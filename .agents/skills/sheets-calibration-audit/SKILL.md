---
name: sheets-calibration-audit
description: Audits historical Feed_Ledger stories in Google Sheets via the gsheets CLI alongside verification_*.json telemetry and updates human signal ratings and pinned calibration rules in workspace/iteration_log.md. Use when the user asks to review briefing quality trends, audit Google Sheets rows, or log signal ratings.
---

# Google Sheets Calibration & Telemetry Audit

Close the human-in-the-loop feedback loop between published rows in Google Sheets (`Feed_Ledger`), local verification reports (`workspace/daily_inputs/verification_*.json`), and [workspace/iteration_log.md](../../../workspace/iteration_log.md).

## Prerequisites
- Authenticated `gsheets` CLI (`pereiraaaron26@gmail.com`). Follow all safety rules in the `gsheets` plugin skill (never clear/delete sheets or rows without explicit user confirmation; never scrape `docs.google.com/spreadsheets/...` URLs directly).

## Steps

### Step 1: Locate & Read the `Feed_Ledger` Spreadsheet
1. Search Drive for the briefing ledger if the `SPREADSHEET_ID` is not already provided:
   ```powershell
   gsheets readonly list "Business" --json
   ```
   (Or ask the user for the spreadsheet ID/URL if multiple sheets match.)
2. Inspect sheet tabs and read recent rows:
   ```powershell
   gsheets readonly list-sheets <SPREADSHEET_ID>
   gsheets readonly read <SPREADSHEET_ID> 'Feed_Ledger!A1:M100' --json
   ```

### Step 2: Cross-Check Against Local Verification Telemetry
Read the recent `workspace/daily_inputs/verification_*.json` files and `data/archive.json`:
1. Compare **Region Mix** trends (`India% / Global%` vs `60% / 40%` target).
2. Compare **Narrative Depth** trends (`averageNarrativeWordCount`, `shallowNarrativeCount` vs `285–370w` target).
3. Check **Vertical Balance** across all 6 canonical sections (`Marketing`, `Distribution_Sales`, `Product`, `Finance`, `Technology`, `Strategy_Ops`) and identify duplicate URLs or source over-concentration in `Feed_Ledger`.

### Step 3: Record Human Signal Rating & Calibration Rules
1. Ask the user for their **1–5 signal rating** and qualitative notes for the audited briefing date(s) if not already provided.
2. Update the matching `## Run Date: YYYY-MM-DD` section in [workspace/iteration_log.md](../../../workspace/iteration_log.md):
   - Replace `- **Signal Rating**: Pending human review (1-5)` with `- **Signal Rating**: <N>/5 (<brief rationale>)`.
   - If the user specifies a durable rule (e.g., feed prioritization, sector focus, or formatting preference), add it under `## Pinned Calibration Rules` so every future run of `scripts/cloud_daily_intelligence.js` applies it automatically.
3. Present a concise audit table (Date | Stories | Avg Words | India/Global | Errors/Warnings | Rating) and confirm whether the user wants the updated `workspace/iteration_log.md` committed to `main`.
