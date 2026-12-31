# CORE: Simulations engine on Cloudflare (`pjrny-simulations`) — concept, revision 2

> **CORE CHANGE — needs re-review by 3rd brain before anything is built or merged.**
> This document is a design only. It changes where and how the engine runs (a new Worker, its own D1 database, new
> scheduled jobs, a new contract for AI agents). Nothing here is deployed, and no code in `js/` is changed.
> Owner: Oscar Voigt / PatronJourney. Status: PR #14, revision 2 (Dec 16, 2026) — all six review fixes applied and
> Oscar's decisions folded in; awaiting 3rd brain re-review. Do not merge, do not deploy.

## 0. Why

Today AI agents (the nightly routine, Muse/Meta AI research) read reports, turn them into snapshot.v1 files and then
run `scripts/snapshot_eval.js`, `scripts/benchmark_mc.js` and the `verify_*` scripts on a box. The AI reads long
outputs, copies numbers into sheets and briefs, and sometimes has to compute or re-type figures. That costs tokens
and leaves room for made-up or mistyped numbers.

Target: **the AI only plugs in inputs; Cloudflare runs every calculation and stores every result; the AI reads the
stored results and suggests what to change or add.** Numbers in reports, sheets and the brief always point back to
an engine `run_id`.

Hard rule stays: the P&L must match the Master Budget exactly at N=7888 (G3 1,210,666.57, K2 168.0930). The
workbook wins over code.

### 0.1 Revision 2 — review fixes and Oscar's decisions (Dec 16, 2026)

| # | Review fix (approved by Oscar) | Where |
|---|---|---|
| 1 | Monte Carlo draws capped at **20,000 per request** (400 if < 1, > 20,000 or not an integer); request body limit **64 KB** (65,536 bytes; 413, checked on `Content-Length` **and** on bytes actually read) | 2.3, PoC `src/lib/http.js`, `src/lib/validate.js` |
| 2 | **Bearer auth** on every `/v1/*` route (constant-time compare against the `SIM_TOKENS_JSON` Worker secret; 401/403 by scope); **strict schema validation** (unknown fields, wrong types, NaN/Infinity, out-of-range → 400 with field errors); unexpected errors → generic `500 {"error":"internal_error"}` with no internals | 2.3, 2.7, PoC `src/lib/auth.js`, `src/worker.js` |
| 3 | `break_even_per_head` P10/P50/P90 band added (same formula as `scripts/lib/sim_node.js`: per draw `opexAdj / N`) | 2.3.3, PoC response `monte_carlo.bands.break_even_per_head` + `definitions` |
| 4 | **One run id scheme**: `run_id = "sim_" + crypto.randomUUID()` (unique per run) with `input_sha256` (canonical input) and `engine_version` as separate fields/columns | 2.3.2, 2.4, `schema/simulations_db.sql`, PoC |
| 5 | Tighter fitting bounds: search [0.5, 2.0]; **auto-apply only within [0.75, 1.35]**; anything outside is `pending_review` and never auto-applied | 4.1 |
| 6 | "Spending limit" replaced by Cloudflare **billing alerts** + in-Worker caps; PR #14 added to the Project Brief's core-change review table | 6, 7 |

Oscar's decisions (relayed by 3rd brain, Dec 16, 7:41 PM CT):

- **Separate Worker with its own storage**, named and structured as a general **Simulations** platform so the
  Political-Economic Simulator can use it later: Worker `pjrny-simulations` (repo/service name `simulations-engine`),
  D1 database `simulations_db` (new, separate from `festival_calibration`), routes `/v1/festival/*` now and the
  reserved namespace `/v1/polecon/*`, a `sim_domain` column in every table.
- **Results still feed back into the festival simulator** for the daily optimization (section 4.3).
- **Ease in slowly**: small draw counts and a few runs a day within Cloudflare's daily caps, running **alongside** the
  nightly box scripts instead of replacing them (section 5).
- **Bayesian Monte Carlo** is fine, aiming for about 90% accuracy, with every invented/assumed input clearly flagged
  `assumed` vs `sourced` (section 4.2).
