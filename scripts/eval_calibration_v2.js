#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { loadSim, runScenario, band, sizeBand } = require("./lib/sim_node");
const { configure } = require("./lib/snapshots");

const root = path.resolve(__dirname, "..");
const sim = loadSim(root);
const C = require(path.join(root, "js/calibration_v2.js"));
const snapDir = path.join(root, "data/snapshots");
const snapshots = fs.readdirSync(snapDir).filter((f) => f.endsWith(".json") && !f.startsWith("example-")).sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(snapDir, f), "utf8")));

const N0 = 7888, D0 = 3, S0 = 3;
const deptList = ["talent", "production", "site", "staff", "marketing", "ticketing", "misc", "pre_production"];
const useDaysMap = { production: true, site: true, staff: true };
const dStagesMap = { talent: 0.15, production: 0.20, site: 0, staff: 0, marketing: 0, ticketing: 0, misc: 0, pre_production: 0, annual_ops: 0 };

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN; }
function median(arr) {
  if (!arr.length) return NaN;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function p90p10Ratio(b) {
  if (!(b.p10 > 0) || !(b.p90 > 0)) return NaN;
  return b.p90 / b.p10;
}

// Extract clean row objects for LOO fitting against preset-at-N0 bases (matches shipped engine)
const rows = snapshots.map((s) => {
  const cfg = configure(s, sim);
  const mStg = (s.notes || "").match(/(\d+)\s*stages?/i);
  const stages = mStg ? Number(mStg[1]) : (cfg.N >= 50000 ? 5 : cfg.N >= 30000 ? 4 : 3);
  const presetEt = cfg.config.preset_event_type || "multiday_camping";
  const baseAtN0 = sim.E.compute(sim.model, { preset: cfg.opts.preset || null, N: N0 }).departments;
  const wiz = cfg.opts.wizard || {};
  const campMult = (wiz.camping === true || wiz.camping === "on" || wiz.camping === "yes") ? 1.1 : 1.0;
  const wizMult = { site: campMult, annual_ops: campMult };
  return {
    s, cfg, N: cfg.N, days: cfg.config.show_days || 2, stages,
    et: presetEt, baseAtN0, wizMult,
    seg: `${s.event_type} × ${sizeBand(cfg.N)}`,
  };
});

function fitParams(train) {
  const out = {};
  const types = ["city", "multiday_camping", "remote_city"];
  const lambda = 3;
  for (const dept of deptList) {
    const pts = train.filter((r) => r.s.budget && r.s.budget.departments && r.s.budget.departments[dept] > 0);
    const dStg = dStagesMap[dept] || 0;
    const xN = pts.map((r) => Math.log(r.N / N0));
    const xD = pts.map((r) => Math.log(r.days / D0));
    const y = pts.map((r) => {
      const wm = r.wizMult[dept] || 1.0;
      const b0 = r.baseAtN0[dept] * wm;
      return Math.log(r.s.budget.departments[dept] / b0) - dStg * Math.log(r.stages / S0);
    });
    let bPool = 1.0, cDays = 0.0;
    const sNN = xN.reduce((a, x) => a + x * x, 0);
    if (!useDaysMap[dept]) {
      bPool = xN.reduce((a, x, i) => a + x * y[i], 0) / sNN;
    } else {
      const sDD = xD.reduce((a, x) => a + x * x, 0);
      const sND = xN.reduce((a, x, i) => a + x * xD[i], 0);
      const sNy = xN.reduce((a, x, i) => a + x * y[i], 0);
      const sDy = xD.reduce((a, x, i) => a + x * y[i], 0);
      const det = sNN * sDD - sND * sND;
      if (Math.abs(det) > 1e-9) {
        cDays = Math.max(0, Math.min(0.6, (sNN * sDy - sND * sNy) / det));
        bPool = xN.reduce((a, x, i) => a + x * (y[i] - cDays * xD[i]), 0) / sNN;
      }
    }
    const bByType = {};
    for (const t of types) {
      const idxs = pts.map((r, i) => (r.et === t ? i : -1)).filter((i) => i >= 0);
      if (!idxs.length) { bByType[t] = bPool; continue; }
      const num = idxs.reduce((a, i) => a + xN[i] * (y[i] - cDays * xD[i]), 0);
      const den = idxs.reduce((a, i) => a + xN[i] * xN[i], 0);
      const bRaw = num / den;
      bByType[t] = (idxs.length * bRaw + lambda * bPool) / (idxs.length + lambda);
    }
    bByType.homegrown = bPool;
    out[dept] = { bPool, bByType, cDays, dStages: dStg };
  }
  out.annual_ops = C.PARAMS.annual_ops;
  return out;
}

// Run BOTH baseline and shipped-engine calibrationV2 (with LOO-fitted params passed into the real engine)
const perSnap = rows.map((r, idx) => {
  const train = rows.filter((_, j) => j !== idx);
  const looParams = fitParams(train);
  const runBase = runScenario(sim, r.cfg.opts, { draws: 1000, seed: 42 });
  const v2Opts = Object.assign({}, r.cfg.opts, {
    calibrationV2: true,
    show_days: r.days,
    stages: r.stages,
    event_type: r.et,
    calibrationV2Params: looParams,
  });
  const runV2 = runScenario(sim, v2Opts, { draws: 1000, seed: 42 });

  // Talent MC bands directly from shipped MC draws
  const baseMc = sim.MC.run(sim.model, r.cfg.opts, { draws: 1000, seed: 42 });
  const v2Mc = sim.MC.run(sim.model, v2Opts, { draws: 1000, seed: 42 });
  const baseTalBand = band(baseMc.drawsDetail.map((d) => runBase.det.departments.talent * d.shocks.talentMult));
  const v2TalBand = band(v2Mc.drawsDetail.map((d) => runV2.det.departments.talent * d.shocks.talentMult));
  return { r, runBase, runV2, baseTalBand, v2TalBand };
});

// True CQR signed conformity scores: E_i = max((rawP10_i - y_i)/scale_i, (y_i - rawP90_i)/scale_i)
const scoreLists = { total_expenses: [], talent: [], revenue: [], ticket_revenue: [] };
for (const p of perSnap) {
  const b = p.r.s.budget || {}, rev = p.r.s.revenue || {};
  if (b.total_expenses > 0) {
    scoreLists.total_expenses.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.expenses, b.total_expenses) });
  }
  if (b.departments && b.departments.talent > 0) {
    scoreLists.talent.push({ id: p.r.s.id, score: C.cqrLogScore(p.v2TalBand, b.departments.talent) });
  }
  const v2Gross = p.runV2.det.K22 + (p.runV2.det.ancTotal || 0) + (p.runV2.det.sponsors_booths_income || 0);
  if (rev.gross > 0) {
    scoreLists.revenue.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.revenue, rev.gross) });
  }
  const actTkt = rev.by_stream && rev.by_stream.tickets;
  if (actTkt > 0) {
    scoreLists.ticket_revenue.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.ticket_revenue, actTkt) });
  }
}

