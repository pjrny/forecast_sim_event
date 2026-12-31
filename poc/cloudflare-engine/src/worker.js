/**
 * PROOF OF CONCEPT — NOT DEPLOYED. pjrny-simulations: general Simulations engine Worker (local wrangler dev only).
 * Domain "festival" runs the same, unchanged js/*.js Festival Forecaster engine files as the browser, so results are
 * identical. Domain "polecon" (Political-Economic Simulator) is a reserved namespace, not implemented yet.
 *
 *   GET  /health                    -> {ok:true}                      (no auth, nothing else disclosed)
 *   POST /v1/festival/reconcile     -> Master Budget check at N=7888  (scope festival:read)
 *   POST /v1/festival/simulate      -> deterministic P&L + MC bands   (scope festival:write; creates a run)
 *   ANY  /v1/polecon/*              -> 501 not_implemented            (scope polecon:read|polecon:write)
 *
 * Guards: Bearer auth (constant-time), strict schema validation (400), body <= 64 KB (413),
 * draws 1..20000 (400), generic 500 {error:"internal_error"} with no internals.
 * Run ids: run_id = "sim_" + crypto.randomUUID() (unique per request); input_sha256 = SHA-256 of canonical
 * (recursively key-sorted, no whitespace) normalized input; engine_version = hash of engine files + models.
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

import { HttpError, json, readBodyLimited, parseJsonBody, canonicalJson, sha256Hex, MAX_BODY_BYTES } from "./lib/http.js";
import { authenticate, requireScope } from "./lib/auth.js";
import { validateReconcile, validateSimulate, MAX_DRAWS } from "./lib/validate.js";
import { inputWarnings } from "./lib/warnings.js";

const E = globalThis.BudgetEngine;
const MC = globalThis.MonteCarlo;
const ENGINE_VERSION = typeof __ENGINE_HASH__ !== "undefined" ? __ENGINE_HASH__ : "dev";
const SIM_DOMAIN_FESTIVAL = "festival";
const ENUMS = {
  event_types: Object.keys(presetsModel.event_types || {}),
  lineup_statuses: Object.keys(presetsModel.lineup_statuses || {}),
  mc_presets: ["conservative", "base", "aggressive"],
  addon_ids: {
    depts: budgetModel.departments.map((x) => x.id),
    lines: budgetModel.departments.flatMap((x) => x.lines.map((l) => l.id)),
    ancillaries: (budgetModel.ancillaries || []).map((x) => x.id),
    rfid: rfidModel.catalog.filter((x) => x.id !== "truss").map((x) => x.id),
    weather: swModel.catalog.map((x) => x.id),
  },
};

export const DEFINITIONS = {
  revenue: "per draw: net + opexAdj - (ticket_kickback + owner_salary_addback)",
  expenses: "per draw: opexAdj (adjusted operating expenses)",
  net: "per draw: net",
  ticket_revenue: "per draw: K22",
  break_even_per_head: "per draw: opexAdj / N (adjusted operating expenses / attendance of that draw; N<=0 -> excluded)",
  percentiles: "linear interpolation on sorted draws, idx = (n-1)*q, q in {0.10, 0.50, 0.90} (same as scripts/lib/sim_node.js)",
};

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
  const a = values.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const idx = (a.length - 1) * q;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}
const band = (v) => ({ p10: pct(v, 0.1), p50: pct(v, 0.5), p90: pct(v, 0.9) });

function simulate(input) {
  let options = Object.assign({}, input.options);
  // Optional preset selection, same call sequence as scripts/benchmark_mc.js
  if (input.preset) {
    const P = globalThis.Presets;
    const res = P.resolve({ event_type: input.preset.event_type, lineup_status: input.preset.lineup_status }, budgetModel);
    options = P.applyToOptions(Object.assign({ N: options.N, wizard: {}, scaleAncillaries: true }, options), res);
  }
  const det = E.compute(budgetModel, options);
  const out = {
    warnings: inputWarnings(input, options, budgetModel),
    deterministic: {
      N: det.N, G3: det.G3, K2: det.K2, K22: det.K22, K24: det.K24, K30: det.K30, K47: det.K47,
      departments: det.departments, ancTotal: det.ancTotal, warnings: det.warnings,
    },
  };
  if (input.mc !== false) {
    const mcOpts = { draws: input.mc.draws, seed: input.mc.seed, preset: input.mc.preset };
    const mc = MC.run(budgetModel, options, mcOpts);
    const addbacks = (det.kickback || 0) + (det.owner || 0);
    const dd = mc.drawsDetail || [];
    out.monte_carlo = {
      draws: mc.draws, seed: mcOpts.seed, preset: mcOpts.preset,
      net: { P10: mc.P10, P50: mc.P50, P90: mc.P90 }, pProfit: mc.pProfit,
      bands: {
        revenue: band(dd.map((d) => d.net + d.opexAdj - addbacks)),
        expenses: band(dd.map((d) => d.opexAdj)),
        net: band(dd.map((d) => d.net)),
        ticket_revenue: band(dd.map((d) => d.K22)),
        break_even_per_head: band(dd.map((d) => (d.N > 0 ? d.opexAdj / d.N : NaN))),
      },
      definitions: DEFINITIONS,
    };
  }
  return out;
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/health") {
    if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "method_not_allowed");
    return json({ ok: true });
  }
  if (!path.startsWith("/v1/")) throw new HttpError(404, "not_found");

  // Every /v1/* route requires a valid bearer token (401) before anything else is disclosed.
  const principal = await authenticate(request, env);

  if (path === "/v1/festival/reconcile") {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed");
    requireScope(principal, "festival:read");
    validateReconcile(parseJsonBody(await readBodyLimited(request)));
    const t0 = Date.now();
    const r = reconcile();
    return json({
      run_id: "sim_" + crypto.randomUUID(),
      sim_domain: SIM_DOMAIN_FESTIVAL,
      kind: "reconcile",
      engine_version: ENGINE_VERSION,
      input_sha256: await sha256Hex(canonicalJson({})),
      created_at: new Date().toISOString(),
      caller: principal.bot,
      ...r,
      wall_ms: Date.now() - t0,
    });
  }

  if (path === "/v1/festival/simulate") {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed");
    requireScope(principal, "festival:write");
    const input = validateSimulate(parseJsonBody(await readBodyLimited(request)), ENUMS);
    const t0 = Date.now();
    const result = simulate(input);
    const rec = reconcile();
    return json({
      run_id: "sim_" + crypto.randomUUID(),
      sim_domain: SIM_DOMAIN_FESTIVAL,
      kind: "simulate",
      engine_version: ENGINE_VERSION,
      input_sha256: await sha256Hex(canonicalJson(input)),
      created_at: new Date().toISOString(),
      caller: principal.bot,
      input,
      master_budget_check: { pass: rec.pass, G3: rec.G3, K2: rec.K2 },
      ...result,
      wall_ms: Date.now() - t0,
    });
  }

  if (path.startsWith("/v1/polecon/")) {
    // Reserved namespace for the Political-Economic Simulator (same Worker, same D1, sim_domain='polecon').
    requireScope(principal, request.method === "GET" ? "polecon:read" : "polecon:write");
    throw new HttpError(501, "not_implemented", { sim_domain: "polecon" });
  }

  throw new HttpError(404, "not_found");
}

export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch (e) {
      if (e instanceof HttpError) {
        const body = { error: e.code };
        if (e.code === "validation_failed") body.details = e.details;
        else if (e.details && typeof e.details === "object") Object.assign(body, e.details);
        const extra = e.status === 401 ? { "www-authenticate": 'Bearer realm="pjrny-simulations"' } : {};
        return json(body, e.status, extra);
      }
      // Unexpected: log server-side only, never return stack traces or messages.
      console.error("internal_error", e && e.name);
      return json({ error: "internal_error" }, 500);
    }
  },
};

export const LIMITS = { MAX_DRAWS, MAX_BODY_BYTES };
