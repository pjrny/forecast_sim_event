#!/usr/bin/env node
"use strict";
const fs = require("fs");
const path = require("path");
const { loadSim, runScenario, band, sizeBand } = require("./lib/sim_node");
const { configure } = require("./lib/snapshots");

const root = path.resolve(__dirname, "..");
const sim = loadSim(root);
const snapDir = path.join(root, "data/snapshots");
const snapshots = fs.readdirSync(snapDir).filter((f) => f.endsWith(".json") && !f.startsWith("example-")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(snapDir, f), "utf8")));

const N0 = 7888, D0 = 3, S0 = 3;
const BASE = {
  talent: 450000, production: 222500, site: 141355, staff: 111000,
  marketing: 81900, ticketing: 61397.813, pre_production: 46150, misc: 69350, annual_ops: 27013.7586,
};

function mean(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN; }
function median(arr) {
  if (!arr.length) return NaN;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const deptList = ["talent", "production", "site", "staff", "marketing", "ticketing", "misc", "pre_production"];
const useDaysMap = { production: true, site: true, staff: true };

// Extract clean row objects for LOO fitting
const rows = snapshots.map((s) => {
  const cfg = configure(s, sim);
  const mStg = (s.notes || "").match(/(\d+)\s*stages?/i);
  const stages = mStg ? Number(mStg[1]) : (cfg.N >= 50000 ? 5 : cfg.N >= 30000 ? 4 : 3);
  const et = s.event_type === "city" ? "city" : "multiday_camping";
  return { s, cfg, N: cfg.N, days: cfg.config.show_days || 2, stages, et, seg: `${s.event_type} × ${sizeBand(cfg.N)}` };
});

function fitLoo(train, dept) {
  const pts = train.filter((r) => r.s.budget && r.s.budget.departments && r.s.budget.departments[dept] > 0);
  const xN = pts.map((r) => Math.log(r.N / N0));
  const xD = pts.map((r) => Math.log(r.days / D0));
  const y = pts.map((r) => Math.log(r.s.budget.departments[dept] / BASE[dept]));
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
  const lambda = 3;
  const bByType = {};
  for (const t of ["city", "multiday_camping"]) {
    const tp = pts.filter((r) => r.et === t);
    if (!tp.length) { bByType[t] = bPool; continue; }
    const bRaw = tp.reduce((a, r) => a + Math.log(r.N / N0) * (Math.log(r.s.budget.departments[dept] / BASE[dept]) - cDays * Math.log(r.days / D0)), 0) /
                 tp.reduce((a, r) => a + Math.log(r.N / N0) ** 2, 0);
    bByType[t] = (tp.length * bRaw + lambda * bPool) / (tp.length + lambda);
  }
  return { bPool, cDays, bByType };
}

// Evaluate BOTH main (baseline) and calibrationV2 (with LOO CV for expenses/depts + LOO CQR for bands)
const baseAllApes = [], v2AllApes = [];
const baseByField = {}, v2ByField = {};
const baseBySeg = {}, v2BySeg = {};
const baseCov = { in: 0, n: 0 }, v2RawCov = { in: 0, n: 0 }, v2CqrCov = { in: 0, n: 0 };

// First pass: collect LOO deterministic predictions and raw MC bands for every snapshot
const perSnap = rows.map((r, idx) => {
  const train = rows.filter((_, j) => j !== idx);
  const runBase = runScenario(sim, r.cfg.opts, { draws: 1000, seed: 42 });
  const v2Opts = Object.assign({}, r.cfg.opts, { calibrationV2: true, show_days: r.days, stages: r.stages, event_type: r.et });
  const runV2 = runScenario(sim, v2Opts, { draws: 1000, seed: 42 });

  // Strict LOO deterministic department predictions
  const looDepts = {};
  let looTotal = 0;
  for (const d of deptList) {
    const fit = fitLoo(train, d);
    const b = fit.bByType[r.et] || fit.bPool;
    let pred = BASE[d] * Math.pow(r.N / N0, b) * Math.pow(r.days / D0, fit.cDays);
    if (d === "ticketing") {
      const ccFloor = 0.03 * runV2.det.K22 + 2.5 * r.N;
      pred = 0.5 * pred + 0.5 * ccFloor;
    }
    looDepts[d] = pred;
    looTotal += pred;
  }
  looTotal += BASE.annual_ops * (r.N / N0);

  // Talent MC band from draws
  const baseTalBand = band(sim.MC.run(sim.model, r.cfg.opts, { draws: 1000, seed: 42 }).drawsDetail.map((d) => runBase.det.departments.talent * d.shocks.talentMult));
  const v2TalBand = band(sim.MC.run(sim.model, v2Opts, { draws: 1000, seed: 42 }).drawsDetail.map((d) => looDepts.talent * d.shocks.talentMult));

  return { r, runBase, runV2, looDepts, looTotal, baseTalBand, v2TalBand };
});

// Compute LOO relative residuals for CQR on the 4 banded metrics: total_expenses, talent, revenue, ticket_revenue
const residLists = { total_expenses: [], talent: [], revenue: [], ticket_revenue: [] };
for (const p of perSnap) {
  const b = p.r.s.budget || {}, rev = p.r.s.revenue || {};
  if (b.total_expenses > 0) residLists.total_expenses.push({ id: p.r.s.id, rel: Math.abs(b.total_expenses - p.looTotal) / p.looTotal });
  if (b.departments && b.departments.talent > 0) residLists.talent.push({ id: p.r.s.id, rel: Math.abs(b.departments.talent - p.looDepts.talent) / p.looDepts.talent });
  const simGross = p.runV2.det.K22 + (p.runV2.det.ancillary_total || 0);
  if (rev.gross > 0) residLists.revenue.push({ id: p.r.s.id, rel: Math.abs(rev.gross - simGross) / simGross });
  const actTkt = rev.streams && rev.streams.tickets;
  if (actTkt > 0) residLists.ticket_revenue.push({ id: p.r.s.id, rel: Math.abs(actTkt - p.runV2.det.K22) / p.runV2.det.K22 });
}

function looQ(metric, excludeId, alpha = 0.20) {
  const arr = residLists[metric].filter((x) => x.id !== excludeId).map((x) => x.rel).sort((a, b) => a - b);
  const n = arr.length;
  if (!n) return 0.35;
  const idx = Math.min(n - 1, Math.ceil((n + 1) * (1 - alpha)) - 1);
  return arr[idx];
}

function addErr(map, k, v) { if (!map[k]) map[k] = []; map[k].push(v); }

for (const p of perSnap) {
  const s = p.r.s, b = s.budget || {}, rev = s.revenue || {};
  const seg = p.r.seg;

  // Score departments
  for (const d of deptList) {
    const act = b.departments && b.departments[d];
    if (!(act > 0)) continue;
    const apeB = Math.abs(p.runBase.det.departments[d] - act) / act * 100;
    const apeV = Math.abs(p.looDepts[d] - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "dept:" + d, apeB); addErr(v2ByField, "dept:" + d, apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    if (d === "talent") {
      baseCov.n++; if (act >= p.baseTalBand.p10 && act <= p.baseTalBand.p90) baseCov.in++;
      v2RawCov.n++; if (act >= p.v2TalBand.p10 && act <= p.v2TalBand.p90) v2RawCov.in++;
      const q = looQ("talent", s.id);
      v2CqrCov.n++; if (act >= Math.max(0, p.v2TalBand.p10 - q * p.looDepts.talent) && act <= p.v2TalBand.p90 + q * p.looDepts.talent) v2CqrCov.in++;
    }
  }
  // Score total_expenses
  if (b.total_expenses > 0) {
    const act = b.total_expenses;
    const apeB = Math.abs(p.runBase.det.total_opex - act) / act * 100;
    const apeV = Math.abs(p.looTotal - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "total_expenses", apeB); addErr(v2ByField, "total_expenses", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);

    baseCov.n++; if (act >= p.runBase.bands.expenses.p10 && act <= p.runBase.bands.expenses.p90) baseCov.in++;
    const scaleRatio = p.looTotal / p.runV2.det.total_opex;
    const v2Lo = p.runV2.bands.expenses.p10 * scaleRatio, v2Hi = p.runV2.bands.expenses.p90 * scaleRatio;
    v2RawCov.n++; if (act >= v2Lo && act <= v2Hi) v2RawCov.in++;
    const q = looQ("total_expenses", s.id);
    v2CqrCov.n++; if (act >= Math.max(0, v2Lo - q * p.looTotal) && act <= v2Hi + q * p.looTotal) v2CqrCov.in++;
  }
  // Score gross revenue & ticket revenue
  const baseGross = p.runBase.det.K22 + (p.runBase.det.ancillary_total || 0);
  const v2Gross = p.runV2.det.K22 + (p.runV2.det.ancillary_total || 0);
  if (rev.gross > 0) {
    const act = rev.gross;
    const apeB = Math.abs(baseGross - act) / act * 100;
    const apeV = Math.abs(v2Gross - act) / act * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "revenue:gross", apeB); addErr(v2ByField, "revenue:gross", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    baseCov.n++; if (act >= p.runBase.bands.revenue.p10 && act <= p.runBase.bands.revenue.p90) baseCov.in++;
    v2RawCov.n++; if (act >= p.runV2.bands.revenue.p10 && act <= p.runV2.bands.revenue.p90) v2RawCov.in++;
    const q = looQ("revenue", s.id);
    v2CqrCov.n++; if (act >= Math.max(0, p.runV2.bands.revenue.p10 - q * v2Gross) && act <= p.runV2.bands.revenue.p90 + q * v2Gross) v2CqrCov.in++;
  }
  const actTkt = rev.streams && rev.streams.tickets;
  if (actTkt > 0) {
    const apeB = Math.abs(p.runBase.det.K22 - actTkt) / actTkt * 100;
    const apeV = Math.abs(p.runV2.det.K22 - actTkt) / actTkt * 100;
    baseAllApes.push(apeB); v2AllApes.push(apeV);
    addErr(baseByField, "revenue:tickets", apeB); addErr(v2ByField, "revenue:tickets", apeV);
    addErr(baseBySeg, seg, apeB); addErr(v2BySeg, seg, apeV);
    baseCov.n++; if (actTkt >= p.runBase.bands.ticket_revenue.p10 && actTkt <= p.runBase.bands.ticket_revenue.p90) baseCov.in++;
    v2RawCov.n++; if (actTkt >= p.runV2.bands.ticket_revenue.p10 && actTkt <= p.runV2.bands.ticket_revenue.p90) v2RawCov.in++;
    const q = looQ("ticket_revenue", s.id);
    v2CqrCov.n++; if (actTkt >= Math.max(0, p.runV2.bands.ticket_revenue.p10 - q * p.runV2.det.K22) && actTkt <= p.runV2.bands.ticket_revenue.p90 + q * p.runV2.det.K22) v2CqrCov.in++;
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
    main_p10_p90_coverage_pct: Number(((baseCov.in / baseCov.n) * 100).toFixed(1)),
    main_p10_p90_hits: `${baseCov.in}/${baseCov.n}`,
    v2_raw_p10_p90_coverage_pct: Number(((v2RawCov.in / v2RawCov.n) * 100).toFixed(1)),
    v2_cqr_loo_coverage_pct: Number(((v2CqrCov.in / v2CqrCov.n) * 100).toFixed(1)),
    v2_cqr_loo_hits: `${v2CqrCov.in}/${v2CqrCov.n}`,
  },
  by_field: Object.keys(baseByField).map((f) => ({
    field: f,
    n: baseByField[f].length,
    main_mape: Number(mean(baseByField[f]).toFixed(1)),
    v2_loo_mape: Number(mean(v2ByField[f]).toFixed(1)),
  })),
  by_segment: Object.keys(baseBySeg).sort().map((seg) => ({
    segment: seg,
    fields: baseBySeg[seg].length,
    main_mape: Number(mean(baseBySeg[seg]).toFixed(1)),
    v2_loo_mape: Number(mean(v2BySeg[seg]).toFixed(1)),
  })),
};

console.log(JSON.stringify(out, null, 2));
