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
const snapshots = fs.readdirSync(snapDir)
  .filter((f) => f.endsWith(".json") && !f.startsWith("example-"))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(snapDir, f), "utf8")));

const N0 = 7888, D0 = 3, S0 = 3, N_REF = C.N_REF_LARGE;
const deptList = ["talent", "production", "site", "staff", "marketing", "ticketing", "misc", "pre_production"];
const useDaysMap = { production: true, site: true, staff: true };
const dStagesMap = { talent: 0.15, production: 0.20, site: 0, staff: 0, marketing: 0, ticketing: 0, misc: 0, pre_production: 0 };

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
/** 95% Wilson score binomial confidence interval (in %). */
function wilsonCI(k, n, z = 1.959964) {
  if (!(n > 0)) return [NaN, NaN];
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Number((Math.max(0, center - half) * 100).toFixed(1)), Number((Math.min(1, center + half) * 100).toFixed(1))];
}

// Prepare rows from all 17 Grade D Muse snapshots
const rows = snapshots.map((s) => {
  const cfg = configure(s, sim);
  const mStg = (s.notes || "").match(/(\d+)\s*stages?/i);
  const stages = mStg ? Number(mStg[1]) : (cfg.N >= 50000 ? 5 : cfg.N >= 30000 ? 4 : 3);
  const presetEt = cfg.config.preset_event_type || "multiday_camping";
  const baseAtN0 = sim.E.compute(sim.model, { preset: cfg.opts.preset || null, N: N0 }).departments;
  const wiz = cfg.opts.wizard || {};
  const campMult = (wiz.camping === true || wiz.camping === "on" || wiz.camping === "yes") ? 1.1 : 1.0;
  return {
    s, cfg, N: cfg.N, days: cfg.config.show_days || 2, stages,
    et: presetEt, baseAtN0, wizMult: { site: campMult, annual_ops: campMult },
    seg: `${s.event_type} × ${sizeBand(cfg.N)}`,
  };
});

// 1. Free OLS vs Anchored slope diagnostic (3rd brain point 3)
function slopeComparison() {
  const out = [];
  for (const d of [...deptList, "total_expenses"]) {
    const pts = rows.filter((r) => d === "total_expenses" ? (r.s.budget && r.s.budget.total_expenses > 0) : (r.s.budget && r.s.budget.departments && r.s.budget.departments[d] > 0));
    const xs = pts.map((r) => Math.log(r.N / N0));
    const ys = pts.map((r) => {
      const act = d === "total_expenses" ? r.s.budget.total_expenses : r.s.budget.departments[d];
      const b0 = d === "total_expenses" ? 1210666.5716 : r.baseAtN0[d] * (r.wizMult[d] || 1);
      return Math.log(act / b0);
    });
    const bAnchored = xs.reduce((s, x, i) => s + x * ys[i], 0) / xs.reduce((s, x) => s + x * x, 0);
    const mx = mean(xs), my = mean(ys);
    const bFree = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    const aFree = my - bFree * mx;
    out.push({
      line: d,
      n: pts.length,
      anchored_slope_thru_7888: Number(bAnchored.toFixed(3)),
      free_ols_slope: Number(bFree.toFixed(3)),
      free_intercept_mult_at_7888: Number(Math.exp(aFree).toFixed(2)),
    });
  }
  return out;
}

