# CORE: Cloudflare simulation engine — concept

> **CORE CHANGE — needs review by 3rd brain before anything is built or merged.**
> This document is a design only. It changes where and how the engine runs (a new Worker, new storage, new
> scheduled jobs, a new contract for AI agents). Nothing here is deployed, and no code in `js/` is changed.
> Owner: Oscar Voigt / PatronJourney. Status: concept for review (PR "CORE: Cloudflare simulation engine (concept)").

## 0. Why

Today AI agents (the nightly routine, Muse/Meta AI research) read reports, turn them into snapshot.v1 files and then
run `scripts/snapshot_eval.js`, `scripts/benchmark_mc.js` and the `verify_*` scripts on a box. The AI reads long
outputs, copies numbers into sheets and briefs, and sometimes has to compute or re-type figures. That costs tokens
and leaves room for made-up or mistyped numbers.

Target: **the AI only plugs in inputs; Cloudflare runs every calculation and stores every result; the AI reads the
stored results and suggests what to change or add.** Numbers in reports, sheets and the brief always point back to
an engine run id.

Hard rule stays: the P&L must match the Master Budget exactly at N=7888 (G3 1,210,666.57, K2 168.0930). The
workbook wins over code.

## 1. What exists today (facts checked on main 8de7ec5)

| Piece | Where | Notes |
|---|---|---|
| Deterministic P&L | `js/budget_engine.js` (`BudgetEngine.compute`, `reconcileAtN0`) | classic script, attaches to `window`/`global` |
| Monte Carlo | `js/monte_carlo.js` (`MonteCarlo.run`, seeded mulberry32) | same loading style |
| Presets | `js/presets.js`, `presets_model.json` | 4 types: multiday_camping, city, homegrown, remote_city |
| Add-ons | `js/ticket_tiers.js`, `js/rfid_addon.js`, `js/safety_weather.js`, `js/sponsors_booths.js` | off = no change |
| Snapshot scoring | `scripts/snapshot_eval.js`, `scripts/lib/snapshots.js` | configures from known inputs only, scores present fields |
| Benchmark | `scripts/benchmark_mc.js`, `benchmarks/baseline.json` | 48 cells, fixed seed, 2,000 draws |
| Node loader | `scripts/lib/sim_node.js` | evaluates the browser files in a `vm` sandbox with `window = global = sandbox` |
| UI | Event's Worker, https://events-patronjourney.message-0ad.workers.dev/forecaster/ | serves the static simulator |
| D1 | `festival_calibration` (in Event's Worker) | calibration listing data |

The engine files have no DOM, no `fetch`, no Node APIs. They only need a global object. That makes them portable
to a Worker as they are (see the PoC, section 9).

Measured on the box: Node benchmark grid ≈ 8.7 s; local workerd ≈ 30–45 ms per 2,000-draw scenario and
≈ 360–420 ms per 20,000-draw scenario.

## 2. Architecture

```
                 Muse / Meta AI reports (Drive, Folder B)          nightly routine / PR check
                              |                                            |
                              v                                            v
   +-------------------+  snapshot.v1 JSON  +-----------------------------------------------+
   | AI agents         | -----------------> | forecaster-engine Worker (NEW, private API)     |
   | (inputs + reading |                    |  POST /api/simulate                             |
   |  results only)    | <----------------- |  POST /api/snapshot        (validate + store)   |
   +-------------------+  results + run_id  |  POST /api/snapshot/eval                        |
            ^                               |  POST /api/benchmark                            |
            | rows / links                  |  POST /api/sweep                                |
            |                               |  POST /api/fit          (suggested multipliers) |
   +-------------------+                    |  GET  /api/runs/:run_id                         |
   | Register sheet,   | <--- export -------|  GET  /api/segments                             |
   | Project Brief     |                    +----+-------------+-------------+----------------+
   +-------------------+                         |             |             |
                                            D1 (runs,     R2 (raw Muse   Cron Trigger ->
                                            snapshots,    reports, run   Workflow / Queue
                                            results,      outputs)       (nightly eval +
                                            baselines,                                   benchmark,
                                            suggestions)                                 chunked MC)
   Browser UI (/forecaster/) -- same js/*.js files, unchanged --> identical results
```

### 2.1 One engine, two runtimes

- The Worker bundles the **same** `js/*.js` files and model JSONs as the browser. No port, no rewrite.
- Build step copies them from the repo at build time (as the PoC does), so browser and Worker cannot drift.
- Shim: the engine attaches to `window`/`global`. Workers have no `global` unless `nodejs_compat` is on, so the
  bundle adds `globalThis.global = globalThis.global || globalThis;`. Alternative: change the IIFE footers to
  `globalThis`, which touches engine files and is itself a core change; the banner avoids that.
- The harness logic in `scripts/lib/sim_node.js` (`runScenario`, `band`, `sizeBand`) and `scripts/lib/snapshots.js`
  (`validate`, `configure`, `evaluate`) moves into a runtime-neutral module `engine/harness.js` used by both the
  Node scripts and the Worker. The Node scripts stay as the reference and CI check.
- Parity gate: a CI/PR check runs the 48-cell grid and all snapshots in Node and against the Worker build and
  requires equality within relative 1e-9 (see risk R2 on floating point).

### 2.2 Separate Worker or route on Event's Worker?

Recommendation: a **separate Worker** `forecaster-engine` owned by the forecaster repo, reached by agents directly
and optionally by Event's Worker through a **service binding** if the UI later wants server-side runs.
Reasons: the forecaster repo can version and roll back the engine on its own; Event's Worker keeps serving the UI
unchanged; secrets and rate limits for agents stay separate. Decision for Oscar / Event.

### 2.3 API (strict JSON, versioned)

All request bodies are validated against JSON Schema (snapshot.v1 already has `docs/snapshot.v1.schema.json`;
`js/schema_lite.js` is a zero-dependency validator that already runs in both browser and Worker). Unknown fields
are rejected, not ignored. Every response carries `run_id`, `engine_version` (hash of engine files + models +
harness), `input_sha256`, `created_at`, and `master_budget_check`.

| Endpoint | Input | Output |
|---|---|---|
| `GET /api/health` | — | engine_version, schema versions, Master Budget check |
| `POST /api/simulate` | `{options?, preset?: {event_type, lineup_status}, mc?: {draws<=20000, seed} \| false}` | deterministic P&L (G3, K2, K22, K24, K30, K47, departments), MC P10/P50/P90 bands, P(profit) |
| `POST /api/snapshot` | one snapshot.v1 (or a list) | validation result (errors/warnings), stored snapshot id + version; rejects contact-like text as today |
| `POST /api/snapshot/eval` | `{snapshot_ids? \| segment?, draws, seed, engine_version?}` | per-snapshot field errors, in-band flags; per-segment MAPE, median APE, P10–P90 coverage |
| `POST /api/benchmark` | `{draws=2000, seed=20261214, compare_to?: baseline_id \| engine_version}` | 48-cell grid, diff vs baseline, flagged shifts (same rule as `benchmark_mc.js`) |
| `POST /api/sweep` | `{base, params: {name: [values]}, mc}` | one row per combination (e.g. ticket price × N × talent tier), with run ids |
| `POST /api/fit` | `{segment, snapshot_ids?, candidates: [param names], bounds, objective}` | suggested multipliers per parameter with confidence interval, before/after scores, hold-out score (section 4) |
| `GET /api/runs/:run_id` | — | stored input + full output of that run (the audit trail) |
| `GET /api/segments` | — | latest accuracy per event type × size band, trend vs previous runs |

Long jobs (`/api/benchmark` with many draws, `/api/fit`, large sweeps) return `202 {job_id}` and the agent polls
`GET /api/jobs/:job_id`, or the result is written to D1 and picked up by the nightly routine.

### 2.4 Storage

**D1** (new database `forecaster_engine`, or new tables next to `festival_calibration` — decision for review):

| Table | Key columns |
|---|---|
| `engine_versions` | engine_version, git sha, created_at, notes |
| `snapshots` | snapshot_id, version, json, event_type, size_band, muse_grade, source_r2_key, status (active/superseded) |
| `runs` | run_id, kind (simulate/eval/benchmark/sweep/fit), engine_version, input_json, input_sha256, caller, status, started_at, finished_at, cpu_ms |
| `run_results` | run_id, key (snapshot/cell/field), metric, value, p10, p50, p90, in_band |
| `baselines` | baseline_id, engine_version, grid_json, created_at, approved_by |
| `suggestions` | suggestion_id, run_id, segment, param, current, suggested, ci_low, ci_high, confidence, status (proposed/accepted/rejected) |
| `jobs` | job_id, kind, chunks_total, chunks_done, status |

**R2** bucket `forecaster-reports`: raw Muse/Meta AI report files (PDF/MD/JSON) as received, plus full run outputs
that are too big for D1 rows (per-draw arrays are never stored by default; only bands). Keys like
`muse/<run-date>/<event>/report.*` mirror the Drive folders.

No contact data: snapshots are already validated against email/phone-like text; the master sheet with contacts
stays private and is not copied to D1/R2.

### 2.5 Scheduling

- **Cron Trigger** once a night, timed so results are ready before the nightly routine reads them (cron times are
  UTC; e.g. 01:00 UTC = 7 PM CT): starts a **Workflow** `nightly-calibration`.
- Workflow steps: (1) list snapshots changed since last run, (2) `snapshot/eval` per segment, (3) 48-cell
  `benchmark` vs current baseline, (4) `fit` per segment with enough snapshots, (5) write a run summary row that the
  nightly routine reads (Overview, Run log). Each step is retried independently.
- **Queues** for fan-out of chunks (one message per benchmark cell or per fit candidate batch), consumer writes
  partial results to D1. Queues need the Workers Paid plan.
- The PR benchmark check can call `/api/benchmark` with `compare_to` instead of running Node in a worktree; the
  Node scripts remain the fallback.

### 2.6 CPU time and chunking Monte Carlo

Limits (Cloudflare docs, checked 2026-12-16): Workers Paid CPU per HTTP request up to 5 min (default 30 s); Cron
Triggers, Queue consumers and Durable Object alarms up to 15 min wall time; memory 128 MB; bundle 64 MiB
uncompressed. Free plan: 10 ms CPU — not usable for Monte Carlo.

Measured locally in workerd: ~0.02 ms per draw (2,000 draws ≈ 40 ms, 20,000 ≈ 400 ms). So:

| Job | Draws | Estimated CPU |
|---|---|---|
| one `/api/simulate`, 2,000 draws | 2,000 | < 0.1 s |
| one `/api/simulate`, 20,000 draws | 20,000 | < 0.5 s |
| benchmark, 48 cells × 2,000 | 96,000 | ≈ 2–4 s (fits one request at default 30 s) |
| snapshot eval, 50 snapshots × 2,000 | 100,000 | ≈ 2–5 s |
| fit, 200 candidates × 20 snapshots × 2,000 | 8,000,000 | ≈ 3–4 min → chunk |

Chunking rule: split by **cell / snapshot / candidate**, not by draws inside one MC run, so each chunk is a
complete seeded run and results stay reproducible. If one scenario ever needs more draws than fit in a request,
split draws by seed offset (`seed + chunk * 1_000_003`), store per-chunk samples' summaries (sorted samples or
t-digest) and merge percentiles. Keep the default 2,000 draws / fixed seeds so baselines stay comparable.