function looCqrQ(metric, excludeId, alpha = 0.20) {
  const arr = scoreLists[metric].filter((x) => x.id !== excludeId).map((x) => x.score);
  // Clamp at >= 0 so we never shrink raw MC bands below their intrinsic stochastic spread
  return Math.max(0, C.conformalQuantile(arr, alpha));
}
function fullCqrQ(metric, alpha = 0.20) {
  return Math.max(0, C.conformalQuantile(scoreLists[metric].map((x) => x.score), alpha));
}

const baseAllApes = [], v2AllApes = [];
const baseByField = {}, v2ByField = {};
const baseBySeg = {}, v2BySeg = {};
const covByMetric = {};
const widthByMetric = {};
function addErr(map, k, v) { if (!map[k]) map[k] = []; map[k].push(v); }
function trackBand(metric, actual, rawBaseBand, rawV2Band, cqrBand) {
  if (!covByMetric[metric]) covByMetric[metric] = { baseIn: 0, rawIn: 0, cqrIn: 0, n: 0 };
  if (!widthByMetric[metric]) widthByMetric[metric] = { rawRatios: [], cqrRatios: [] };
  const c = covByMetric[metric];
  c.n++;
  if (actual >= rawBaseBand.p10 && actual <= rawBaseBand.p90) c.baseIn++;
  if (actual >= rawV2Band.p10 && actual <= rawV2Band.p90) c.rawIn++;
  if (actual >= cqrBand.p10 && actual <= cqrBand.p90) c.cqrIn++;
  const rr = p90p10Ratio(rawV2Band);
  const cr = p90p10Ratio(cqrBand);
  if (Number.isFinite(rr)) widthByMetric[metric].rawRatios.push(rr);
  if (Number.isFinite(cr)) widthByMetric[metric].cqrRatios.push(cr);
}