// 2. Unanchored template fit for LOO cross-validation (matches LARGE_TEMPLATE_PARAMS structure)
function fitLargeTemplate(train) {
  const out = {};
  const types = ["city", "multiday_camping", "remote_city"];
  const lambda = 3;
  for (const d of deptList) {
    const pts = train.filter((r) => r.s.budget && r.s.budget.departments && r.s.budget.departments[d] > 0);
    const dS = dStagesMap[d] || 0;
    const xN = pts.map((r) => Math.log(r.N / N_REF));
    const xD = pts.map((r) => Math.log(r.days / D0));
    const y = pts.map((r) => Math.log(r.s.budget.departments[d] / (r.wizMult[d] || 1)) - dS * Math.log(r.stages / S0));
    const mxN = mean(xN), mxD = mean(xD), my = mean(y);
    let b = 1.0, c = 0.0;
    const sNN = xN.reduce((s, x) => s + (x - mxN) ** 2, 0);
    if (!useDaysMap[d]) {
      const sNy = xN.reduce((s, x, i) => s + (x - mxN) * (y[i] - my), 0);
      b = Math.max(0.4, Math.min(1.3, sNy / sNN));
    } else {
      const sDD = xD.reduce((s, x) => s + (x - mxD) ** 2, 0);
      const sND = xN.reduce((s, x, i) => s + (x - mxN) * (xD[i] - mxD), 0);
      const sNy = xN.reduce((s, x, i) => s + (x - mxN) * (y[i] - my), 0);
      const sDy = xD.reduce((s, x, i) => s + (x - mxD) * (y[i] - my), 0);
      const det = sNN * sDD - sND * sND;
      if (Math.abs(det) > 1e-9) {
        c = Math.max(0, Math.min(0.6, (sNN * sDy - sND * sNy) / det));
        b = Math.max(0.4, Math.min(1.3, (sNy - c * sND) / sNN));
      }
    }
    const aPool = mean(y.map((yi, i) => yi - b * xN[i] - c * xD[i]));
    const baseByType = {};
    for (const t of types) {
      const idxs = pts.map((r, i) => (r.et === t ? i : -1)).filter((i) => i >= 0);
      if (!idxs.length) { baseByType[t] = Math.exp(aPool); continue; }
      const aRaw = mean(idxs.map((i) => y[i] - b * xN[i] - c * xD[i]));
      baseByType[t] = Math.exp((idxs.length * aRaw + lambda * aPool) / (idxs.length + lambda));
    }
    out[d] = { basePool: Math.exp(aPool), baseByType, bWithin: b, cDays: c, dStages: dS };
  }
  out.annual_ops = C.LARGE_TEMPLATE_PARAMS.annual_ops;
  return out;
}

// 3. Run shipped engine (baseline + LOO Calibration v2) on all 17 snapshots
const perSnap = rows.map((r, idx) => {
  const train = rows.filter((_, j) => j !== idx);
  const looParams = fitLargeTemplate(train);
  const runBase = runScenario(sim, r.cfg.opts, { draws: 1000, seed: 42 });
  const v2Opts = Object.assign({}, r.cfg.opts, {
    calibrationV2: true,
    show_days: r.days,
    stages: r.stages,
    event_type: r.et,
    calibrationV2Params: looParams,
  });
  const runV2 = runScenario(sim, v2Opts, { draws: 1000, seed: 42 });
  const baseMc = sim.MC.run(sim.model, r.cfg.opts, { draws: 1000, seed: 42 });
  const v2Mc = sim.MC.run(sim.model, v2Opts, { draws: 1000, seed: 42 });
  const baseTalBand = band(baseMc.drawsDetail.map((d) => runBase.det.departments.talent * d.shocks.talentMult));
  const v2TalBand = band(v2Mc.drawsDetail.map((d) => runV2.det.departments.talent * d.shocks.talentMult));
  return { r, runBase, runV2, baseTalBand, v2TalBand };
});

// 4. Signed log-CQR conformity scores: E_i = max(ln(P10_i / y_i), ln(y_i / P90_i))
const scoreLists = { total_expenses: [], talent: [], revenue: [], ticket_revenue: [] };
for (const p of perSnap) {
  const b = p.r.s.budget || {}, rev = p.r.s.revenue || {};
  if (b.total_expenses > 0) {
    scoreLists.total_expenses.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.expenses, b.total_expenses) });
  }
  if (b.departments && b.departments.talent > 0) {
    scoreLists.talent.push({ id: p.r.s.id, score: C.cqrLogScore(p.v2TalBand, b.departments.talent) });
  }
  if (rev.gross > 0) {
    scoreLists.revenue.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.revenue, rev.gross) });
  }
  const actTkt = rev.by_stream && rev.by_stream.tickets;
  if (actTkt > 0) {
    scoreLists.ticket_revenue.push({ id: p.r.s.id, score: C.cqrLogScore(p.runV2.bands.ticket_revenue, actTkt) });
  }
}