### 2.7 Auth for agent calls

- The API is private. Agents send `Authorization: Bearer <token>`; tokens are **Worker secrets**
  (`wrangler secret put`), one per agent (nightly routine, Muse importer, PR check) so each can be revoked.
  Tokens are never written in chat, docs, the repo or sheets.
- Read-only tokens for `GET` endpoints; write tokens for `POST /api/snapshot`. No endpoint lets an agent change
  presets, baselines or engine code: `/api/fit` only writes **suggestions**.
- Optional: Cloudflare Access service tokens in front of the Worker.
- Rate limits per token; request size limit (e.g. 256 KB).
- The public UI keeps running fully in the browser; it does not need the private API.

## 3. Agent contract

1. **AI writes inputs, never numbers.** Agents may create snapshot.v1 JSON from reports (values copied from the
   source, with `confidence` and `source`), and choose scenarios. They never compute, adjust or round results.
2. **Strict JSON in and out.** Schemas are published at `GET /api/schema/{name}`. Invalid input → `400` with a list
   of field errors; the agent fixes the input, it does not guess output.
3. **Every number is traceable.** Every result has a `run_id`. Sheets, the brief, PR comments and chat summaries
   quote `run_id` next to numbers (e.g. "MAPE 85.5% [run eval_2026-12-17_ab12]"). Any number without a run id is
   treated as unverified.
