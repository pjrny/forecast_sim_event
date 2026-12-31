/**
 * Benchmark replication (benchmark.v1): mirror what a real festival DECIDED into the simulator's settings,
 * run the real engine (deterministic + fixed-seed Monte Carlo) and compare with its ACTUAL results.
 * Input comes from intake/festival_benchmarks/*.xlsx via scripts/eval_benchmark_excel.py (Python parses, Node computes):
 * every number in the comparison is produced by js/budget_engine.js + js/monte_carlo.js, never typed by hand.
 *
 * evaluateBenchmark(sim, spec, mcOpts) → { config, det, bands, rows[], summary }
 *   spec = { id, settings:{ preset_type, lineup_status, N, show_days, camping, ticket_price, camp_fee, p_camp,
 *            known_talent_fees, rfid, safety_weather, sponsors_booths, service_fee_rate }, actuals:{ metric_key: number } }
 */
"use strict";
const { runScenario, sizeBand } = require("./sim_node.js");

const PRESETS = ["multiday_camping", "city", "homegrown", "remote_city"];
const LINEUP = { 0: "zero", 50: "half", 100: "full", zero: "zero", half: "half", full: "full" };
// preset id → snapshot.v1 event_type (inverse of snapshots.js EVENT_TYPES)
const PRESET_TO_SNAPSHOT = { multiday_camping: "multi-day", city: "city", homegrown: "homegrown", remote_city: "camping" };

// metric_key → how the simulator produces it. band: key in runScenario bands, "talent" = preset lognormal band.
const METRICS = {
  total_revenue: { label: "Total revenue (tickets + ancillaries + sponsors/booths)", sim: (d) => d.K22 + d.ancTotal + (d.sponsors_booths_income || 0), band: "revenue" },
  ticket_revenue: { label: "Ticket + camping revenue (K22)", sim: (d) => d.K22, band: "ticket_revenue" },
  ancillary_revenue: { label: "All non-ticket revenue (ancillaries + sponsors/booths)", sim: (d) => d.ancTotal + (d.sponsors_booths_income || 0) },
  sponsorship_revenue: { label: "Sponsorship", sim: (d) => anc(d, ["sponsorship_dollars"]) + (d.sponsors_booths_income || 0) },
  fnb_revenue: { label: "Food & beverage (organizer net: bar share + water + ice)", sim: (d) => anc(d, ["10_of_venue_bar_beer", "net_water", "net_ice"]) },
  merch_revenue: { label: "Merch (net)", sim: (d) => anc(d, ["net_merch"]) },
  vendor_fee_revenue: { label: "Vendor fees", sim: (d) => anc(d, ["vendor_fees"]) },
  parking_revenue: { label: "Parking", sim: (d) => anc(d, ["parking_income"]) },
  total_expenses: { label: "Total expenses (G3 + add-ons)", sim: (d) => d.total_opex, band: "expenses" },
  talent_cost: { label: "Talent", sim: (d) => d.departments.talent, band: "talent" },
  production_cost: { label: "Production (ex-talent)", sim: (d) => d.departments.production },
  site_cost: { label: "Site / ops", sim: (d) => d.departments.site },
  marketing_cost: { label: "Marketing", sim: (d) => d.departments.marketing },
  staff_cost: { label: "Staff / security", sim: (d) => d.departments.staff },
  ticketing_cost: { label: "Ticketing", sim: (d) => d.departments.ticketing },
  pre_production_cost: { label: "Pre-production", sim: (d) => d.departments.pre_production },
  misc_cost: { label: "Misc", sim: (d) => d.departments.misc },
  annual_ops_cost: { label: "Annual ops", sim: (d) => d.departments.annual_ops },
  net_profit_loss: { label: "Net profit / loss (K47)", sim: (d) => d.K47, band: "net" },
  break_even_ticket_price: { label: "Break-even ticket price (K2, Master Budget per-ticket rollup)", sim: (d) => d.K2 },
  break_even_per_head: { label: "Break-even cost per head (expenses / N)", sim: (d) => (d.N > 0 ? d.total_opex / d.N : NaN), band: "break_even_per_head" },
};
const NON_NUMERIC_ACTUALS = ["muse_grade", "muse_confidence", "outcome_status"];