for (const p of perSnap) {
  const s = p.r.s, b = s.budget || {}, rev = s.revenue || {};
  const seg = p.r.seg;

  for (const d of deptList) {
    const act = b.departments && b.departments[d];
    if (!(act > 0)) continue;
    const apeB = Math.abs(p.runBase.det.departments[d] - act) / act * 100;
    const apeV = Math.abs(p.runV2.det.departments[d] - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "dept:" + d, apeB); addErr(v2ByField, "dept:" + d, apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    if (d === "talent") {
      const q = looCqrQ("talent", s.id);
      const cqrBand = C.conformalizeBand(p.v2TalBand, p.runV2.det.departments.talent, "talent", q);
      trackBand("talent", act, p.baseTalBand, p.v2TalBand, cqrBand);
    }
  }
  if (b.total_expenses > 0) {
    const act = b.total_expenses;
    const apeB = Math.abs(p.runBase.det.total_opex - act) / act * 100;
    const apeV = Math.abs(p.runV2.det.total_opex - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "total_expenses", apeB); addErr(v2ByField, "total_expenses", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    const q = looCqrQ("total_expenses", s.id);
    const cqrBand = C.conformalizeBand(p.runV2.bands.expenses, p.runV2.det.total_opex, "total_expenses", q);
    trackBand("total_expenses", act, p.runBase.bands.expenses, p.runV2.bands.expenses, cqrBand);
  }
  const baseGross = p.runBase.det.K22 + (p.runBase.det.ancTotal || 0) + (p.runBase.det.sponsors_booths_income || 0);
  const v2Gross = p.runV2.det.K22 + (p.runV2.det.ancTotal || 0) + (p.runV2.det.sponsors_booths_income || 0);
  if (rev.gross > 0) {
    const act = rev.gross;
    const apeB = Math.abs(baseGross - act) / act * 100;
    const apeV = Math.abs(v2Gross - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "revenue:gross", apeB); addErr(v2ByField, "revenue:gross", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    const q = looCqrQ("revenue", s.id);
    const cqrBand = C.conformalizeBand(p.runV2.bands.revenue, v2Gross, "revenue", q);
    trackBand("revenue", act, p.runBase.bands.revenue, p.runV2.bands.revenue, cqrBand);
  }
  const actTkt = rev.by_stream && rev.by_stream.tickets;
  if (actTkt > 0) {
    const apeB = Math.abs(p.runBase.det.K22 - actTkt) / actTkt * 100;
    const apeV = Math.abs(p.runV2.det.K22 - actTkt) / actTkt * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "revenue:tickets", apeB); addErr(v2ByField, "revenue:tickets", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    const q = looCqrQ("ticket_revenue", s.id);
    const cqrBand = C.conformalizeBand(p.runV2.bands.ticket_revenue, p.runV2.det.K22, "ticket_revenue", q);
    trackBand("ticket_revenue", actTkt, p.runBase.bands.ticket_revenue, p.runV2.bands.ticket_revenue, cqrBand);
  }
}

let totBaseIn = 0, totRawIn = 0, totCqrIn = 0, totN = 0;
const allRawRatios = [], allCqrRatios = [];
const coverageSummary = {};
for (const m of Object.keys(covByMetric)) {
  const c = covByMetric[m], w = widthByMetric[m];
  totBaseIn += c.baseIn; totRawIn += c.rawIn; totCqrIn += c.cqrIn; totN += c.n;
  allRawRatios.push(...w.rawRatios);
  allCqrRatios.push(...w.cqrRatios);
  coverageSummary[m] = {
    n: c.n,
    main_hits: `${c.baseIn}/${c.n}`,
    main_pct: Number(((c.baseIn / c.n) * 100).toFixed(1)),
    v2_raw_hits: `${c.rawIn}/${c.n}`,
    v2_raw_pct: Number(((c.rawIn / c.n) * 100).toFixed(1)),
    v2_cqr_hits: `${c.cqrIn}/${c.n}`,
    v2_cqr_pct: Number(((c.cqrIn / c.n) * 100).toFixed(1)),
    raw_median_p90_p10: Number(median(w.rawRatios).toFixed(2)),
    cqr_median_p90_p10: Number(median(w.cqrRatios).toFixed(2)),
    full_sample_q_log: Number(fullCqrQ(m).toFixed(3)),
  };
}

// Opt-in grid sanity check: 4 event types x N = 1k, 5k, 15k, 40k
const gridTypes = ["multiday_camping", "city", "homegrown", "remote_city"];
const gridNs = [1000, 5000, 15000, 40000];
const grid = [];
for (const et of gridTypes) {
  const res = sim.P.resolve({ event_type: et, lineup_status: "zero" }, sim.model);
  for (const N of gridNs) {
    const stages = N >= 40000 ? 4 : N >= 15000 ? 3 : N >= 5000 ? 2 : 1;
    const baseOpts = Object.assign({}, res.options, { preset: res.patch, N, show_days: 3, stages, event_type: et });
    const v2Opts = Object.assign({}, baseOpts, { calibrationV2: true });
    const rBase = runScenario(sim, baseOpts, { draws: 500, seed: 42 });
    const rV2 = runScenario(sim, v2Opts, { draws: 500, seed: 42 });
    grid.push({
      event_type: et,
      N,
      base_opex: Math.round(rBase.det.total_opex),
      v2_opex: Math.round(rV2.det.total_opex),
      base_net_p50: Math.round(rBase.mc.P50),
      v2_net_p50: Math.round(rV2.mc.P50),
      base_pProfit_pct: Number((rBase.mc.pProfit * 100).toFixed(1)),
      v2_pProfit_pct: Number((rV2.mc.pProfit * 100).toFixed(1)),
    });
  }
}

const out = {
  snapshots_scored: rows.length,
  fields_scored: baseAllApes.length,
  overall: {
    main_mape: Number(mean(baseAllApes).toFixed(1)),
    v2_loo_mape: Number(mean(v2AllApes).toFixed(1)),
    main_median_ape: Number(median(baseAllApes).toFixed(1)),
    v2_loo_median_ape: Number(median(v2AllApes).toFixed(1)),
    main_p10_p90_coverage_pct: Number(((totBaseIn / totN) * 100).toFixed(1)),
    main_p10_p90_hits: `${totBaseIn}/${totN}`,
    v2_raw_p10_p90_coverage_pct: Number(((totRawIn / totN) * 100).toFixed(1)),
    v2_raw_p10_p90_hits: `${totRawIn}/${totN}`,
    v2_cqr_loo_coverage_pct: Number(((totCqrIn / totN) * 100).toFixed(1)),
    v2_cqr_loo_hits: `${totCqrIn}/${totN}`,
    raw_median_p90_p10: Number(median(allRawRatios).toFixed(2)),
    cqr_median_p90_p10: Number(median(allCqrRatios).toFixed(2)),
  },
  coverage_by_metric: coverageSummary,
  by_field: Object.keys(baseByField).map((f) => ({
    field: f,
    n: baseByField[f].length,
    main_mape: Number(mean(baseByField[f]).toFixed(1)),
    v2_loo_mape: Number(mean(v2ByField[f]).toFixed(1)),
    delta_pp: Number((mean(v2ByField[f]) - mean(baseByField[f])).toFixed(1)),
  })),
  by_segment: Object.keys(baseBySeg).sort().map((seg) => ({
    segment: seg,
    fields: baseBySeg[seg].length,
    main_mape: Number(mean(baseBySeg[seg]).toFixed(1)),
    v2_loo_mape: Number(mean(v2BySeg[seg]).toFixed(1)),
    delta_pp: Number((mean(v2BySeg[seg]) - mean(baseBySeg[seg])).toFixed(1)),
  })),
  grid,
};

console.log(JSON.stringify(out, null, 2));
