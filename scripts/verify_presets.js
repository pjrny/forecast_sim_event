#!/usr/bin/env node
/**
 * v1.5 presets verify:
 * 1) Default preset (multi-day camping + 0% booked) reproduces Master Budget reconcile at N=7888 exactly.
 * 2) Every event type × lineup status combo runs deterministic + Monte Carlo without NaN.
 * 3) Every preset patch is labelled WORKBOOK or ASSUMPTION with a reason.
 * 4) Lineup logic: 50%/100% known with fees changes talent; σ narrows 0% → 50% → 100%.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const sandbox = { console };
sandbox.window = sandbox;
sandbox.global = sandbox;
vm.createContext(sandbox);
const presetsModel = JSON.parse(fs.readFileSync(path.join(root, "presets_model.json"), "utf8"));
sandbox.PRESETS_MODEL = presetsModel;
for (const f of ["js/budget_engine.js", "js/monte_carlo.js", "js/presets.js"]) {
  vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
}
const model = JSON.parse(fs.readFileSync(path.join(root, "budget_model.json"), "utf8"));
const E = sandbox.BudgetEngine, MC = sandbox.MonteCarlo, P = sandbox.Presets;
const T = model.sheet_targets_at_N0;
let fails = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); if (!c) fails++; };
const money = (v) => "$" + Math.round(v).toLocaleString("en-US");

// 1) default preset
const def = P.resolve({}, model);
ok(def.is_default && def.patch === null, "default resolves to " + def.event_type + " + " + def.lineup_status + " with an empty patch");
const defOpts = P.applyToOptions({ N: 7888, scaleAncillaries: false, wizard: {}, rfid: { enabled: false }, safetyWeather: { enabled: false }, sponsorsBooths: { enabled: false } }, def);
const r0 = E.compute(model, defOpts);
for (const [k, cell] of [["G3", "G3"], ["K2", "K2"], ["K22", "K22"], ["K24", "K24"], ["K30", "K30"], ["K47", "K47"]]) {
  ok(Math.abs(r0[k] - T[cell]) <= (k === "K2" ? 0.01 : 1), "default preset " + k + " " + r0[k].toFixed(2) + " ≡ sheet " + T[cell].toFixed(2));
}
ok(def.mc.talent_sigma === 0.22 && def.mc.attn_spread === 1, "default MC knobs unchanged (σ 0.22, spread 1)");
const mcPlain = MC.run(model, { N: 7888, wizard: {} }, { draws: 400, seed: 7 });
const mcDef = MC.run(model, P.applyToOptions({ N: 7888, wizard: {} }, def), { draws: 400, seed: 7 });
ok(Math.abs(mcPlain.P50 - mcDef.P50) < 1e-6, "default preset MC P50 identical to no-preset MC");

// 3) every patch labelled
for (const [id, et] of Object.entries(presetsModel.event_types)) {
  for (const p of et.patches) {
    ok((p.basis === "WORKBOOK" || p.basis === "ASSUMPTION") && p.why, id + " patch " + (p.line || p.dept || p.anc || p.key || p.id) + " labelled " + p.basis);
  }
}

// 2) all combos
const acts = "Headliner A, 120000\nSupport B, 40k\nLocal C, $5,000";
const rows = [];
for (const et of Object.keys(presetsModel.event_types)) {
  for (const ls of Object.keys(presetsModel.lineup_statuses)) {
    const res = P.resolve({ event_type: et, lineup_status: ls, acts: ls === "zero" ? "" : acts }, model);
    const N = res.suggest.N || 7888;
    const opts = P.applyToOptions({ N, wizard: {}, scaleAncillaries: true }, res);
    const r = E.compute(model, opts);
    const mc = MC.run(model, opts, { draws: 500, seed: 11 });
    const vals = [r.G3, r.K2, r.K22, r.K24, r.K47, mc.P10, mc.P50, mc.P90, mc.pProfit];
    const finite = vals.every((v) => Number.isFinite(v));
    ok(finite && mc.P10 <= mc.P50 && mc.P50 <= mc.P90, et + " × " + ls + " runs (N=" + N + ") — no NaN, P10≤P50≤P90");
    rows.push({ et, ls, N, G3: r.G3, K2: r.K2, talent: r.departments.talent, K47: r.K47, P10: mc.P10, P50: mc.P50, P90: mc.P90, sigma: res.mc.talent_sigma, spread: res.mc.attn_spread });
  }
}

// 4) lineup logic
const z = P.resolve({ lineup_status: "zero" }, model), h = P.resolve({ lineup_status: "half", acts }, model), f = P.resolve({ lineup_status: "full", acts }, model);
ok(h.talent.amount === 165000 + 225000, "50% known: talent = fees $165k + 50% × $450k budget (" + money(h.talent.amount) + ")");
ok(f.talent.amount === 165000, "100% known: talent = entered fees (" + money(f.talent.amount) + ")");
ok(z.mc.talent_sigma > h.mc.talent_sigma && h.mc.talent_sigma > f.mc.talent_sigma, "talent σ narrows 0% → 50% → 100% (" + [z, h, f].map((x) => x.mc.talent_sigma.toFixed(3)).join(" > ") + ")");
const rf = E.compute(model, P.applyToOptions({ N: 7888, wizard: { musicFocus: "yes" } }, f));
ok(Math.abs(rf.departments.talent - 165000) < 0.01, "known fees not scaled by Music focus ×1.5");
const fNo = P.resolve({ lineup_status: "full" }, model);
ok(fNo.warnings.length === 1 && fNo.patch === null, "100% known with no fees → warning + budget fallback");

console.log("\nPreset table (deterministic at suggested N, scaleAncillaries on; MC 500 draws seed 11):");
console.log("event_type        lineup  N      G3            K2       talent      K47           P10           P50           P90          σtal  spread");
for (const r of rows) {
  console.log(
    r.et.padEnd(17), r.ls.padEnd(6), String(r.N).padEnd(6),
    money(r.G3).padStart(12), ("$" + r.K2.toFixed(2)).padStart(8), money(r.talent).padStart(10),
    money(r.K47).padStart(12), money(r.P10).padStart(12), money(r.P50).padStart(12), money(r.P90).padStart(12),
    r.sigma.toFixed(3).padStart(6), r.spread.toFixed(3).padStart(6)
  );
}
console.log(fails ? "\nFAILED (" + fails + ")" : "\nALL PRESET CHECKS PASSED");
process.exit(fails ? 1 : 0);