- **OpenRouter is out of scope.** It was mentioned as an idea only; nothing in this design calls OpenRouter or any
  external LLM router. Adding it needs Oscar's separate, explicit approval. (Workers AI stays text-only, section 8.)
- Calibration cadence: **nightly** (one Cron run per night), not weekly.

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
| D1 | `festival_calibration` (in Event's Worker) | calibration listing data — stays where it is; the engine gets its own `simulations_db` |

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
   | AI agents         | -----------------> | pjrny-simulations Worker (NEW, private API)     |
   | (inputs + reading |  Bearer token      |  sim_domain = festival:                         |
   |  results only)    | <----------------- |   POST /v1/festival/reconcile                   |
   +-------------------+  results + run_id  |   POST /v1/festival/simulate                    |
            ^                               |   POST /v1/festival/snapshot   (validate+store) |
            | rows / links                  |   POST /v1/festival/snapshot/eval               |
            |                               |   POST /v1/festival/benchmark | sweep | fit     |
   +-------------------+                    |   GET  /v1/festival/runs/:run_id | segments     |
   | Register sheet,   | <--- export -------|  sim_domain = polecon (reserved):               |
   | Project Brief     |                    |   /v1/polecon/*  -> 501 until built             |
   +-------------------+                    +----+-------------+-------------+----------------+
            |                                    |             |             |
            v                               D1 simulations_db  R2 simulations-  Cron Trigger ->
   festival simulator presets/templates     (runs, results,    reports         Workflow / Queue
   (daily optimization PRs, section 4.3)    snapshots, ...,    (raw reports,   (nightly eval +
                                            sim_domain col)    big outputs)    benchmark, fit)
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

### 2.2 Separate Worker — decided

**Decided by Oscar (Dec 16): a separate Worker with its own storage**, built as a general Simulations platform:

| Item | Name |
|---|---|
| Worker (Cloudflare script) | `pjrny-simulations` (PoC: `pjrny-simulations-poc`, local only) |
| Service / code name | `simulations-engine` (today in `poc/cloudflare-engine/`; moves to its own folder or repo in phase 1) |
| D1 database | `simulations_db` — new, separate from `festival_calibration` (which stays in Event's Worker, unchanged) |
| R2 bucket | `simulations-reports` (keys prefixed by sim_domain: `festival/muse/<date>/<event>/…`) |
| Domains | `festival` (now, `/v1/festival/*`), `polecon` (reserved, `/v1/polecon/*`, Political-Economic Simulator) |

Event's Worker keeps serving the UI unchanged; it may call the engine later through a **service binding**.
Each domain bundles its own engine files; shared code (auth, validation, limits, run ids, D1 access) lives in
`src/lib/`. Every D1 row carries `sim_domain`, and token scopes are per domain, so polecon can never read or
write festival rows by accident.

### 2.3 API (strict JSON, versioned)

#### 2.3.1 Routes

| Route | Scope | Input | Output |
|---|---|---|---|
| `GET /health` | none | — | `{ "ok": true }` only (no version or internals) |
| `POST /v1/festival/reconcile` | `festival:read` | empty or `{}` | Master Budget check at N=7888: pass, G3, K2 (model + sheet), all checks |
| `POST /v1/festival/simulate` | `festival:write` | `{options?, preset?: {event_type, lineup_status?}, mc?: {draws?: 1..20000, seed?: 0..2^32-1, preset?: conservative\|base\|aggressive} \| false}` | deterministic P&L (G3, K2, K22, K24, K30, K47, departments), MC net P10/P50/P90, P(profit), bands for revenue, expenses, net, ticket revenue and **break_even_per_head**, Master Budget check |
| `POST /v1/festival/snapshot` | `festival:write` | one snapshot.v1 / decisions snapshot | validation result, stored snapshot id + version; rejects contact-like text |
| `POST /v1/festival/snapshot/eval` | `festival:write` | `{snapshot_ids? \| segment?, draws, seed}` | per-snapshot field errors and in-band flags; per-segment MAPE, median APE, P10–P90 coverage |
| `POST /v1/festival/benchmark` | `festival:write` | `{draws=2000, seed=20261214, compare_to?}` | 48-cell grid, diff vs baseline (same rule as `benchmark_mc.js`) |
| `POST /v1/festival/sweep` | `festival:write` | `{base, params: {name: [values]}, mc}` (≤ 200 combinations) | one row per combination, each with its own run_id |
| `POST /v1/festival/fit` | `festival:write` | `{segment, snapshot_ids?, candidates, objective}` | suggestions with CI, before/after and hold-out scores, status per 4.1 |
| `GET /v1/festival/runs/:run_id` | `festival:read` | — | stored input + output (audit trail) |
| `GET /v1/festival/segments` | `festival:read` | — | latest accuracy per event type × size band, trend |
| `/v1/polecon/*` | `polecon:read` / `polecon:write` | reserved | `501 not_implemented` until the Political-Economic Simulator is built |

Phase 1 ships only `/health`, `/reconcile` and `/simulate` (all three exist in the PoC). Long jobs return
`202 {job_id}` and are polled at `GET /v1/festival/jobs/:job_id`, or written to D1 for the nightly routine.

**Limits and errors (enforced in the PoC):**

| Check | Rule | Status |
|---|---|---|
| Auth | `Authorization: Bearer <token>` required on every `/v1/*` route; missing/invalid → | `401 {"error":"unauthorized"}` |
| Scope | token lacks the route's scope → | `403 {"error":"forbidden","required_scope":…}` |
| Body size | `Content-Length` > 65,536, **or** more than 65,536 bytes actually read (chunked bodies) → | `413 {"error":"payload_too_large","limit_bytes":65536}` |
| JSON | not valid JSON / not UTF-8 (`NaN` literals are invalid JSON) → | `400 {"error":"invalid_json"}` |
| Schema | unknown field at any declared level, wrong type, non-finite number (e.g. `1e999` → Infinity), out of range, bad enum → | `400 {"error":"validation_failed","details":["$.mc.draws: out of range [1, 20000]", …]}` |
| Draws | integer 1..20,000 per request (default 2,000) | 400 otherwise |
| Method / path | wrong method → 405, unknown path → 404 | |
| Anything unexpected | caught by one wrapper, logged server-side only | `500 {"error":"internal_error"}` — no message, no stack |

Validation is zero-dependency (`src/lib/validate.js`): every declared option has a type and range (e.g. `N`
integer 1..1,000,000, rates 0..1, `marketingPct` 0..100). Engine add-on blocks (`rfid`, `safetyWeather`, `safety_weather`, `sponsorsBooths`, `sponsors_booths`,
`ticketBuild`, `wizard`, `ancillaryOverrides`, `preset` patch) use per-field schemas (`src/lib/addons.js`) with the
same strict validation: unknown fields, wrong types, negative or out-of-range numbers, and non-finite numbers → 400,
even when the add-on is disabled. Values are not coerced. Supplying both aliases of one add-on is rejected.
`cancellation_reserve_pct` is a percentage (0..100); adoption rates must be fractions (0..1). The current engine has
no RFID adoption input, so that field is rejected as unknown (with an additional error if it is not a valid fraction).
`ticketBuild` is an array of rows with `price` and `qty` (or `{}` for none). JSON size limits still apply
(depth ≤ 6, ≤ 200 keys, ≤ 500 array items, strings ≤ 200 chars, forbidden `__proto__`).
RFID, sponsor and booth counts, quantity overrides and peak occupancy must be whole numbers. Ticket `qty` and
`max` may be fractional because the Master Budget's expected ticket counts are N × the camping share; the
`cancellation_reserve` quantity is a multiplier and may also be fractional. Ticket `qty` cannot exceed `max`, and when
both sales dates are present `sales_end` must be after `sales_start`. `wizard.marketingPct` must be 5..40, matching
the engine. The core `options.marketingPct` retains its 0..100 range for compatibility; the engine clamps it to 5..40
and the response warns when that happens. Sending both `$.preset` and `$.options.preset` → 400.
Every simulate response includes a top-level `warnings` array naming accepted fields that have no effect or are
overridden; the engine's own warnings remain in `deterministic.warnings`.
Run `node scripts/verify_cloudflare_validation.js`, which builds the PoC and runs the checks.

#### 2.3.2 Run id scheme (one scheme everywhere)

- `run_id` = `"sim_" + crypto.randomUUID()` — unique per request, also for identical inputs. Used in D1
  (`runs.run_id`), responses, sheets, the brief and PR comments.
- `input_sha256` = SHA-256 (hex, 64 chars) of the **canonical JSON** of the normalized input: defaults filled in
  (e.g. draws 2,000, seed 42, MC preset `base`, lineup `zero`), object keys sorted recursively, no whitespace.
  Reordering keys gives the same hash (PoC verified).
- `engine_version` = first 16 hex of SHA-256 over the bundled engine files + model JSONs (build time).
- Same `input_sha256` + same `engine_version` ⇒ same numbers (seeded MC), so a cache lookup is a D1 query on
  `(sim_domain, input_sha256, engine_version)`, but every run still gets its own `run_id`.
- Every response also carries `sim_domain`, `kind`, `created_at`, `caller` (bot name from the token map) and
  `master_budget_check` (simulate).

#### 2.3.3 break_even_per_head band

Per Monte Carlo draw `i`: `break_even_per_head_i = opexAdj_i / N_i` (adjusted operating expenses of that draw ÷
attendance of that draw; draws with `N_i ≤ 0` are excluded). P10/P50/P90 use linear interpolation on the sorted
values, `idx = (n−1)·q` — the exact definition in `scripts/lib/sim_node.js` `runScenario`, which
`benchmark_mc.js` reports. The response includes these formulas under `monte_carlo.definitions`. PoC check at
N=7888, 2,000 draws, seed 42: P10 140.8029, P50 157.8400, P90 178.6578 — identical to Node.

### 2.4 Storage — D1 `simulations_db` (decided: new database)

Full DDL: `poc/cloudflare-engine/schema/simulations_db.sql` (design only; checked with SQLite, not created in
Cloudflare). Every table has `sim_domain` (`festival` | `polecon`).

| Table | Key columns |
|---|---|
| `engine_versions` | sim_domain, engine_version, git_sha, created_at, notes |
| `runs` | **run_id** (`sim_<uuid>`, PK), sim_domain, kind, **engine_version**, **input_sha256** (64 hex), input_json, caller, draws (1..20000), seed, status, created_at, finished_at, cpu_ms; index on (sim_domain, input_sha256, engine_version) |
| `run_results` | run_id, sim_domain, key, metric (incl. `break_even_per_head`), value, p10, p50, p90, in_band |
| `snapshots` | snapshot_id, version, sim_domain, json (inputs tagged sourced/assumed), event_type, size_band, muse_grade, assumed_share, status |
| `baselines` | baseline_id, sim_domain, engine_version, grid_json, approved_by |
| `suggestions` | suggestion_id, run_id, sim_domain, segment, param, current, suggested, ci_low, ci_high, confidence, status (proposed / auto_applicable / pending_review / accepted / rejected) |
| `jobs` | job_id, sim_domain, kind, chunks_total, chunks_done, status |
| `usage_daily` | day, caller, sim_domain, runs, draws — for the per-bot daily caps |

**R2** bucket `simulations-reports`: raw Muse/Meta AI report files as received, plus run outputs too big for D1 rows
(per-draw arrays are never stored by default; only bands). No contact data: the master sheet with contacts stays
private and is not copied to D1/R2; snapshots are validated against email/phone-like text.

### 2.5 Scheduling — nightly

- **Cron Trigger once a night** (calibration is nightly, not weekly), timed so results are ready before the nightly
  routine reads them (cron times are UTC; e.g. 01:00 UTC = 7 PM CT): starts a **Workflow** `nightly-calibration`.
- Workflow steps: (1) list snapshots changed since last run, (2) `snapshot/eval` per segment, (3) 48-cell
  `benchmark` vs current baseline, (4) `fit` per segment with enough snapshots, (5) write a run summary row that the
  nightly routine reads (Overview, Run log). Each step is retried independently.
- **Queues** for fan-out of chunks (one message per cell or fit batch). Queues need the Workers Paid plan.
- During the ease-in (section 5) the Cron job runs **next to** the box scripts; both results are compared each night.

### 2.6 CPU time and chunking Monte Carlo

Limits (Cloudflare docs, checked 2026-12-16): Workers Paid CPU per HTTP request up to 5 min (default 30 s); Cron
Triggers, Queue consumers and Durable Object alarms up to 15 min wall time; memory 128 MB; bundle 64 MiB
uncompressed. Free plan: 10 ms CPU — not usable for Monte Carlo.

Measured locally in workerd: ~0.02 ms per draw (2,000 draws ≈ 40 ms, 20,000 ≈ 400 ms). So:

| Job | Draws | Estimated CPU |
|---|---|---|
| one `/v1/festival/simulate`, 2,000 draws | 2,000 | < 0.1 s |
| one `/v1/festival/simulate`, 20,000 draws | 20,000 | < 0.5 s |
| benchmark, 48 cells × 2,000 | 96,000 | ≈ 2–4 s (fits one request at default 30 s) |
| snapshot eval, 50 snapshots × 2,000 | 100,000 | ≈ 2–5 s |
| fit, 200 candidates × 20 snapshots × 2,000 | 8,000,000 | ≈ 3–4 min → chunk |

Chunking rule: split by **cell / snapshot / candidate**, not by draws inside one MC run, so each chunk is a
complete seeded run and results stay reproducible. If one scenario ever needs more draws than fit in a request,
split draws by seed offset (`seed + chunk * 1_000_003`), store per-chunk samples' summaries (sorted samples or
t-digest) and merge percentiles. Keep the default 2,000 draws / fixed seeds so baselines stay comparable. Hard cap per request: 20,000 draws (400 above).

### 2.7 Auth for agent calls

- Private API. Every `/v1/*` call needs `Authorization: Bearer <token>`. Tokens are held in one Worker secret,
  `SIM_TOKENS_JSON` = `{"<token>": {"bot": "<name>", "scopes": ["festival:read", …]}}`, set by Oscar with
  `wrangler secret put`. Never in chat, docs, the repo or sheets. Local testing uses a gitignored `.dev.vars`
  (template: `poc/cloudflare-engine/.dev.vars.example`, placeholders only).
- Comparison is constant-time: the presented token and every configured token are hashed to SHA-256 digests and
  compared with an XOR accumulator over all entries (no early exit). Tokens shorter than 24 characters, placeholder or dummy tokens, and a
  malformed secret are ignored (fail closed → 401).
- Scopes: `festival:read` (reconcile, runs, segments), `festival:write` (simulate, snapshot, eval, benchmark,
  sweep, fit — anything that creates a run), `polecon:read`, `polecon:write`. No scope lets a bot change presets,
  baselines or engine code; `fit` only writes suggestions.
- Per-bot daily caps (phase 2, `usage_daily`): runs/day and draws/day; ease-in defaults in section 5. Optional:
  Cloudflare Rate Limiting binding per token, Cloudflare Access service tokens in front of the Worker.
- The public UI keeps running fully in the browser; it does not need the private API.

**Token holders (Oscar creates the secrets himself):**

| Bot | Scopes | Why |
|---|---|---|
| Festival Forecaster Builder | `festival:read`, `festival:write` | runs nightly eval/benchmark/simulate and writes the Run log |
| Political-Economic Simulator | `polecon:*` later | only when that domain is built |

No other bot or service holds a key.

## 3. Agent contract

1. **AI writes inputs, never numbers.** Agents may create snapshot.v1 JSON from reports (values copied from the
   source, with `confidence` and `source`), and choose scenarios. They never compute, adjust or round results.
2. **Strict JSON in and out.** Schemas are published at `GET /v1/{sim_domain}/schema/{name}`. Invalid input → `400` with a list
   of field errors; the agent fixes the input, it does not guess output.
3. **Every number is traceable.** Every result has a `run_id`. Sheets, the brief, PR comments and chat summaries
   quote `run_id` next to numbers (e.g. "MAPE 85.5% [run sim_7f3c…]"). Any number without a run id is
   treated as unverified.
4. **Compact answers.** Default responses return summaries (per segment), not per-draw data, to save tokens.
   `?detail=full` is opt-in.
5. **Suggestions are labelled.** `/v1/festival/fit` output is `status: proposed`, then `auto_applicable` or
   `pending_review` by the bounds rule in section 4; adopting it into presets is a normal template/formula PR.
6. **Reports quote engine text.** The nightly routine copies the engine's summary fields into the Run log instead
   of recomputing them.

Example:

```json
POST /v1/festival/snapshot/eval
{"snapshot_ids": ["bonnaroo-2025", "lovers-friends-2024"], "draws": 2000, "seed": 42}

200 OK
{
  "run_id": "sim_<uuid>",
  "sim_domain": "festival",
  "engine_version": "4a412ed378d2778a",
  "input_sha256": "<64 hex chars>",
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
   ticket blended-price uplift, MC band width (σ) per department. Search bounds are **[0.5, 2.0]**; the default
   1.0 reproduces today's engine exactly (see 4.1 for what may be auto-applied).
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
6. **Adoption.** Accepted suggestions become a preset/template PR — never a direct write to `presets_model.json`
   from the Worker. Changing the fitting method or the bounds below is itself a core change.

### 4.1 Fitted multiplier bounds (tightened)

| Band | Rule |
|---|---|
| Search bounds | every multiplier searched within **[0.5, 2.0]** (default 1.0 = today's engine) |
| Auto-apply band | suggested value within **[0.75, 1.35]** **and** segment has ≥ 4 snapshots, hold-out error improves, CI excludes 1.0, confidence ≠ low → status `auto_applicable`: may go into a template/formula PR under Oscar's standing approval for simple optimizations |
| Outside the band (far from 1.0) | below 0.75 or above 1.35 → status `pending_review`; **never auto-applied**; listed for 3rd brain / Oscar review in the brief's core-change table |
| Low confidence | any value, but < 4 snapshots or grade-D-only data → `proposed` (report only) |

The Worker never writes `presets_model.json` itself. Changing these bands is a core change.

### 4.2 Bayesian Monte Carlo path (~90% accuracy target)

- Each parameter gets a **prior** centred on today's engine (multiplier 1.0, prior width from the current MC σ).
- Each snapshot field is a likelihood term weighted by confidence and Muse grade; the posterior is sampled with
  seeded importance sampling / simple MCMC in plain JS (no new dependency needed at first), chunked via Queues.
- Output: posterior P10/P50/P90 per multiplier and per forecast metric; **accuracy target ≈ 90%** = share of
  held-out actuals that fall inside the P10–P90 band and median absolute error ≤ 10% on fully sourced cases.
- **Every input is tagged `sourced` or `assumed`** (snapshot field `input_status`; D1 `snapshots.assumed_share`).
  Assumed values get wider priors, are listed in every result, and accuracy is reported separately for
  all-sourced vs partly-assumed cases. Invented numbers are never presented as facts.

### 4.3 Feedback into the festival simulator (daily optimization)

Results flow back every day: nightly run → D1 `run_results` / `suggestions` → the nightly routine reads the summary
(Overview, Run log, Register) → `auto_applicable` suggestions become preset/template PRs on the forecaster repo →
the browser simulator ships them after the normal checks (reconcile 7888, 9 `verify_*`, 48-cell benchmark).
`pending_review` items wait for 3rd brain / Oscar. The browser simulator and the Worker use the same `js/*.js`, so
an adopted change shows up in both.

### 4.4 Out of scope

**OpenRouter** (or any external LLM router) is not part of this design and will not be added without Oscar's
separate, explicit approval. LLMs never compute numbers here.

## 5. Rollout phases — ease in slowly

Oscar's rule: start small, stay well inside Cloudflare's daily caps, and run **alongside** the existing nightly box
scripts (`snapshot_eval.js`, `benchmark_mc.js`, `verify_*`, `reconcile.py`) instead of replacing them. The box
scripts stay the reference until the Worker has matched them for at least 14 nights in a row.

| Phase | Scope | Draws / runs | Exit check |
|---|---|---|---|
| 0 | This concept + local PoC (PR #14) | local only | 7888 exact; auth/validation/limits tests pass |
| 1 | `pjrny-simulations` with `/health`, `/v1/festival/reconcile`, `/v1/festival/simulate`; parity test Node vs Worker in CI; staging name only after review | 500–2,000 draws per run; ≤ 5 runs/day per bot | 7888 exact; grid within relative 1e-9 |
| 2 | `simulations_db`, R2, snapshot + eval + runs; import existing snapshots | ≤ 2,000 draws; ≤ 10 runs/day per bot | eval equals `snapshot_eval.js` |
| 3 | benchmark, baselines, sweep; PR check calls the API (Node stays fallback) | 48 cells × 2,000 = 96k draws per benchmark, ≤ 2/day | diff equals `benchmark_mc.js --compare` |
| 4 | Cron + Workflow nightly, **side by side** with the box scripts; compare both every night | as phase 3 + nightly eval | 14 consecutive matching nights → Oscar decides whether the box job is retired |
| 5 | fit suggestions + Bayesian calibration (4.2); suggestions tab in the Register | chunked via Queues | suggestions reviewed per 4.1 |
| 6 | Optional: UI uses server runs for heavy sweeps; public endpoints read-only and rate-limited | — | — |

Draw counts are raised only after a phase passes, never above 20,000 per request. Daily caps are well below the
Workers Paid included amounts (10 M requests, 30 M CPU-ms per month) and D1 limits.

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
Guard: set Cloudflare **billing alerts** (usage-based billing notifications to Oscar's account email) at low
thresholds (e.g. $1 and $5 above the plan), plus the in-Worker caps (20,000 draws/request, 64 KB body, runs/day and
draws/day per bot). Free plan is not suitable (10 ms CPU).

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
| R8 | Token leakage | secrets only (`SIM_TOKENS_JSON`), per-bot tokens with scopes, constant-time compare, rotation; `.dev.vars` gitignored |
| R9 | Ownership overlap with Event's Worker | decided: separate `pjrny-simulations` Worker; Event's Worker untouched; optional service binding later |
| R10 | Cost surprises | Cloudflare **billing alerts** (usage-based billing notifications, not a hard cap) + in-Worker caps: 20,000 draws/request, 64 KB body, runs/day and draws/day per bot, compact outputs |
| R11 | Overfitting to 50k+ only | segment suggestions only where data exists; other segments unchanged |
| R12 | Abuse / bad input | bearer auth on all `/v1/*`, strict schema (unknown fields, NaN/Infinity, ranges → 400), 413 over 64 KB, generic 500 |
| R13 | Fitted multipliers drift far from 1.0 | auto-apply only within [0.75, 1.35] plus confidence gates; everything else `pending_review` |
| R14 | Assumed inputs mistaken for facts | every input tagged `sourced`/`assumed`; accuracy reported separately for fully-sourced cases |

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

`poc/cloudflare-engine/` — local `wrangler dev --local` only, not deployed. It bundles the unchanged engine files and
exposes `GET /health`, `POST /v1/festival/reconcile`, `POST /v1/festival/simulate` and the reserved `/v1/polecon/*`
(501), with bearer auth, strict validation, the 64 KB / 20,000-draw limits, the run id scheme and the
`break_even_per_head` band. Revision 2 results (Dec 16, wrangler 4.175.0): every check in its README passes; N=7888
G3 = 1,210,666.57164, K2 = 168.0929563894523 (same as Node); all MC bands incl. break_even_per_head identical to
`scripts/lib/sim_node.js` within relative 1e-9. Details in its README.

## 10. Decisions

Decided (Dec 16): separate Worker `pjrny-simulations` with its own D1 `simulations_db`; general Simulations naming
with `festival` + reserved `polecon`; ease-in alongside the nightly box scripts; Bayesian MC with sourced/assumed
tags; nightly cadence; no OpenRouter.

Still open:

1. 3rd brain re-review of revision 2 (go / no-go for phase 1).
2. Token holders — only Festival Forecaster Builder and Political-Economic Simulator (2.7); Oscar creates the secrets.
3. Approval to create `simulations_db` and deploy phase 1 to a staging name (not done in this PR).
4. The benchmark replication loop (per-festival decisions snapshots and a standard Muse/Meta intake Excel template
   with a GitHub drop folder) is planned as a separate PR that feeds `/v1/festival/snapshot` and the nightly batch.
