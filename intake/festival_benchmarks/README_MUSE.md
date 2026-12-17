# Festival benchmark intake — instructions for Muse AI / Meta AI

You research one real festival edition and fill **one Excel workbook**. The Festival Forecaster then copies the
festival's decisions into its simulator, runs it, and measures how far its numbers are from what really happened.
That gap (the **delta**) is the number we close over time — so honest labels matter more than complete numbers.

## 1. Get the template

`intake/festival_benchmarks/festival_benchmark_template.xlsx` in GitHub repo `pjrny/forecast_sim_event`.
Copy it; do not edit the blank file. Do not rename tabs, keys or headers, and do not add rows above the header row.

| Tab | What goes in it |
|---|---|
| Instructions | Rules + allowed values. Leave cell B4 = `benchmark.v1`. |
| 1_Festival_Decisions | **Part 1 — what the festival actually decided that year**: type, location, venue, days, attendance, capacity, ticket tiers + prices, camping, lineup / headliner tier, talent budget, RFID, sponsors, F&B, merch, parking, site / ops, safety / weather, what happened. |
| 2_Simulator_Settings | **Part 2 — the same decisions in the simulator's own options** (preset_type, lineup_status, N, show_days, camping, ticket_price, camp_fee, p_camp, rfid, add-ons). |
| 3_Actual_Results | **Part 3 — the real results**: revenue (total, tickets, non-ticket, sponsorship, F&B, merch, vendor fees, parking), expenses (total + by department), net profit / loss, break-even, research grade + confidence. |

Fill only the value column (`value` / `value_used` / `actual_value`), plus `source_status` and the note column. Rows marked * are required.

## 2. Label every row honestly

| source_status | Use when | Note column must say |
|---|---|---|
| `sourced` | Published / reported fact (press release, official site, filings, trade press, ticketing page) | URL or report name |
| `assumed` | Your estimate, a number you derived (e.g. 65,000 × $355), or a simulator default | How you got it |
| `unknown` | Not found | Leave value blank |

- **Never invent a number.** Blank + `unknown` beats a guess. Estimates are welcome only when marked `assumed`.
- Part 2 only allows `sourced` (copied from a sourced Part 1 row) or `assumed` (estimate or default).
- Cancelled or partly held events: Part 3 may hold the **if-held base case**. Mark it `assumed` and write "IF-HELD" in the note.
- Do not copy a Part 3 result into a Part 2 input (e.g. lineup 100 + known_talent_fees = actual talent cost). The evaluator flags it as a leak and drops it from the score.
- Money: USD, plain numbers (no $ or commas). Fractions: 0–1 (0.9 = 90%). Dates: YYYY-MM-DD.
- **No personal names, emails or phone numbers** anywhere. Festival, venue and company names are fine. The evaluator rejects files with email- or phone-like text.

## 3. Allowed values (mirror the simulator's `presets_model.json`)

| Field | Values |
|---|---|
| festival_type / preset_type | `multiday_camping` (2–3+ days, camping; Master Budget as-is) · `city` (inside a big city, no camping) · `homegrown` (about 1–5k people, local talent) · `remote_city` (build-a-city remote camping) |
| lineup_status / lineup_status_at_onsale | `0` · `50` · `100` (% of lineup booked/known). Use `0` in Part 2 unless the fees were public before the results. |
| camping, rfid (Part 2) | `on` · `off` |
| safety_weather, sponsors_booths (Part 2) | `off` (on is not supported in benchmark.v1) |
| camping, rfid, sold_out (Part 1) | `yes` · `no` · `unknown` |
| venue_type | greenfield_farm · fairground · urban_park · festival_grounds · stadium_arena · clear_span_hall · remote_site · other |
| headliner_tier | local · regional · national · major-headliner · unknown |
| outcome_status | held · partially_held · cancelled · unknown |
| muse_grade / muse_confidence | A–F / high · medium · low |

How Part 1 maps to Part 2: festival_type → preset_type · attendance → N · show_days → show_days · camping yes/no → on/off ·
GA multi-day price → ticket_price (K7) · camping fee → camp_fee (K6) · camping share → p_camp (K8, blank = 0.9) · RFID yes → rfid on.

## 4. Name and drop the file

- Name: `YYYY_<slug>_benchmark.xlsx` — year of the edition + lowercase-dash slug, e.g. `2024_lovers-friends_benchmark.xlsx`, `2025_bonnaroo_benchmark.xlsx`. The slug and year must match Part 1 rows `slug` and `year`.
- Drop it into **`intake/festival_benchmarks/incoming/`** (GitHub upload or a PR). Every workbook there joins the daily template test batch.

## 5. What happens next (automatic)

```
python3 scripts/eval_benchmark_excel.py                  # validate + evaluate every workbook in incoming/
python3 scripts/eval_benchmark_excel.py --emit-snapshots # also add NEW festivals to data/snapshots (snapshot.v1)
```

The evaluator validates the file, counts sourced vs assumed, runs the real simulator engine (deterministic + Monte Carlo,
2,000 draws, fixed seed 42 — no AI-typed numbers), and writes `intake/festival_benchmarks/results/<file>.md|json` and
`results/summary.csv|md|json` with $ delta, % delta, MAPE and whether the actual lands inside the simulator's P10–P90 band.
If the file is invalid it prints every problem; fix and re-drop.

Regenerate the blank template after simulator options change: `python3 scripts/build_benchmark_template.py --blank-only`.
