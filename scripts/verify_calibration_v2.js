#!/usr/bin/env node
"use strict";
const path = require("path");
const { loadSim } = require("./lib/sim_node");

const root = path.resolve(__dirname, "..");
const sim = loadSim(root);
const C = require(path.join(root, "js/calibration_v2.js"));
const E = sim.E;
const MC = sim.MC;
const P = sim.P;

function assert(cond, msg) {
  if (!cond) { console.error("FAIL:", msg); process.exit(1); }
  console.log("PASS:", msg);
}

// 1. Default mode exact Master Budget reconcile at N=7888
const rec = E.reconcileAtN0(sim.model);
assert(rec.pass, "Default mode Master Budget reconcileAtN0 exact at N=7888");

// 2. Calibration v2 at Master Budget anchor (N=7888, D=3, S=3, multiday_camping) exact + returns calibrationV2Meta
const detBase = E.compute(sim.model, { N: 7888 });
const detV2Anchor = E.compute(sim.model, { N: 7888, show_days: 3, stages: 3, event_type: "multiday_camping", calibrationV2: true });
assert(Math.abs(detV2Anchor.total_opex - detBase.total_opex) < 1e-6, `Calibration v2 anchor G3 exact ($${detV2Anchor.total_opex.toFixed(2)} == $${detBase.total_opex.toFixed(2)})`);
assert(Math.abs(detV2Anchor.K47 - detBase.K47) < 1e-6, `Calibration v2 anchor K47 exact ($${detV2Anchor.K47.toFixed(2)})`);
assert(detV2Anchor.calibrationV2Meta && detV2Anchor.calibrationV2Meta.selected_template === "multiday_camping__5k_15k", "calibrationV2Meta returned with selected_template");

// 3. Continuous ticketing at N=7887 / 7888 / 7889 (no discontinuity jump)
const det7887 = E.compute(sim.model, { N: 7887, show_days: 3, stages: 3, event_type: "multiday_camping", calibrationV2: true });
const det7889 = E.compute(sim.model, { N: 7889, show_days: 3, stages: 3, event_type: "multiday_camping", calibrationV2: true });
assert(Math.abs(det7887.departments.ticketing - detV2Anchor.departments.ticketing) < 50 && Math.abs(det7889.departments.ticketing - detV2Anchor.departments.ticketing) < 50,
  `Ticketing continuous at anchor ($7887=${det7887.departments.ticketing.toFixed(2)}, 7888=${detV2Anchor.departments.ticketing.toFixed(2)}, 7889=${det7889.departments.ticketing.toFixed(2)})`);

// 4. Zero preset distortion at N=7888 for city, homegrown, remote_city
for (const et of ["city", "homegrown", "remote_city"]) {
  const res = P.resolve({ event_type: et, lineup_status: "zero" }, sim.model);
  const dBase = E.compute(sim.model, Object.assign({}, res.options, { preset: res.patch, N: 7888 }));
  const dV2 = E.compute(sim.model, Object.assign({}, res.options, { preset: res.patch, N: 7888, show_days: 3, stages: 3, event_type: et, calibrationV2: true }));
  const pctDiff = Math.abs(dV2.total_opex - dBase.total_opex) / dBase.total_opex * 100;
  assert(pctDiff < 0.01, `Preset ${et} at N=7888 has 0.0% distortion (diff=${pctDiff.toFixed(4)}%)`);
}

// 5. Large festival (N=50k) realistic commercial scale + no double-scaling on city staff / remote_city misc
const cityRes = P.resolve({ event_type: "city", lineup_status: "zero" }, sim.model);
const detCity50k = E.compute(sim.model, Object.assign({}, cityRes.options, { preset: cityRes.patch, N: 50000, show_days: 2, stages: 4, event_type: "city", calibrationV2: true }));
assert(detCity50k.departments.staff > 900000 && detCity50k.departments.staff < 2500000, `No double-scaling on city staff at N=50k ($${Math.round(detCity50k.departments.staff).toLocaleString()})`);
assert(detCity50k.calibrationV2Meta.selected_template === "city__50k_plus", "city N=50k selects city__50k_plus template");

const remRes = P.resolve({ event_type: "remote_city", lineup_status: "zero" }, sim.model);
const detRem50k = E.compute(sim.model, Object.assign({}, remRes.options, { preset: remRes.patch, N: 50000, show_days: 4, stages: 5, event_type: "remote_city", calibrationV2: true }));
assert(detRem50k.departments.misc > 500000 && detRem50k.departments.misc < 1500000, `No double-scaling on remote_city misc at N=50k ($${Math.round(detRem50k.departments.misc).toLocaleString()})`);

// 6. Clamping + out_of_range warning at N=100,000 (no runaway extrapolation)
const det100k = E.compute(sim.model, { N: 100000, show_days: 3, stages: 5, event_type: "multiday_camping", calibrationV2: true });
assert(det100k.calibrationV2Meta.out_of_range === true && det100k.calibrationV2Meta.n_clamped === 76000 && det100k.total_opex < 35000000,
  `N=100k clamped at 76,000 with out_of_range warning (opex=$${Math.round(det100k.total_opex).toLocaleString()})`);

// 7. Capacity step blocks formula: ROUNDUP(max(0, 15000 - 7888) / 5000) * 60000 = 2 * 60000 = 120000
const cb = C.computeCapacityBlocks(15000, { enabled: true, included_capacity: 7888, block_size: 5000, package_price: 60000 });
assert(cb.extra_blocks === 2 && cb.extra_cost === 120000, "Capacity step blocks formula matches Oscar's sheet (2 blocks = $120,000)");

// 8. UK Purple Guide / HSG195 toilet ratios (<6h: 1F/100, 1M/500 + 1 urinal/150)
const sanShort = C.sanitationFloor(10000, 1, 5, false);
assert(sanShort.female_wc === 50 && sanShort.male_wc === 10 && sanShort.urinals === 34,
  `Purple Guide <6h ratios exact for N=10k (50F WC, 10M WC, 34 urinals)`);

// 9. Draft non-festival templates wired into Template Bank
for (const et of ["conference", "film", "food_wine", "road_race"]) {
  const sel = C.selectTemplate({ N: 3000, event_type: et });
  assert(sel.template.status === "draft" && sel.template.confidence === "low", `Draft template ${sel.template.id} wired with status=draft, confidence=low`);
}

// 10. Default MC leaves conformal === null; v2 MC exposes log_cqr bands derived from conformalQuantile
const mcDef = MC.run(sim.model, { N: 7888 }, { draws: 200, seed: 42 });
assert(mcDef.conformal === null, "Default MC leaves conformal === null (no drift on main)");
const mcV2 = MC.run(sim.model, { N: 50000, show_days: 3, event_type: "city", ticket: 300, calibrationV2: true }, { draws: 200, seed: 42 });
assert(mcV2.conformal && mcV2.conformal.bands.total_expenses.conformal_mode === "log_cqr" && mcV2.conformal.bands.net.conformal_mode === "uncalibrated_residual",
  "Calibration v2 MC exposes log_cqr positive bands and honestly labeled uncalibrated_residual net band");

console.log("ALL CALIBRATION V2 CHECKS PASSED");