const baseAllApes = [], v2AllApes = [];
const baseByField = {}, v2ByField = {};
const baseBySeg = {}, v2BySeg = {};
const covByMetric = {}, widthByMetric = {};
const perFestivalCov = [];
function addErr(map, k, v) { if (!map[k]) map[k] = []; map[k].push(v); }
function trackBand(metric, actual, rawBaseBand, rawV2Band, cqrBand) {
  if (!covByMetric[metric]) covByMetric[metric] = { baseIn: 0, rawIn: 0, cqrIn: 0, n: 0 };
  if (!widthByMetric[metric]) widthByMetric[metric] = { rawRatios: [], cqrRatios: [] };
  const c = covByMetric[metric];
  c.n++;
  const bIn = actual >= rawBaseBand.p10 && actual <= rawBaseBand.p90;
  const rIn = actual >= rawV2Band.p10 && actual <= rawV2Band.p90;
  const qIn = actual >= cqrBand.p10 && actual <= cqrBand.p90;
  if (bIn) c.baseIn++;
  if (rIn) c.rawIn++;
  if (qIn) c.cqrIn++;
  const rr = p90p10Ratio(rawV2Band), cr = p90p10Ratio(cqrBand);
  if (Number.isFinite(rr)) widthByMetric[metric].rawRatios.push(rr);
  if (Number.isFinite(cr)) widthByMetric[metric].cqrRatios.push(cr);
  return { bIn, rIn, qIn };
}