4. **Compact answers.** Default responses return summaries (per segment), not per-draw data, to save tokens.
   `?detail=full` is opt-in.
5. **Suggestions are labelled.** `/api/fit` output is `status: proposed`; adopting it into presets is a normal
   template/formula PR that still follows the approval rules.
6. **Reports quote engine text.** The nightly routine copies the engine's summary fields into the Run log instead
   of recomputing them.

Example:

```json
POST /api/snapshot/eval
{"snapshot_ids": ["bonnaroo-2025", "lovers-friends-2024"], "draws": 2000, "seed": 42}

200 OK
{
  "run_id": "eval_2026-12-17T03:00Z_ab12",
  "engine_version": "4a412ed378d2778a",
  "input_sha256": "…",
  "master_budget_check": {"pass": true, "G3": 1210666.57164, "K2": 168.0929563894523},
  "segments": [ {"segment": "<event type × size band>", "snapshots": "<n>", "fields": "<n>",
                 "mape": "<engine>", "median_ape": "<engine>", "in_band_share": "<engine>"} ],
  "snapshots": [ {"id": "bonnaroo-2025", "scores": ["<per field, from engine>"]} ]
}
```
(Angle brackets mark fields the engine fills; this example shows the shape only.)

## 4. Optimization loop (computed in the Worker)