function anc(d, ids) { return (d.ancillaries || []).filter((a) => ids.includes(a.id)).reduce((s, a) => s + a.amount, 0); }
function isNum(v) { return typeof v === "number" && Number.isFinite(v); }
function bool(v) {
  if (typeof v === "boolean") return v;
  if (v == null || v === "") return null;
  const s = String(v).trim().toLowerCase();
  if (["true", "yes", "on", "1", "y"].includes(s)) return true;
  if (["false", "no", "off", "0", "n"].includes(s)) return false;
  return null;
}

/** validateSettings(settings) → errors[] (strict: unknown values are errors, never silently defaulted) */
function validateSettings(st) {
  const e = [];
  if (!PRESETS.includes(st.preset_type)) e.push("preset_type must be one of " + PRESETS.join(" / "));
  if (st.lineup_status != null && LINEUP[st.lineup_status] == null) e.push("lineup_status must be 0 / 50 / 100");
  if (st.N != null && !(isNum(st.N) && st.N > 0)) e.push("N must be a number > 0");
  if (st.show_days != null && !(Number.isInteger(st.show_days) && st.show_days >= 1)) e.push("show_days must be an integer >= 1");
  for (const k of ["ticket_price", "camp_fee", "known_talent_fees"]) if (st[k] != null && !(isNum(st[k]) && st[k] >= 0)) e.push(k + " must be a number >= 0");
  for (const k of ["p_camp", "service_fee_rate"]) if (st[k] != null && !(isNum(st[k]) && st[k] >= 0 && st[k] <= 1)) e.push(k + " must be a fraction 0–1");
  for (const k of ["camping", "rfid", "safety_weather", "sponsors_booths"]) if (st[k] != null && bool(st[k]) == null) e.push(k + " must be on/off");
  if (bool(st.safety_weather)) e.push("safety_weather=on is not supported in benchmark.v1 yet (use off)");
  if (bool(st.sponsors_booths)) e.push("sponsors_booths=on is not supported in benchmark.v1 yet (use off; put sponsorship in 3_Actual_Results)");
  return e;
}

/** settings → engine options (same construction as snapshots.js configure(), plus lineup status / known fees). */
function configure(st, sim) {
  const lineup = LINEUP[st.lineup_status != null ? st.lineup_status : 0];
  const acts = isNum(st.known_talent_fees) && st.known_talent_fees > 0 && lineup !== "zero" ? [{ name: "known lineup (total)", fee: st.known_talent_fees }] : [];
  const res = sim.P.resolve({ event_type: st.preset_type, lineup_status: lineup, acts }, sim.model);
  const N = isNum(st.N) && st.N > 0 ? Math.round(st.N) : res.suggest.N || sim.model.baseline.N0;
  const base = { N, wizard: {}, scaleAncillaries: true, rfid: { enabled: false }, safetyWeather: { enabled: false }, sponsorsBooths: { enabled: false } };
  const opts = sim.P.applyToOptions(base, res);
  if (isNum(st.ticket_price)) opts.ticket = st.ticket_price;
  if (isNum(st.service_fee_rate)) opts.service_fee_rate = st.service_fee_rate;
  const campIn = bool(st.camping);
  const camping = campIn != null ? campIn : !!res.suggest.camping;
  if (!camping) { opts.p_camp = 0; opts.camp_fee = 0; }
  else {
    if (isNum(st.camp_fee)) opts.camp_fee = st.camp_fee;
    if (isNum(st.p_camp)) opts.p_camp = st.p_camp;
  }
  const days = st.show_days || res.suggest.show_days || 3;
  if (bool(st.rfid)) opts.rfid = { enabled: true, show_days: days };
  const d = sim.model.defaults;
  return {
    res, opts, N,
    config: {
      preset_type: st.preset_type, lineup_status: lineup, N, size_band: sizeBand(N), show_days: days, camping, rfid: !!bool(st.rfid),
      ticket: opts.ticket != null ? opts.ticket : d.ticket, camp_fee: opts.camp_fee != null ? opts.camp_fee : d.camp_fee,
      p_camp: opts.p_camp != null ? opts.p_camp : d.p_camp, known_talent_fees: acts.length ? st.known_talent_fees : 0,
      safety_weather: false, sponsors_booths: false, warnings: res.warnings || [],
    },
  };
}

