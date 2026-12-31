# Calibration snapshots (snapshot.v1) and Monte Carlo benchmarks

Goal: measure how close the Festival Forecaster is to **real events**, segment by segment, without ever changing the
default simulator by accident. The Master Budget workbook still wins: the default preset reconciles at N=7888.

## 1. Snapshot files — data/snapshots/*.json

One JSON per real event (a Muse AI report, a published budget, a post-mortem…). Schema: [docs/snapshot.v1.schema.json](snapshot.v1.schema.json).
Validator: scripts/lib/snapshots.js validate().

| Field | Meaning |
|---|---|
| schema, id | "snapshot.v1", lowercase slug (e.g. "pine-hollow-2025") |
| example | true only for fictional test fixtures (name and source must say EXAMPLE). Skipped by default in eval. |
| event {name, year, city, state, country} | Event identity. No people's contact details anywhere. |
| source {name, url, muse_report_date, muse_report_folder} | Where the numbers came from; the Muse report date (YYYY-MM-DD) and its Drive subfolder name |
| event_type | city · homegrown · multi-day · camping → presets city · homegrown · multiday_camping · remote_city |
| attendance {value, basis, confidence} | Reported / estimated / capacity / tickets_sold |
| show_days, camping, rfid | Known site facts |
| talent_tier, headliners[] | local · regional · national · major-headliner · unknown; act names (+ fee if public) |
| ticket_prices {ga, vip, camping, day_pass, currency} | ga → K7 ticket, camping → K6 camp fee |
| **budget** (optional) | lines {line id or cell → $}, departments {site, production, talent, marketing, pre_production, misc, ticketing, staff, annual_ops → $}, total_expenses, **confidence** |
| **talent** (optional) | total, per_act[{name, fee}], **confidence** |
| **revenue** (optional) | gross, net, by_stream {tickets, merch, bar, vendor_fees, sponsorship, parking, camping_upgrades, water, ice, …}, **confidence** |
| **outcome** (optional) | profit_loss (+ basis reported/derived/estimated), **confidence** |
| completeness {level} | full · partial · minimal (informational; promotion uses the computed budget share) |

Every block is optional — a snapshot may be **only talent** or **only revenue**. Line ids are in
[BUDGET_LINE_IDS.md](BUDGET_LINE_IDS.md) (generated from budget_model.json). Unknown stream keys are kept but not scored.
The validator rejects email- or phone-like text.

## 2. Evaluation — scripts/snapshot_eval.js

    node scripts/snapshot_eval.js                     # real snapshots only
    node scripts/snapshot_eval.js --include-examples  # + EXAMPLE fixtures
    node scripts/snapshot_eval.js --draws 2000 --seed 42 --out reports/snapshot_eval

Configuration uses **known inputs only**: event-type preset, attendance (N), show days, camping, RFID add-on, GA and
camping prices; lineup status 0% booked. Budget / talent / revenue / outcome are never fed in (no leakage).

Scoring — only fields present in the snapshot:

| Snapshot field | Simulator value | P10–P90 band |
|---|---|---|
| budget.lines.X | deterministic $ for line X (G3 difference with the line zeroed) | — |
| budget.departments.D | departments[D] | talent only (lognormal σ of the lineup preset) |
| budget.total_expenses | total opex | MC expenses per draw |
| talent.total | departments.talent | lognormal talent band |
| revenue.gross | K22 + ancillaries (+ sponsors/booths) | MC revenue per draw (net + opex − add-backs) |
| revenue.by_stream.tickets | K22 | MC ticket revenue |
| revenue.by_stream.{merch, bar, …} | matching K33:K45 ancillary | — |
| outcome.profit_loss | K47 | MC net |

Output: reports/snapshot_eval.json + .md — per snapshot (error %, in band yes/no) and per segment
(event type × size band <1k / 1-5k / 5-15k / 15-50k / 50k+): MAPE, median APE, share of actuals inside P10–P90
(well-calibrated bands ≈ 80%). reports/ is git-ignored.

## 3. Promotion to a preset template (opt-in, off by default)

    node scripts/snapshot_eval.js --promote <snapshot-id> [--min-share 0.8] [--template-dir data/snapshot_presets]

Only when the snapshot's budget covers ≥ 80% of the Master Budget G3 dollars (departments or lines). Writes
data/snapshot_presets/<id>.template.json: departments → dept_mult (actual ÷ simulated), lines → line_per_head
(actual ÷ N), every patch basis SNAPSHOT with a reason. **Nothing loads these files.** Adopting one = copying it into
presets_model.json as a new event type in a reviewed PR (then verify_presets.js covers it). presets_model.json and the
default simulator never change from this command (verify_snapshots.js checks it).

## 4. Monte Carlo benchmarks — scripts/benchmark_mc.js

    node scripts/benchmark_mc.js                        # grid on the working tree → benchmarks/baseline.json
    node scripts/benchmark_mc.js --compare origin/main  # ref in a temporary git worktree vs working tree → diff table
    node scripts/benchmark_mc.js --against-baseline     # working tree vs saved baseline.json
    #   --threshold 1 (percent) --draws 2000 --seed 20261214 --fail-on-flag --report reports/benchmark_diff --write

Grid: 4 event types × N {1,000, 5,000, 15,000, 40,000} × lineup {0%, 50%, 100%} = 48 cells, fixed seed. Each cell
stores P10/P50/P90 of revenue, expenses, net, break-even per head (expenses ÷ attendance per draw), P(profit) and
deterministic G3/K22/K47/K2. A shift is flagged when |Δ| > threshold% of max(|ref|, 5% of ref expenses P50)
(P(profit): > 5 × threshold percentage points). This is the check to run on every simulator PR.

## 5. Where snapshots come from

Muse AI reports land in Drive Folder B ("Festival Simulator AI") as subfolders named with the run date and the event
name. A reviewer (or the daily Drive routine) turns each report into data/snapshots/<id>.json with the report date in
source.muse_report_date and the folder name in source.muse_report_folder, opens a PR, and runs snapshot_eval.js.


## Benchmark replication loop (Excel intake, benchmark.v1)

Muse / Meta AI deliver one workbook per researched festival edition: Part 1 what the festival decided, Part 2 the same
decisions in simulator settings, Part 3 the actual results — every row tagged sourced / assumed / unknown.

| Path | What |
|---|---|
| intake/festival_benchmarks/festival_benchmark_template.xlsx | Blank template (regenerate: python3 scripts/build_benchmark_template.py --blank-only) |
| intake/festival_benchmarks/README_MUSE.md | Self-contained instructions for Muse / Meta |
| intake/festival_benchmarks/incoming/ | GitHub drop folder (YYYY_<slug>_benchmark.xlsx) — the daily test batch |
| intake/festival_benchmarks/results/ | Per-workbook .md/.json + summary.csv/.md/.json (deterministic, 2,000 draws, seed 42) |
| scripts/eval_benchmark_excel.py | Parse + validate + count sourced/assumed, run the real engine via scripts/benchmark_eval.js, score |
| scripts/lib/benchmark.js | Settings → engine options (same construction as snapshots.js configure) and metric mapping |
| scripts/verify_benchmark_intake.py | Template / validation / determinism / parity-with-snapshot_eval / no-contact-info checks |

Daily batch: python3 scripts/eval_benchmark_excel.py --emit-snapshots (new festivals also become data/snapshots/*.json;
existing snapshot files are never overwritten). Parity: for a festival that already has a snapshot, the evaluator re-scores
it with snapshot_eval's logic and records max |diff| of the engine numbers (must be 0).
