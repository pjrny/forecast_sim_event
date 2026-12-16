# Budget templates by festival type

Blank budget templates, one per Festival Forecaster preset type. Built from the Master Budget (Tool Music + Camping Festival Master Budgeting Tool, baseline N0 = 7,888) plus that type's preset patches in \`presets_model.json\`. Nothing here changes the simulator: \`js/\`, \`budget_model.json\` and \`presets_model.json\` are untouched, and the Master Budget still reconciles exactly at N = 7,888.

| File | Preset type | Representative N | Total opex G3 | Full profit K47 | Status |
|---|---|---|---|---|---|
| \`multiday_camping.xlsx\` | multiday_camping — Multi-day camping festival (the Master Budget itself) | 7,888 | $1,210,666.57 | $959,827.20 | template |
| \`city.xlsx\` | city — City event (inside a big city) | 5,000 | $1,172,841.99 | −$15,286.62 | template |
| \`homegrown.xlsx\` | homegrown — Small / medium homegrown | 2,500 | $413,650.84 | $311,827.66 | template |
| \`remote_city.xlsx\` | remote_city — Build-a-city (remote camping festival) | 7,888 | $1,358,412.17 | $812,081.60 | template |
| \`DRAFT_multiday_camping_50k_plus.xlsx\` | multiday_camping at 73,000, departments × Bonnaroo 2025 snapshot multipliers | 73,000 | $28,648,228.97 | −$9,015,256.72 | **DRAFT, not applied to the sim, low confidence (Muse grade D, n = 1)** |
| \`DRAFT_city_50k_plus.xlsx\` | city at 65,000, departments × Lovers & Friends 2024 snapshot multipliers | 65,000 | $19,318,823.61 | −$4,930,603.73 | **DRAFT, not applied to the sim, low confidence (Muse grade D, n = 1)** |

Each \`.spec.json\` is the machine-readable version (line kind, rate, preset multiplier, source, notes) and is what the Google Sheets copies were built from.

## Workbook layout
- **Read me** — what the template is, the flat $199 ticket note; DRAFT files start with a DRAFT banner.
- **Summary** — attendance, ticket + camping revenue (K22), department totals, total opex (G3), ticket profit (K24), ancillary income, add-backs, full profit (K47). All formulas.
- **Inputs** — yellow cells are editable: attendance N, GA ticket price, camping fee, camp mix.
- **Budget** — every Master Budget line (plus preset adders such as "City permits, police detail & curfew compliance"), with a live amount formula, the Master Budget cell, and the assumption source / preset reason per line.
- **Ancillary income** — ancillary streams, scaled with N, with preset multipliers.

Line formulas by kind: fixed → a; fixed scaled with N → a × N/N0; per head → a × N; hybrid (venue) → a × N + b; card fees → 3% × K22; sales tax → coefficient × N × K2 (K2 at the template N is on Inputs). Each amount is multiplied by the department modifier (e.g. the camping ×1.10 wizard modifier), so lines sum exactly to G3.

Recalculated in LibreOffice, every sheet matches the simulator to the cent for G3, K22 and K47.

## Flat $199 ticket
Every preset keeps the Master Budget GA ticket price of $199 at every size. The large-festival snapshots charge far more: Bonnaroo 2018 GA $299, Lovers & Friends 2024 GA $325, Bonnaroo 2025 GA $420. With $199 the two 50k+ DRAFTs show large losses (−$9.0M and −$4.9M) even though Muse's if-held estimates for those events are profitable. Edit the ticket price on Inputs.

## 50k+ DRAFTs
Muse's own brief says not to scale the template linearly from ~4k to ~76k, and all three Muse runs are grade D (exploratory; do not tune defaults). The DRAFTs apply the snapshot department multipliers (actual ÷ simulated at the snapshot N) only for the sheet, to show what a 50k+ budget shape looks like. Departments without a snapshot value (pre-production for city, ticketing, annual ops) stay at the preset value. Safety costs reported by Muse ($0.9M / $2.5M) are not mapped.

## Rebuild
\`\`\`
node scripts/build_type_templates.js
node templates/by_type/fix_sales_tax_coef.js
python3 templates/by_type/build_xlsx.py
\`\`\`

No personal or contact details are included.