Goal: suggest parameter changes per **segment** (event type × size band, optionally talent tier) that make the
simulator match real snapshots, without touching the Master Budget default at N=7888.

1. **Parameters.** A small, named set of multipliers applied on top of presets, e.g. per-department cost
   multipliers (talent, production, marketing, staff, site, misc, pre_production), ancillary revenue per head,
   ticket blended-price uplift, MC band width (σ) per department. Each has bounds (e.g. 0.5–40×) and the default
   1.0 reproduces today's engine exactly.
2. **Objective.** Weighted error over scored fields: median absolute percentage error + penalty for P10–P90
   coverage away from 80% + regularization toward 1.0 (prefer small changes). Weights by snapshot confidence and
   Muse grade (grade D snapshots count less).
3. **Search.** Start with coordinate / grid search over multipliers (robust, deterministic), then refine with
   bounded derivative-free optimization (e.g. Nelder–Mead) — all seeded, so the same inputs give the same answer.
   Deterministic scoring needs no Monte Carlo; band width fitting uses fixed-seed MC.
4. **Validation.** Leave-one-out or time split when a segment has ≥ 4 snapshots; report hold-out error. With 1–3
   snapshots (today: all 50k+, all grade D) the result is marked **low confidence** and only reported, not proposed
   for adoption.
5. **Output.** `suggestions` rows: parameter, current, suggested, confidence interval (bootstrap over snapshots),
   before/after MAPE and coverage, run_id. The AI reads them and writes the plain-language recommendation.
6. **Adoption.** Accepted suggestions become a preset/template PR (approved category) — never an automatic write to
   `presets_model.json`. Changing the fitting method itself is a core change.

## 5. Rollout phases

