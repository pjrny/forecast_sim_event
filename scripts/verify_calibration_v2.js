#!/usr/bin/env node
"use strict";
const path = require("path");
const { loadSim } = require("./lib/sim_node");

const root = path.resolve(__dirname, "..");
const sim = loadSim(root);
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

// 2. Calibration v2 at Master Budget anchor (N=7888, days=3, stages=3, multiday_camping) ALSO exact
const detBase = E.compute(sim.model, { N: 7888 });
const detV2Anchor = E.compute(sim.model, { N: 7888, show_days: 3, stages: 3, event_type: "multiday_camping", calibrationV2: true });
assert(Math.abs(detV2Anchor.total_opex - detBase.total_opex) < 1e-6, `Calibration v2 anchor G3 exact ($${detV2Anchor.total_opex.toFixed(2)} == $${detBase.total_opex.toFixed(2)})`);
assert(Math.abs(detV2Anchor.K47 - detBase.K47) < 1e-6, `Calibration v2 anchor K47 exact ($${detV2Anchor.K47.toFixed(2)})`);

// 3. Super-linear scaling at N=50,000 produces realistic commercial scale (~$18M-$28M vs $2.6M baseline)
const detV2_50k = E.compute(sim.model, { N: 50000, show_days: 3, stages: 4, event_type: "multiday_camping", ticket: 350, calibrationV2: true });
assert(detV2_50k.total_opex > 15000000 && detV2_50k.total_opex < 35000000, `Calibration v2 at N=50k total_opex realistic ($${Math.round(detV2_50k.total_opex).toLocaleString()})`);
assert(detV2_50k.departments.talent > 6000000, `Calibration v2 at N=50k talent scaled ($${Math.round(detV2_50k.departments.talent).toLocaleString()})`);

// 4. No double-scaling on preset per-head lines: city staff and remote_city misc at N=50k stay realistic
const cityRes = P.resolve({ event_type: "city", lineup_status: "zero" }, sim.model);
const detCity50k = E.compute(sim.model, Object.assign({}, cityRes.options, { preset: cityRes.patch, N: 50000, show_days: 2, stages: 4, event_type: "city", calibrationV2: true }));
assert(detCity50k.departments.staff > 900000 && detCity50k.departments.staff < 2500000, `No double-scaling on city staff at N=50k ($${Math.round(detCity50k.departments.staff).toLocaleString()})`);

const remRes = P.resolve({ event_type: "remote_city", lineup_status: "zero" }, sim.model);
const detRem50k = E.compute(sim.model, Object.assign({}, remRes.options, { preset: remRes.patch, N: 50000, show_days: 4, stages: 5, event_type: "remote_city", calibrationV2: true }));
assert(detRem50k.departments.misc > 700000 && detRem50k.departments.misc < 2000000, `No double-scaling on remote_city misc at N=50k ($${Math.round(detRem50k.departments.misc).toLocaleString()})`);

// 5. Low-end floor sanity at N=1,000: expenses do not collapse by 95%
const detV2_1k = E.compute(sim.model, { N: 1000, show_days: 3, stages: 1, event_type: "multiday_camping", calibrationV2: true });
assert(detV2_1k.total_opex > 250000 && detV2_1k.total_opex < 500000, `Low-end floor keeps N=1,000 multiday_camping realistic ($${Math.round(detV2_1k.total_opex).toLocaleString()})`);

// 6. Conformalized MC bands present when calibrationV2: true, absent by default, with log_cqr mode
const mcDef = MC.run(sim.model, { N: 7888 }, { draws: 200, seed: 42 });
assert(mcDef.conformal === null, "Default MC leaves conformal === null (no drift on main)");
const mcV2 = MC.run(sim.model, { N: 50000, show_days: 3, event_type: "city", ticket: 300, calibrationV2: true }, { draws: 200, seed: 42 });
assert(mcV2.conformal && mcV2.conformal.bands.total_expenses.conformal_mode === "log_cqr" && mcV2.conformal.bands.total_expenses.p10 > 0 && mcV2.conformal.bands.total_expenses.p90 > mcV2.conformal.bands.total_expenses.p10, "Calibration v2 MC exposes log-scale finite-sample conformal bands");

console.log("ALL CALIBRATION V2 CHECKS PASSED");
