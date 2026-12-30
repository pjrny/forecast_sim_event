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


// UI path: drive js/app.js itself. Only UI controls are set here; no explicit event_type is passed.
{
  const { loadUi, presetUiState } = require("./lib/calibration_ui");
  const fs = require("fs");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const calPos = html.indexOf('src="js/calibration_v2.js"');
  assert(calPos >= 0 && calPos < html.indexOf('src="js/budget_engine.js"'), "index.html loads calibration_v2.js before budget_engine.js");

  const ui = loadUi(sim);
  const aliases = {
    multiday_camping: "multiday_camping",
    city: "city",
    homegrown: "homegrown",
    remote_city: "remote_city",
  };
  for (const preset of Object.keys(sim.presetsModel.event_types)) {
    assert(Object.prototype.hasOwnProperty.call(aliases, preset), "UI test covers preset " + preset);
    const maps = [[1000, "lt_5k"], [5000, "5k_15k"], [15000, "5k_15k"], [40000, "15k_50k"], [100000, "50k_plus"]];
    let prev = null;
    for (const [N, band] of maps) {
      const q = ui.run(presetUiState(sim, preset, N), { draws: 50 });
      const fallback = preset === "homegrown" && N > 15000;
      const expected = (fallback ? "city" : aliases[preset]) + "__" + band;
      const m = q.det.calibrationV2Meta;
      assert(m && m.selected_template === expected,
        "UI preset " + preset + " N=" + N + " selects " + expected + " (got " + (m && m.selected_template) + ")");
      assert(q.mcOptions && q.mcOptions.calibrationV2 === true && q.mcOptions.event_type === q.options.event_type && q.mc.conformal,
        "UI Monte Carlo uses the same Calibration v2 inputs for " + preset + " N=" + N);
      if (fallback) {
        assert(m.out_of_range && m.confidence === "low" && m.warnings.some((w) => w.startsWith("out_of_range:") && w.includes("falling back")),
          "UI homegrown fallback at " + N + " is low confidence and warns out_of_range");
      }
      if (N === 100000) {
        assert(m.out_of_range && m.warnings.some((w) => w.startsWith("out_of_range:")), "UI " + preset + " N=100000 warns out_of_range");
      }
      if (prev != null) assert(q.det.total_opex + 0.01 >= prev, "UI " + preset + " expenses do not decrease at N=" + N);
      prev = q.det.total_opex;
    }
    const off = ui.run(Object.assign(presetUiState(sim, preset, 40000), { calibrationV2Enabled: false }), { draws: 20 });
    assert(!off.det.calibrationV2Meta && off.options.event_type === undefined && off.mcOptions.calibrationV2 !== true,
      "UI toggle off leaves default path for " + preset);
    const onAgain = ui.run(Object.assign(presetUiState(sim, preset, 7888)), false);
    const offAnchor = loadUi(sim).run(Object.assign(presetUiState(sim, preset, 7888), { calibrationV2Enabled: false }), false);
    assert(Math.abs(onAgain.det.total_opex - offAnchor.det.total_opex) < 0.01 && Math.abs(onAgain.det.K47 - offAnchor.det.K47) < 0.01,
      "UI preset " + preset + " preserves N=7888 anchor through the UI wizard");
  }

  const aliasUi = loadUi(sim);
  for (const [alias, expected] of [["camping", "remote_city"], ["multi-day", "multiday_camping"], ["city", "city"]]) {
    const q = aliasUi.run(presetUiState(sim, alias, 40000), false);
    assert(q.det.calibrationV2Meta.selected_template === expected + "__15k_50k", "UI alias " + alias + " maps to " + expected);
  }
  for (const t of ["conference", "film", "food_wine", "road_race"]) {
    const q = loadUi(sim).run(Object.assign(presetUiState(sim, "multiday_camping", 5000), { calibrationV2Type: t }), false);
    assert(q.det.calibrationV2Meta.selected_template === t + "__draft", "UI template selector chooses draft " + t);
    const inferred = loadUi(sim).run(Object.assign(presetUiState(sim, "multiday_camping", 5000), { festType: t }), false);
    assert(inferred.det.calibrationV2Meta.selected_template === t + "__draft", "UI profile type chooses draft " + t);
  }

  const custom = loadUi(sim);
  const c1 = custom.run(presetUiState(sim, "city", 40000), false);
  const c2 = custom.run({
    showDays: 4, calibrationV2Stages: 5, calibrationV2Hours: 8,
    calibrationV2Paid: 38000, calibrationV2Comps: 1000, calibrationV2Unique: 39000, peakOccupancy: 30000,
  }, { draws: 50 });
  const cm = c2.det.calibrationV2Meta;
  assert(cm.show_days === 4 && cm.stages === 5 && c2.options.hours_per_day === 8 && c2.det.total_opex > c1.det.total_opex,
    "UI passes show days, stages and hours per day");
  assert(cm.attendance_basis.paid_tickets === 38000 && cm.attendance_basis.comps === 1000 &&
    cm.attendance_basis.unique_attendees === 39000 && cm.attendance_basis.peak_occupancy === 30000,
    "UI passes paid tickets, comps, unique attendees and peak occupancy");
  const dateUi = loadUi(sim).run(Object.assign(presetUiState(sim, "city", 40000), { showDays: "", startDate: "2027-06-01", endDate: "2027-06-02" }), false);
  assert(dateUi.det.calibrationV2Meta.show_days === 2, "UI derives show days from event dates when Show days is blank");

  // Preset patch alone (without an explicit type) must also identify the preset.
  for (const preset of ["city", "homegrown", "remote_city"]) {
    const res = P.resolve({ event_type: preset, lineup_status: "zero" }, sim.model);
    const d = E.compute(sim.model, { preset: res.patch, N: 10000, calibrationV2: true });
    assert(d.calibrationV2Meta.selected_template === preset + "__5k_15k", "Engine infers template type from " + preset + " preset patch");
  }

  // Every type: expenses must be non-decreasing from 1,000 to 100,000, including template boundaries.
  const ns = new Set();
  for (let n = 1000; n <= 100000; n += 1000) ns.add(n);
  for (const b of [5000, 7888, 10000, 15000, 15001, 20000, 25000, 50000, 52000, 65000, 76000, 100000]) {
    ns.add(b - 1); ns.add(b); ns.add(b + 1);
  }
  const scan = [...ns].filter((n) => n >= 1000 && n <= 100000).sort((a, b) => a - b);
  for (const type of ["multiday_camping", "city", "homegrown", "remote_city", "conference", "film", "food_wine", "road_race"]) {
    for (const [days, stages] of [[3, 3], [1, 2], [5, 7]]) {
      const res = P.resolve({ event_type: type, lineup_status: "zero" }, sim.model);
      let prev = null;
      let bad = null;
      for (const N of scan) {
        const d = E.compute(sim.model, Object.assign({}, res.options, {
          preset: res.patch, N, show_days: days, stages, event_type: type, calibrationV2: true,
        }));
        if (prev && d.total_opex < prev.total_opex - 0.01) { bad = { before: prev, after: d }; break; }
        prev = d;
      }
      if (bad) console.error(type, days, stages, bad.before.N, bad.before.total_opex, "->", bad.after.N, bad.after.total_opex);
      assert(!bad, "Monotonic expenses 1k-100k for " + type + " (" + days + " days, " + stages + " stages)");
    }
  }

  // Above the upper bound, costs equal or exceed the cost at the top in-range value.
  for (const [type, top] of [["multiday_camping", 76000], ["city", 76000], ["homegrown", 76000], ["remote_city", 76000],
    ["conference", 5000], ["film", 15000], ["food_wine", 10000], ["road_race", 25000]]) {
    const res = P.resolve({ event_type: type, lineup_status: "zero" }, sim.model);
    const baseOpts = Object.assign({}, res.options, { preset: res.patch, show_days: 3, stages: 3, event_type: type, calibrationV2: true });
    const atTop = E.compute(sim.model, Object.assign({}, baseOpts, { N: top }));
    const above = E.compute(sim.model, Object.assign({}, baseOpts, { N: 100000 }));
    assert(above.total_opex + 0.01 >= atTop.total_opex && above.calibrationV2Meta.out_of_range &&
      above.calibrationV2Meta.warnings.some((w) => w.startsWith("out_of_range:")),
      type + " above its range is never cheaper than N=" + top + " and warns out_of_range");
  }
}

console.log("ALL CALIBRATION V2 CHECKS PASSED");