for (const p of perSnap) {
  const s = p.r.s, b = s.budget || {}, rev = s.revenue || {};
  const seg = p.r.seg;
  let festN = 0, festCqrIn = 0, festRawIn = 0;

  for (const d of deptList) {
    const act = b.departments && b.departments[d];
    if (!(act > 0)) continue;
    const apeB = Math.abs(p.runBase.det.departments[d] - act) / act * 100;
    const apeV = Math.abs(p.runV2.det.departments[d] - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "dept:" + d, apeB); addErr(v2ByField, "dept:" + d, apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    if (d === "talent") {
      const trScores = scoreLists.talent.filter((x) => x.id !== s.id).map((x) => x.score);
      const cqrBand = C.conformalizeBand(p.v2TalBand, p.runV2.det.departments.talent, "talent", trScores, 0.20);
      const hit = trackBand("talent", act, p.baseTalBand, p.v2TalBand, cqrBand);
      festN++; if (hit.qIn) festCqrIn++; if (hit.rIn) festRawIn++;
    }
  }
  if (b.total_expenses > 0) {
    const act = b.total_expenses;
    const apeB = Math.abs(p.runBase.det.total_opex - act) / act * 100;
    const apeV = Math.abs(p.runV2.det.total_opex - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "total_expenses", apeB); addErr(v2ByField, "total_expenses", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    const trScores = scoreLists.total_expenses.filter((x) => x.id !== s.id).map((x) => x.score);
    const cqrBand = C.conformalizeBand(p.runV2.bands.expenses, p.runV2.det.total_opex, "total_expenses", trScores, 0.20);
    const hit = trackBand("total_expenses", act, p.runBase.bands.expenses, p.runV2.bands.expenses, cqrBand);
    festN++; if (hit.qIn) festCqrIn++; if (hit.rIn) festRawIn++;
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
    const trScores = scoreLists.revenue.filter((x) => x.id !== s.id).map((x) => x.score);
    const cqrBand = C.conformalizeBand(p.runV2.bands.revenue, v2Gross, "revenue", trScores, 0.20);
    const hit = trackBand("revenue", act, p.runBase.bands.revenue, p.runV2.bands.revenue, cqrBand);
    festN++; if (hit.qIn) festCqrIn++; if (hit.rIn) festRawIn++;
  }
  const actTkt = rev.by_stream && rev.by_stream.tickets;
  if (actTkt > 0) {
    const apeB = Math.abs(p.runBase.det.K22 - actTkt) / actTkt * 100;
    const apeV = Math.abs(p.runV2.det.K22 - actTkt) / actTkt * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "revenue:tickets", apeB); addErr(v2ByField, "revenue:tickets", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    const trScores = scoreLists.ticket_revenue.filter((x) => x.id !== s.id).map((x) => x.score);
    const cqrBand = C.conformalizeBand(p.runV2.bands.ticket_revenue, p.runV2.det.K22, "ticket_revenue", trScores, 0.20);
    const hit = trackBand("ticket_revenue", actTkt, p.runBase.bands.ticket_revenue, p.runV2.bands.ticket_revenue, cqrBand);
    festN++; if (hit.qIn) festCqrIn++; if (hit.rIn) festRawIn++;
  }
  perFestivalCov.push({
    id: s.id,
    template: p.runV2.det.calibrationV2Meta.selected_template,
    fields: festN,
    raw_hits: festRawIn,
    cqr_hits: festCqrIn,
    fully_covered: festCqrIn === festN,
  });
}

let totBaseIn = 0, totRawIn = 0, totCqrIn = 0, totN = 0;
const allRawRatios = [], allCqrRatios = [];
const coverageSummary = {};
const computedScoreArrays = {};
for (const m of Object.keys(covByMetric)) {
  const c = covByMetric[m], w = widthByMetric[m];
  totBaseIn += c.baseIn; totRawIn += c.rawIn; totCqrIn += c.cqrIn; totN += c.n;
  allRawRatios.push(...w.rawRatios);
  allCqrRatios.push(...w.cqrRatios);
  const sortedScores = scoreLists[m].map((x) => Number(x.score.toFixed(4))).sort((a, b) => a - b);
  computedScoreArrays[m] = sortedScores;
  const qFull = Math.max(0, C.conformalQuantile(sortedScores, 0.20));
  coverageSummary[m] = {
    n: c.n,
    main_hits: `${c.baseIn}/${c.n}`,
    main_pct: Number(((c.baseIn / c.n) * 100).toFixed(1)),
    v2_raw_hits: `${c.rawIn}/${c.n}`,
    v2_raw_pct: Number(((c.rawIn / c.n) * 100).toFixed(1)),
    v2_cqr_hits: `${c.cqrIn}/${c.n}`,
    v2_cqr_pct: Number(((c.cqrIn / c.n) * 100).toFixed(1)),
    v2_cqr_wilson_95_ci: wilsonCI(c.cqrIn, c.n),
    raw_median_p90_p10: Number(median(w.rawRatios).toFixed(2)),
    cqr_median_p90_p10: Number(median(w.cqrRatios).toFixed(2)),
    full_sample_q_log: Number(qFull.toFixed(4)),
    full_sample_mult: Number(Math.exp(qFull).toFixed(2)),
  };
}
const festFullCount = perFestivalCov.filter((x) => x.fully_covered).length;

// 5. Opt-in 5-size grid: N = 1k, 5k, 15k, 40k, 100k x 4 festival types
const gridTypes = ["multiday_camping", "city", "homegrown", "remote_city"];
const gridNs = [1000, 5000, 15000, 40000, 100000];
const grid = [];
for (const et of gridTypes) {
  const res = sim.P.resolve({ event_type: et, lineup_status: "zero" }, sim.model);
  for (const N of gridNs) {
    const stages = N >= 50000 ? 5 : N >= 40000 ? 4 : N >= 15000 ? 3 : N >= 5000 ? 2 : 1;
    const baseOpts = Object.assign({}, res.options, { preset: res.patch, N, show_days: 3, stages, event_type: et });
    const v2Opts = Object.assign({}, baseOpts, { calibrationV2: true });
    const rBase = runScenario(sim, baseOpts, { draws: 500, seed: 42 });
    const rV2 = runScenario(sim, v2Opts, { draws: 500, seed: 42 });
    const meta = rV2.det.calibrationV2Meta;
    grid.push({
      event_type: et,
      N,
      selected_template: meta.selected_template,
      status: meta.status,
      confidence: meta.confidence,
      out_of_range: meta.out_of_range,
      n_clamped: meta.n_clamped,
      warnings: meta.warnings,
      base_opex: Math.round(rBase.det.total_opex),
      v2_opex: Math.round(rV2.det.total_opex),
      base_net_p50: Math.round(rBase.mc.P50),
      v2_net_p50: Math.round(rV2.mc.P50),
      base_pProfit_pct: Number((rBase.mc.pProfit * 100).toFixed(1)),
      v2_pProfit_pct: Number((rV2.mc.pProfit * 100).toFixed(1)),
    });
  }
}

// UI-path grid: the same js/app.js readForm()/recalculate()/runMonteCarlo() path as the browser.
const { loadUi, presetUiState } = require("./lib/calibration_ui");
const uiGrid = [];
const uiGridNs = [1000, 5000, 10000, 14900, 15000, 15100, 20000, 25000, 40000, 76000, 100000, 150000];
for (const preset of gridTypes) {
  const ui = loadUi(sim);
  for (const N of uiGridNs) {
    const q = ui.run(presetUiState(sim, preset, N), { draws: 500, seed: 42 });
    const meta = q.det.calibrationV2Meta;
    uiGrid.push({
      preset,
      N,
      selected_template: meta.selected_template,
      status: meta.status,
      confidence: meta.confidence,
      out_of_range: meta.out_of_range,
      warnings: meta.warnings,
      v2_opex: Math.round(q.det.total_opex),
      commercial_weight: meta.commercial_weight,
      profit_blocked: meta.profit_blocked,
      v2_net_p50: meta.profit_blocked ? null : Math.round(q.mc.P50),
      v2_pProfit_pct: meta.profit_blocked ? null : Number((q.mc.pProfit * 100).toFixed(1)),
    });
  }
}

const out = {
  note: "Agreement with Grade D Muse festival estimates (n=17 reconstructed P&Ls, N=20k-76k, not audited books). Experimental opt-in Calibration v2 Template Bank.",
  snapshots_scored: rows.length,
  fields_scored: baseAllApes.length,
  clustering_note: "67 banded fields are clustered within n=17 festivals (3-4 correlated fields per festival); per-festival full-coverage CI reflects independent festival count.",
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
    v2_cqr_overall_wilson_95_ci: wilsonCI(totCqrIn, totN),
    per_festival_fully_covered_hits: `${festFullCount}/${perFestivalCov.length}`,
    per_festival_fully_covered_pct: Number(((festFullCount / perFestivalCov.length) * 100).toFixed(1)),
    per_festival_fully_covered_wilson_95_ci: wilsonCI(festFullCount, perFestivalCov.length),
    raw_median_p90_p10: Number(median(allRawRatios).toFixed(2)),
    cqr_median_p90_p10: Number(median(allCqrRatios).toFixed(2)),
  },
  free_vs_anchored_slopes: slopeComparison(),
  coverage_by_metric: coverageSummary,
  per_festival_coverage: perFestivalCov,
  computed_cqr_scores: computedScoreArrays,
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
  ui_grid: uiGrid,
};

// Regenerate data/benchmarks/calibration_v2_eval.json
fs.writeFileSync(path.join(root, "data/benchmarks/calibration_v2_eval.json"), JSON.stringify(out, null, 2) + "\n", "utf8");
console.log(JSON.stringify(out, null, 2));
