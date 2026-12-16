# PoC: Festival Forecaster engine on Cloudflare Workers (local only)

**CORE change concept — see [docs/CLOUDFLARE_ENGINE.md](../../docs/CLOUDFLARE_ENGINE.md). Nothing here is deployed.**

The PoC bundles the **unchanged** browser engine files (`js/rfid_addon.js`, `js/safety_weather.js`,
`js/sponsors_booths.js`, `js/budget_engine.js`, `js/ticket_tiers.js`, `js/monte_carlo.js`, `js/presets.js`)
and the model JSONs into one Worker module. `build.mjs` copies them from the repo root on every build, so the
PoC cannot drift from the browser engine. The only runtime shim is a banner
`globalThis.global = globalThis.global || globalThis;` because the engine files attach to `window`/`global`.

## Run locally

    cd poc/cloudflare-engine
    node build.mjs
    npx wrangler dev --local --port 8799      # local workerd, no deploy, no Cloudflare login

    curl -s localhost:8799/api/reconcile
    curl -s -X POST localhost:8799/api/simulate -H 'content-type: application/json' \
      -d '{"options":{"N":7888},"mc":{"draws":2000,"seed":42}}'
    curl -s -X POST localhost:8799/api/simulate -d '{"options":{"N":15000},"preset":{"event_type":"city","lineup_status":"half"}}'

## Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | engine hash |
| `GET /api/reconcile` | Master Budget check at N=7888 (`BudgetEngine.reconcileAtN0`) |
| `POST /api/simulate` | `{options?, preset?: {event_type, lineup_status}, mc?: {draws, seed} \| false}` → deterministic P&L + MC bands, `run_id`, engine hash, input hash, Master Budget check |

## Result (checked 2026-12-16 on main 8de7ec5, wrangler 4.175.0, workerd 2026-12-10, local)

- `/api/reconcile`: PASS. G3 = 1,210,666.57164 (sheet 1,210,666.572), K2 = 168.0929563894523 (sheet 168.0930).
- `/api/simulate` at N=7888: G3 1,210,666.57164, K2 168.0929563894523, K22 1,971,593.768, K47 959,827.19636 — same as Node.
- Plain scenarios (N=7888 / 15000 / 40000, 2,000–5,000 draws): deterministic values, P10/P50/P90 and bands **bit-identical** to `scripts/lib/sim_node.js`.
- Benchmark grid (48 cells: 4 types × 4 sizes × 3 lineup states, 2,000 draws, seed 20261214): 39 cells bit-identical,
  9 cells differ only in the last bits of a percentile (max relative difference 7.3e-16, far below one cent).
  Cause: Node and workerd ship different V8 builds whose `Math.log`/`Math.exp` can differ by 1 ulp. Compare with a
  tolerance (e.g. relative 1e-9), not string equality.
- Speed in local workerd: 2,000 draws ≈ 30–45 ms, 20,000 draws ≈ 360–420 ms per scenario (wall time incl. HTTP).
- Bundle: 166 KB uncompressed (limit 64 MiB).
