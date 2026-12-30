/**
 * Node loader for the browser simulator files (no DOM). Used by snapshot_eval.js and benchmark_mc.js.
 * loadSim(root) evaluates js/*.js from <root> in a fresh vm context with that root's model JSONs,
 * so benchmark_mc.js --compare can load an older ref from a git worktree with the SAME harness.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function readJson(root, rel, required) {
  const p = path.join(root, rel);
  if (!fs.existsSync(p)) {
    if (required) throw new Error("missing " + rel + " in " + root);
    return null;
  }
  return JSON.parse(fs.readFileSync(p, "utf8"));
}

function loadSim(root) {
  const sandbox = { console };
  sandbox.window = sandbox;
  sandbox.global = sandbox;
  vm.createContext(sandbox);
  const model = readJson(root, "budget_model.json", true);
  const presetsModel = readJson(root, "presets_model.json", false);
  const rfidModel = readJson(root, "rfid_model.json", false);
  const swModel = readJson(root, "safety_weather_model.json", false);
  if (presetsModel) sandbox.PRESETS_MODEL = presetsModel;
  if (rfidModel) sandbox.RFID_MODEL = rfidModel;
  if (swModel) sandbox.SAFETY_WEATHER_MODEL = swModel;
  const files = ["js/rfid_addon.js", "js/safety_weather.js", "js/calibration_v2.js", "js/budget_engine.js", "js/monte_carlo.js", "js/presets.js"];
  const loaded = [];
  for (const f of files) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    vm.runInContext(fs.readFileSync(p, "utf8"), sandbox, { filename: p });
    loaded.push(f);
  }
  if (!sandbox.BudgetEngine || !sandbox.MonteCarlo) throw new Error("BudgetEngine/MonteCarlo not found under " + root);
  return {
    root,
    model,
    presetsModel,
    E: sandbox.BudgetEngine,
    MC: sandbox.MonteCarlo,
    P: sandbox.Presets || null,
    loaded,
  };
}

/** Percentile on a sorted copy (same linear rule as monte_carlo.js is not exported; nearest-rank-linear). */
function pct(values, q) {
  const a = values.slice().sort((x, y) => x - y);
  if (!a.length) return NaN;
  const idx = (a.length - 1) * q;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return a[lo] + (a[hi] - a[lo]) * (idx - lo);
}
function band(values) {
  return { p10: pct(values, 0.1), p50: pct(values, 0.5), p90: pct(values, 0.9) };
}

/** Size bands (same cut points as festival_calibration.csv size_band). */
function sizeBand(N) {
  if (!(N > 0)) return "unknown";
  if (N < 1000) return "<1k";
  if (N < 5000) return "1-5k";
  if (N < 15000) return "5-15k";
  if (N < 50000) return "15-50k";
  return "50k+";
}

/**
 * Run one configured scenario: deterministic compute + fixed-seed Monte Carlo.
 * Returns det (engine result) and per-draw bands for revenue / expenses / net / ticket revenue / break-even per head.
 * revenue per draw = net + adjusted opex − addbacks (kickback, owner salary add-back are not revenue).
 */
function runScenario(sim, opts, mcOpts) {
  const det = sim.E.compute(sim.model, opts);
  const mc = sim.MC.run(sim.model, opts, mcOpts);
  const addbacks = (det.kickback || 0) + (det.owner || 0);
  const dd = mc.drawsDetail || [];
  const revenue = dd.map((d) => d.net + d.opexAdj - addbacks);
  const expenses = dd.map((d) => d.opexAdj);
  const net = dd.map((d) => d.net);
  const tickets = dd.map((d) => d.K22);
  const be = dd.map((d) => (d.N > 0 ? d.opexAdj / d.N : NaN));
  return {
    det,
    mc: { P10: mc.P10, P50: mc.P50, P90: mc.P90, pProfit: mc.pProfit, draws: mc.draws },
    bands: { revenue: band(revenue), expenses: band(expenses), net: band(net), ticket_revenue: band(tickets), break_even_per_head: band(be) },
  };
}

module.exports = { loadSim, runScenario, band, pct, sizeBand };
