/**
 * PROOF OF CONCEPT — NOT DEPLOYED. Festival Forecaster Cloudflare engine.
 * Runs the same, unchanged js/*.js engine files as the browser, so results are identical.
 *   GET  /api/health
 *   POST /api/simulate   { options?, preset?: {event_type, lineup_status}, mc?: {draws, seed} | false }
 *   POST /api/reconcile  -> Master Budget check at N=7888
 */
import budgetModel from "./budget_model.json";
import presetsModel from "./presets_model.json";
import rfidModel from "./rfid_model.json";
import swModel from "./safety_weather_model.json";
import rainIndex from "./rain_index.json";

globalThis.PRESETS_MODEL = presetsModel;
globalThis.RFID_MODEL = rfidModel;
globalThis.SAFETY_WEATHER_MODEL = swModel;
globalThis.RAIN_INDEX = rainIndex;
import "./rfid_addon.js";
import "./safety_weather.js";
import "./sponsors_booths.js";
import "./budget_engine.js";
import "./ticket_tiers.js";
import "./monte_carlo.js";
import "./presets.js";

const E = globalThis.BudgetEngine;
const MC = globalThis.MonteCarlo;
const ENGINE_VERSION = typeof __ENGINE_HASH__ !== "undefined" ? __ENGINE_HASH__ : "dev";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj, null, 2), { status, headers: { "content-type": "application/json" } });

async function sha256(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function reconcile() {
  const rep = E.reconcileAtN0(budgetModel);
  const g3 = rep.dollar.find((r) => /^G3\b/.test(r.label));
  const k2 = rep.dollar.find((r) => /^K2\b/.test(r.label));
  return {
    pass: rep.pass,
    N: rep.N,
    G3: g3 ? g3.model : null,
    G3_sheet: g3 ? g3.sheet : null,
    K2: k2 ? k2.model : null,
    K2_sheet: k2 ? k2.sheet : null,
    checks: rep.dollar.map((r) => ({ label: r.label, sheet: r.sheet, model: r.model, delta: r.delta, pass: r.pass })),
  };
}

// Same metric definitions as scripts/lib/sim_node.js runScenario (v1.7 harness).
function pct(values, q) {
  const a = values.slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const idx = (a.length - 1) * q;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}
const band = (v) => ({ p10: pct(v, 0.1), p50: pct(v, 0.5), p90: pct(v, 0.9) });

async function simulate(body) {
  let options = body.options || {};
  // Optional preset selection, same call sequence as scripts/benchmark_mc.js
  if (body.preset && body.preset.event_type) {
    const P = globalThis.Presets;
    const res = P.resolve({ event_type: body.preset.event_type, lineup_status: body.preset.lineup_status || "zero" }, budgetModel);
    options = P.applyToOptions(Object.assign({ N: options.N, wizard: {}, scaleAncillaries: true }, options), res);
  }
  const det = E.compute(budgetModel, options);
  const out = {
    deterministic: {
      N: det.N, G3: det.G3, K2: det.K2, K22: det.K22, K24: det.K24, K30: det.K30, K47: det.K47,
      departments: det.departments, ancTotal: det.ancTotal, warnings: det.warnings,
    },
  };
  if (body.mc !== false) {
    const mcOpts = { draws: (body.mc && body.mc.draws) || 2000, seed: body.mc && body.mc.seed != null ? body.mc.seed : 42 };
    if (body.mc && body.mc.preset) mcOpts.preset = body.mc.preset;
    const mc = MC.run(budgetModel, options, mcOpts);
    const addbacks = (det.kickback || 0) + (det.owner || 0);
    const dd = mc.drawsDetail || [];
    out.monte_carlo = {
      draws: mc.draws, seed: mcOpts.seed,
      net: { P10: mc.P10, P50: mc.P50, P90: mc.P90 }, pProfit: mc.pProfit,
      bands: {
        revenue: band(dd.map((d) => d.net + d.opexAdj - addbacks)),
        expenses: band(dd.map((d) => d.opexAdj)),
        net: band(dd.map((d) => d.net)),
        ticket_revenue: band(dd.map((d) => d.K22)),
      },
    };
  }
  return out;
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const t0 = Date.now();
    try {
      if (url.pathname === "/api/health") return json({ ok: true, engine_version: ENGINE_VERSION });
      if (url.pathname === "/api/reconcile") {
        const r = reconcile();
        return json({ run_id: "rec_" + ENGINE_VERSION, engine_version: ENGINE_VERSION, ...r });
      }
      if (url.pathname === "/api/simulate" && request.method === "POST") {
        const raw = await request.text();
        const body = raw ? JSON.parse(raw) : {};
        const inputHash = (await sha256(raw || "{}")).slice(0, 16);
        const result = await simulate(body);
        const rec = reconcile();
        return json({
          run_id: "sim_" + ENGINE_VERSION + "_" + inputHash,
          engine_version: ENGINE_VERSION,
          input_sha256_16: inputHash,
          master_budget_check: { pass: rec.pass, G3: rec.G3, K2: rec.K2 },
          ...result,
          wall_ms: Date.now() - t0,
        });
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String(e && e.message || e) }, 400);
    }
  },
};