| Phase | Scope | Exit check |
|---|---|---|
| 0 | This concept + local PoC (done in this PR) | PoC returns exact 7888 numbers |
| 1 | `forecaster-engine` Worker with `/api/simulate`, `/api/reconcile`, `/api/health`; parity test Node vs Worker in CI; deploy to a **staging** name only after review | 7888 exact; 48-cell grid within 1e-9 |
| 2 | D1 tables, R2 reports, `/api/snapshot`, `/api/snapshot/eval`, `/api/runs/:id`; import existing snapshots | eval output equals `snapshot_eval.js` |
| 3 | `/api/benchmark`, baselines, `/api/sweep`; PR check calls the API | benchmark diff equals `benchmark_mc.js --compare` |
| 4 | Cron + Workflow nightly eval/benchmark; routine reads D1 summaries | nightly routine runs with fewer tokens, same numbers |
| 5 | `/api/fit` suggestions + Register "suggestions" tab | suggestions reviewed by Oscar before any preset change |
| 6 | Optional: UI uses server runs for heavy sweeps; public endpoints stay read-only and rate-limited | — |

## 6. Cost estimate (Cloudflare pricing pages, checked 2026-12-16)

| Service | Included (Workers Paid) | Our expected use | Cost |
|---|---|---|---|
| Workers Paid plan | $5 / month minimum per account (likely already paid: Event's Worker runs there) | — | $0 extra if already on Paid |
| Worker requests | 10 M / month, then $0.30 / M | < 50k / month (agents + nightly chunks) | $0 |
| Worker CPU | 30 M CPU-ms / month, then $0.02 / M | nightly ≈ 10 s; even 1,000 fits × 4 min ≈ 240,000 s ≈ 240 M CPU-ms → worst case ≈ $4 | ≈ $0 normally |
| D1 | 25 B rows read, 50 M rows written / month, 5 GB | thousands of rows per night | $0 |
| R2 | 10 GB-month, 1 M Class A, 10 M Class B / month free; then $0.015–0.0185 / GB-month | reports are MBs | $0 |
| Queues | 1 M operations / month, then $0.40 / M | a few thousand / month | $0 |
| Workflows | 500k steps / month, then $0.80 / 100k; compute billed as Workers | ~5 steps × 30 nights | $0 |

**Expected: $0 extra per month on top of the Workers Paid plan; a few dollars at most under heavy fitting.**
Set a Workers spending limit as a guard. Free plan is not suitable (10 ms CPU).

## 7. Risks

| # | Risk | Mitigation |
|---|---|---|
| R1 | Engine drift between browser, Node and Worker | build copies originals; parity gate in CI; engine_version hash in every response |
| R2 | Floating point: Node and workerd use different V8 builds; `Math.log`/`Math.exp` can differ by 1 ulp. PoC: 9 of 48 grid cells differ in the last bits (max relative 7.3e-16); deterministic 7888 values identical | compare with relative tolerance 1e-9; round displayed money to cents; reconcile check uses the engine's own tolerance |
| R3 | `global` missing in Workers | banner shim (PoC verified) |
| R4 | CPU limits on big fits | chunk by candidate/cell via Queues/Workflows; raise `limits.cpu_ms` if needed |
| R5 | Agents bypass the API and compute themselves | contract rule + run_id required next to numbers; review spots numbers without run ids |
| R6 | Bad snapshots (grade D, estimates) drive fitting | confidence weights, minimum snapshot count, hold-out, suggestions never auto-applied |
| R7 | Private data leaks into D1/R2 or public pages | snapshot validator rejects contacts; no master-sheet contacts copied; private API |
| R8 | Token leakage | secrets only, per-agent tokens, rotation |
| R9 | Ownership overlap with Event's Worker | decide separate Worker vs routes with Event; service binding if needed |
| R10 | Cost surprises | spending limit, compact outputs, caps on draws and candidates |
| R11 | Overfitting to 50k+ only | segment suggestions only where data exists; other segments unchanged |

## 8. Optimization / calculation tools (suggestions only — nothing installed)

| Tool | What it would do here | Fit | License | Runs in a Worker? |
|---|---|---|---|---|
| **None (plain JS, seeded grid/coordinate search)** | fitting multipliers, scoring, percentiles | Best: small parameter count, fully deterministic, no dependency | — | Yes |
| **ml-levenberg-marquardt** 5.1.0 | non-linear least squares curve fitting (e.g. cost vs N curves) | Good for smooth curves; needs numeric residuals | MIT | Yes (pure JS) |
| **fmin** 0.0.4 | Nelder–Mead, conjugate gradient, gradient descent | Good for bounded derivative-free refinement | BSD-3-Clause | Yes (pure JS) |
| **simple-statistics** 8.0.0 | quantiles, regression, bootstrap helpers, distributions | Good for confidence intervals and summary stats | ISC | Yes |
| **stdlib** (`@stdlib/...`) | stats, distributions, RNG, optimization building blocks | Solid, modular; pick single packages to keep bundle small | Apache-2.0 (some BSL-1.0) | Yes |
| **ml-matrix** 6.15.1 | linear algebra if fitting becomes multivariate regression | Only if needed | MIT | Yes |
| **HiGHS via `highs`** 1.16.0 (WASM) | linear / mixed-integer programming (e.g. budget allocation under constraints) | Later, for "what budget mix meets a profit target" tools | MIT | Yes, precompiled WASM module |
| **javascript-lp-solver** 1.2.0 | small LP/MIP in pure JS | Simpler than HiGHS for tiny models | Unlicense | Yes |
| **glpk.js** 5.0.0 | LP/MIP | Avoid: GPL-3.0 | GPL-3.0 | Yes (WASM) |
| **@cfworker/json-schema** 4.1.8 | strict request validation (2020-12) | Good; or keep `js/schema_lite.js` (zero dependency) | MIT | Yes (built for Workers) |
| **ajv** 8.20.0 | JSON Schema validation | Compiles validators with `new Function`, which Workers disallow at runtime → needs precompiled standalone validators | MIT | Only precompiled |
| **zod** 4.6.7 | schema validation in TS | Fine if the Worker is written in TS | MIT | Yes |
| **decimal.js** 10.6.0 | decimal arithmetic | Not needed: workbook math is IEEE doubles; changing arithmetic would break exact parity | MIT | Yes |
| **Python Workers** (Pyodide-based) | run scipy/numpy fitting | Possible, but adds a second runtime and parity risk; engine is JS | MPL-2.0 (Pyodide) | Yes (`python_workers` flag) |
| **Cloudflare Containers** | heavy batch jobs | Overkill at this scale | — | Separate compute |
| **Workers AI** | read Muse reports, extract snapshot fields, write plain-language summaries | Text only — **never** for computing numbers | — | Yes |

Top recommendations: keep math in plain seeded JS; add **simple-statistics** for confidence intervals and
**fmin** (or ml-levenberg-marquardt) only if grid search is too slow; **@cfworker/json-schema** or the existing
`schema_lite.js` for validation; Workers AI at most for turning report text into snapshot drafts that are then
validated.

## 9. Proof of concept

`poc/cloudflare-engine/` — local `wrangler dev` only, not deployed. It bundles the unchanged engine files and
exposes `/api/health`, `/api/reconcile`, `/api/simulate`. Result on main 8de7ec5: reconcile PASS, N=7888
G3 = 1,210,666.57164 and K2 = 168.0929563894523 (same as Node); plain scenarios bit-identical to Node; 48-cell grid
within 7.3e-16 relative. Details in its README.

## 10. Decisions needed

1. 3rd brain review of this core change (go / no-go for phase 1).
2. Separate `forecaster-engine` Worker vs routes on Event's Worker; new D1 database vs tables beside `festival_calibration`.
3. Which agents get tokens (nightly routine, Muse importer, PR check), created as Worker secrets by Oscar.
4. Whether the nightly Cloudflare job replaces the box scripts or runs next to them during transition.
