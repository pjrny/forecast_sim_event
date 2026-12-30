# PoC: `pjrny-simulations` — general Simulations engine on Cloudflare Workers (local only)

**CORE change concept, PR #14 revision 2 — see [docs/CLOUDFLARE_ENGINE.md](../../docs/CLOUDFLARE_ENGINE.md). Nothing here is deployed.
Do not deploy; do not create the D1 database.**

The `festival` domain bundles the **unchanged** browser engine files (`js/rfid_addon.js`, `js/safety_weather.js`,
`js/sponsors_booths.js`, `js/budget_engine.js`, `js/ticket_tiers.js`, `js/monte_carlo.js`, `js/presets.js`) and the
model JSONs into one Worker module. `build.mjs` copies them from the repo root on every build, so the PoC cannot
drift from the browser engine. The only runtime shim is the banner `globalThis.global = globalThis.global || globalThis;`.
`/v1/polecon/*` is a reserved namespace for the Political-Economic Simulator (501 for now).

| File | Purpose |
|---|---|
| `src/worker.js` | routing, festival simulate/reconcile, run ids, generic 500 wrapper |
| `src/lib/http.js` | JSON responses, 64 KB body limit (header + bytes read), canonical JSON, SHA-256 |
| `src/lib/auth.js` | Bearer auth, constant-time compare against `SIM_TOKENS_JSON`, scopes |
| `src/lib/validate.js` | strict schema validation (unknown fields, types, NaN/Infinity, ranges, draws 1..20000) |
| `src/lib/addons.js` | strict per-field validation for every add-on and modifier block |
| `schema/simulations_db.sql` | D1 `simulations_db` design (run_id / input_sha256 / engine_version, sim_domain) — not created |
| `.dev.vars.example` | token map template with placeholders; copy to `.dev.vars` (gitignored) for local tests |

## Run locally

    cd poc/cloudflare-engine
    cp .dev.vars.example .dev.vars      # then replace the placeholders with random tokens (>= 24 chars); never commit
    node build.mjs
    npx wrangler dev --local --port 8799      # local workerd, no deploy, no Cloudflare login

    curl -s localhost:8799/health
    curl -s -X POST localhost:8799/v1/festival/reconcile -H "authorization: Bearer $TOKEN"
    curl -s -X POST localhost:8799/v1/festival/simulate -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' \
      -d '{"options":{"N":7888},"mc":{"draws":2000,"seed":42}}'
    curl -s -X POST localhost:8799/v1/festival/simulate -H "authorization: Bearer $TOKEN" \
      -d '{"options":{"N":15000},"preset":{"event_type":"city","lineup_status":"half"}}'

## Routes

| Route | Scope | Purpose |
|---|---|---|
| `GET /health` | none | `{ "ok": true }` only |
| `POST /v1/festival/reconcile` | `festival:read` | Master Budget check at N=7888 (`BudgetEngine.reconcileAtN0`); body empty or `{}` |
| `POST /v1/festival/simulate` | `festival:write` | `{options?, preset?: {event_type, lineup_status?}, mc?: {draws?: 1..20000, seed?, preset?} \| false}` → deterministic P&L, MC net P10/P50/P90, P(profit), bands (revenue, expenses, net, ticket_revenue, **break_even_per_head**) + `definitions`, `run_id`, `input_sha256`, `engine_version`, Master Budget check |
| `/v1/polecon/*` | `polecon:read` / `polecon:write` | reserved → 501 |

Token holders: only **Festival Forecaster Builder** and **Political-Economic Simulator** (see
[docs/CLOUDFLARE_ENGINE.md](../../docs/CLOUDFLARE_ENGINE.md), section 2.7).

After `node build.mjs`, run `node scripts/verify_cloudflare_validation.js` from the repository root to test add-on validation.

Errors: 401 missing/invalid token · 403 missing scope · 400 `invalid_json` / `validation_failed` (with field list) ·
413 body > 65,536 bytes (Content-Length or bytes read) · 404 / 405 · 500 `{"error":"internal_error"}` only.

Run ids: `run_id = "sim_" + crypto.randomUUID()`; `input_sha256` = SHA-256 of the canonical (key-sorted, no
whitespace) normalized input; `engine_version` = build hash of engine files + models. `break_even_per_head` per draw =
`opexAdj / N` (same as `scripts/lib/sim_node.js`).

## Results — revision 2 (checked 2026-12-16, wrangler 4.175.0, local workerd, engine_version 4a412ed378d2778a)

| Test | Result |
|---|---|
| `GET /health` | 200 `{"ok": true}` |
| reconcile, no token / bad token | 401 / 401 |
| reconcile, token with only `polecon:write` | 403 (`required_scope: festival:read`) |
| reconcile, valid token | 200, pass; N=7888, G3 = 1,210,666.57164 (sheet 1,210,666.572), K2 = 168.0929563894523 (sheet 168.0930) |
| simulate N=7888, 2,000 draws, seed 42 | 200; run_id `sim_<uuid>`, 64-hex input_sha256, engine_version; G3/K2 exact; break_even_per_head P10 140.8029 / P50 157.8400 / P90 178.6578; every band identical to Node |
| same input with keys reordered | same input_sha256, new run_id, identical results |
| draws 20001 / 0 / 10.5 | 400 / 400 / 400; draws 20000 → 200 (≈ 340 ms) |
| unknown top-level field / unknown option | 400 / 400 |
| `1e999` (Infinity), `NaN` literal, `"7888"` string, `p_camp` 1.5, bad event_type | 400 each |
| body > 64 KB with Content-Length / chunked without Content-Length | 413 / 413 |
| `/v1/polecon/run` with polecon token / festival token | 501 / 403 |
| forced internal exception | 500 `{"error":"internal_error"}`, no details |
| `python3 reconcile.py` + 9 `scripts/verify_*.js` | all pass; 7888 K2 168.0930, G3 1,210,666.57 |

Floating point note (unchanged from revision 1): Node and workerd ship different V8 builds whose `Math.log`/`Math.exp`
can differ by 1 ulp; in the 48-cell grid 9 cells differed in the last bits (max relative 7.3e-16). Compare with a
relative tolerance (1e-9), not string equality. Bundle ≈ 182 KB uncompressed (limit 64 MiB).