function evaluateBenchmark(sim, spec, mcOpts) {
  const st = spec.settings || {};
  const errs = validateSettings(st);
  if (errs.length) return { ok: false, errors: errs };
  const c = configure(st, sim);
  const run = runScenario(sim, c.opts, mcOpts);
  const d = Object.assign({}, run.det, { N: c.N });
  const B = run.bands;
  const z = 1.2816, sg = c.res.mc.talent_sigma, t = d.departments.talent;
  const talentBand = { p10: t * Math.exp(-z * sg), p50: t, p90: t * Math.exp(z * sg) };
  const leak = new Set(spec.leak_keys || []);
  const rows = [];
  for (const [k, v] of Object.entries(spec.actuals || {})) {
    if (NON_NUMERIC_ACTUALS.includes(k) || v == null || v === "") continue;
    const m = METRICS[k];
    if (!m) { rows.push({ metric_key: k, label: k, actual: v, unscored: "no simulator counterpart" }); continue; }
    if (!isNum(v)) { rows.push({ metric_key: k, label: m.label, actual: v, unscored: "actual is not a number" }); continue; }
    const det = m.sim(d);
    const b = m.band === "talent" ? talentBand : m.band ? B[m.band] : null;
    const delta = det - v;
    const pct = v !== 0 ? (delta / Math.abs(v)) * 100 : null;
    rows.push({
      metric_key: k, label: m.label, actual: v, sim_det: det, sim_p10: b ? b.p10 : null, sim_p50: b ? b.p50 : null, sim_p90: b ? b.p90 : null,
      delta, delta_pct: pct, abs_pct: pct == null ? null : Math.abs(pct), in_band: b ? v >= b.p10 && v <= b.p90 : null,
      band: m.band ? (m.band === "talent" ? "talent lognormal P10–P90" : "MC " + m.band + " P10–P90") : "none",
      excluded_from_mape: leak.has(k) ? "actual was also fed in as a setting (leak)" : null,
    });
  }
  const scored = rows.filter((r) => r.abs_pct != null && !r.excluded_from_mape);
  const banded = rows.filter((r) => r.in_band != null && !r.excluded_from_mape);
  return {
    ok: true,
    config: c.config,
    det: { G3: d.G3, total_opex: d.total_opex, K22: d.K22, K47: d.K47, K2: d.K2, ancTotal: d.ancTotal, talent: t, departments: d.departments },
    mc: { draws: run.mc.draws, P10: run.mc.P10, P50: run.mc.P50, P90: run.mc.P90, pProfit: run.mc.pProfit },
    bands: Object.assign({}, B, { talent: talentBand }),
    rows,
    summary: {
      n_scored: scored.length,
      mape: scored.length ? scored.reduce((a, r) => a + r.abs_pct, 0) / scored.length : null,
      n_banded: banded.length,
      coverage: banded.length ? banded.filter((r) => r.in_band).length / banded.length : null,
    },
  };
}

module.exports = { evaluateBenchmark, validateSettings, configure, METRICS, PRESETS, LINEUP, PRESET_TO_SNAPSHOT, NON_NUMERIC_ACTUALS };
