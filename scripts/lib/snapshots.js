/**
 * snapshot.v1 — real-event calibration snapshots (see docs/SNAPSHOTS.md, docs/snapshot.v1.schema.json).
 * Zero-dependency validator, simulator configuration from a snapshot's KNOWN INPUTS only
 * (type, attendance, show days, camping, RFID, ticket prices — never its budget/talent/revenue/outcome,
 * so there is no leakage into the score), scoring, and the opt-in promotion to a preset template.
 */
"use strict";
const { runScenario, sizeBand } = require("./sim_node.js");

const EVENT_TYPES = { city: "city", homegrown: "homegrown", "multi-day": "multiday_camping", camping: "remote_city" };
const CONF = ["high", "medium", "low"];
const TIERS = ["local", "regional", "national", "major-headliner", "unknown"];
const DEPTS = ["site", "production", "talent", "marketing", "pre_production", "misc", "ticketing", "staff", "annual_ops"];
// revenue.by_stream keys → simulator source
const STREAMS = {
  tickets: { kind: "K22", label: "Ticket + camping revenue (K22)" },
  merch: { kind: "anc", id: "net_merch" },
  bar: { kind: "anc", id: "10_of_venue_bar_beer" },
  vendor_fees: { kind: "anc", id: "vendor_fees" },
  sponsorship: { kind: "anc", id: "sponsorship_dollars" },
  parking: { kind: "anc", id: "parking_income" },
  camping_upgrades: { kind: "anc", id: "upgraded_campsite_sales" },
  water: { kind: "anc", id: "net_water" },
  ice: { kind: "anc", id: "net_ice" },
};
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const PHONE = /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/;

function isNum(v) { return typeof v === "number" && Number.isFinite(v); }

/** index of Master Budget lines by id and by cell → {id, cell, label, dept} */
function lineIndex(model) {
  const byId = {}, byCell = {};
  for (const d of model.departments) for (const l of d.lines || []) {
    const rec = { id: l.id, cell: l.cell, label: l.label, dept: d.id };
    byId[l.id] = rec;
    if (l.cell) byCell[l.cell.toUpperCase()] = rec;
  }
  return { byId, byCell, resolve: (k) => byId[k] || byCell[String(k).toUpperCase()] || null };
}

function walkStrings(o, f, p) {
  p = p || "";
  if (typeof o === "string") return f(o, p);
  if (Array.isArray(o)) return o.forEach((x, i) => walkStrings(x, f, p + "[" + i + "]"));
  if (o && typeof o === "object") for (const k of Object.keys(o)) walkStrings(o[k], f, p ? p + "." + k : k);
}

/** validate(snapshot, model) → { ok, errors[], warnings[] } */
function validate(s, model) {
  const e = [], w = [];
  const need = (c, m) => { if (!c) e.push(m); };
  need(s && typeof s === "object", "snapshot must be an object");
  if (!s || typeof s !== "object") return { ok: false, errors: e, warnings: w };
  need(s.schema === "snapshot.v1", "schema must be 'snapshot.v1'");
  need(typeof s.id === "string" && /^[a-z0-9][a-z0-9._-]*$/.test(s.id), "id: lowercase slug required");
  need(s.event && typeof s.event.name === "string" && s.event.name.trim(), "event.name required");
  need(s.event && Number.isInteger(s.event.year), "event.year (integer) required");
  need(s.source && typeof s.source.name === "string", "source.name required");
  if (s.source && s.source.muse_report_date != null) need(/^\d{4}-\d{2}-\d{2}$/.test(s.source.muse_report_date), "source.muse_report_date must be YYYY-MM-DD");
  need(EVENT_TYPES[s.event_type], "event_type must be one of " + Object.keys(EVENT_TYPES).join(" / "));
  if (s.attendance != null) {
    need(isNum(s.attendance.value) && s.attendance.value > 0, "attendance.value must be > 0");
    if (s.attendance.confidence != null) need(CONF.includes(s.attendance.confidence), "attendance.confidence must be high/medium/low");
  } else w.push("no attendance — simulator falls back to the preset's suggested N (scores are weaker)");
  if (s.show_days != null) need(Number.isInteger(s.show_days) && s.show_days >= 1, "show_days integer >= 1");
  for (const b of ["camping", "rfid"]) if (s[b] != null) need(typeof s[b] === "boolean", b + " must be boolean");
  if (s.talent_tier != null) need(TIERS.includes(s.talent_tier), "talent_tier must be one of " + TIERS.join(" / "));
  if (s.ticket_prices != null) for (const [k, v] of Object.entries(s.ticket_prices)) if (k !== "currency" && k !== "notes") need(isNum(v) && v >= 0, "ticket_prices." + k + " must be a number >= 0");
  const idx = model ? lineIndex(model) : null;
  for (const blk of ["budget", "talent", "revenue", "outcome"]) {
    if (s[blk] == null) continue;
    need(CONF.includes(s[blk].confidence), blk + ".confidence (high/medium/low) required when the block is present");
  }
  if (s.budget) {
    const L = s.budget.lines || {}, D = s.budget.departments || {};
    for (const [k, v] of Object.entries(L)) {
      need(isNum(v), "budget.lines." + k + " must be a number");
      if (idx && !idx.resolve(k)) e.push("budget.lines." + k + " is not a Master Budget line id or cell");
    }
    for (const [k, v] of Object.entries(D)) { need(DEPTS.includes(k), "budget.departments." + k + " unknown (use " + DEPTS.join(", ") + ")"); need(isNum(v), "budget.departments." + k + " must be a number"); }
    if (s.budget.total_expenses != null) need(isNum(s.budget.total_expenses), "budget.total_expenses must be a number");
  }
  if (s.talent) {
    if (s.talent.total != null) need(isNum(s.talent.total), "talent.total must be a number");
    for (const a of s.talent.per_act || []) need(a && typeof a.name === "string", "talent.per_act[].name required");
  }
  if (s.revenue) {
    for (const k of ["gross", "net"]) if (s.revenue[k] != null) need(isNum(s.revenue[k]), "revenue." + k + " must be a number");
    for (const [k, v] of Object.entries(s.revenue.by_stream || {})) { need(isNum(v), "revenue.by_stream." + k + " must be a number"); if (!STREAMS[k]) w.push("revenue.by_stream." + k + " has no simulator counterpart (kept, not scored)"); }
  }
  if (s.outcome && s.outcome.profit_loss != null) need(isNum(s.outcome.profit_loss), "outcome.profit_loss must be a number");
  if (s.completeness != null) need(["full", "partial", "minimal"].includes(s.completeness.level), "completeness.level must be full/partial/minimal");
  walkStrings(s, (str, p) => {
    if (p.startsWith("source.url") || /url$/i.test(p)) return;
    if (EMAIL.test(str)) e.push("contact info not allowed (email-like text at " + p + ")");
    if (PHONE.test(str)) e.push("contact info not allowed (phone-like text at " + p + ")");
  });
  if (!s.budget && !s.talent && !s.revenue && !s.outcome) w.push("no budget/talent/revenue/outcome block — nothing to score");
  return { ok: e.length === 0, errors: e, warnings: w };
}

/**
 * Deterministic $ per budget line at the given options, using the engine's own lineCost() on the
 * preset-patched model (same ctx as compute: K22 revenue, K2, cc fee rate, N0).
 * Wizard modifiers that act on department totals are spread pro rata, so lines sum exactly to departments / G3.
 * allLines(sim, opts) → [{id, cell, label, dept, amount}] including preset adders; lineAmounts → {id: $}.
 */
function allLines(sim, opts) {
  const det = sim.E.compute(sim.model, opts);
  const eff = sim.E.applyPreset(sim.model, opts.preset || null);
  const ctx = { revenue: det.K22, k2: det.K2, ccFeeRate: opts.cc_fee_rate != null ? opts.cc_fee_rate : sim.model.defaults.cc_fee_rate, N0: sim.model.baseline.N0 };
  const out = [];
  for (const d of eff.departments) for (const l of d.lines || []) out.push({ id: l.id, cell: l.cell || "", label: l.label || "", dept: d.id, amount: sim.E.lineCost(l, det.N, ctx) });
  // wizard modifiers (e.g. camping ×1.10) act on department totals: spread them pro rata so lines sum to the engine's departments
  const raw = {};
  for (const l of out) raw[l.dept] = (raw[l.dept] || 0) + l.amount;
  for (const l of out) { const dt = det.departments[l.dept]; if (raw[l.dept] > 0 && Number.isFinite(dt)) l.amount *= dt / raw[l.dept]; }
  return { det, lines: out };
}
function lineAmounts(sim, opts, ids) {
  const { lines } = allLines(sim, opts);
  const idx = lineIndex(sim.model);
  const byId = Object.fromEntries(lines.map((l) => [l.id, l.amount]));
  const out = {};
  for (const k of ids) { const r = idx.resolve(k); if (r && byId[r.id] != null) out[k] = byId[r.id]; }
  return out;
}

/** Known inputs → { choice, opts, N, config } (lineup status 0% booked: talent is predicted, not given). */
function configure(s, sim) {
  const et = EVENT_TYPES[s.event_type];
  const res = sim.P.resolve({ event_type: et, lineup_status: "zero" }, sim.model);
  const N = s.attendance && s.attendance.value > 0 ? Math.round(s.attendance.value) : res.suggest.N || sim.model.baseline.N0;
  const base = { N, wizard: {}, scaleAncillaries: true, rfid: { enabled: false }, safetyWeather: { enabled: false }, sponsorsBooths: { enabled: false } };
  const opts = sim.P.applyToOptions(base, res);
  const tp = s.ticket_prices || {};
  if (isNum(tp.ga)) opts.ticket = tp.ga;
  const camping = s.camping != null ? s.camping : !!res.suggest.camping;
  if (!camping) { opts.p_camp = 0; opts.camp_fee = 0; }
  else if (isNum(tp.camping)) opts.camp_fee = tp.camping;
  const days = s.show_days || res.suggest.show_days || 3;
  if (s.rfid) opts.rfid = { enabled: true, show_days: days };
  return {
    res, opts, N,
    config: { preset_event_type: et, lineup_status: "zero", N, show_days: days, camping, rfid: !!s.rfid, ticket: opts.ticket != null ? opts.ticket : sim.model.defaults.ticket, camp_fee: opts.camp_fee != null ? opts.camp_fee : sim.model.defaults.camp_fee, p_camp: opts.p_camp != null ? opts.p_camp : sim.model.defaults.p_camp },
  };
}

function score(block, field, actual, det, b, kind) {
  const err = actual !== 0 ? ((det - actual) / Math.abs(actual)) * 100 : null;
  const row = { block, field, actual, sim_det: det, err_pct: err, abs_err_pct: err == null ? null : Math.abs(err), sim_p10: null, sim_p50: null, sim_p90: null, in_band: null, band: kind || "none" };
  if (b) { row.sim_p10 = b.p10; row.sim_p50 = b.p50; row.sim_p90 = b.p90; row.in_band = actual >= b.p10 && actual <= b.p90; }
  return row;
}

/** Fraction of the default Master Budget G3 dollars (at N0) that the snapshot's budget block covers. */
function budgetShare(s, sim) {
  if (!s.budget) return 0;
  const idx = lineIndex(sim.model);
  const N0 = sim.model.baseline.N0;
  const def = sim.E.compute(sim.model, { N: N0 });
  const deptCovered = new Set(Object.keys(s.budget.departments || {}));
  let covered = 0;
  for (const d of DEPTS) if (deptCovered.has(d)) covered += d === "production" ? def.departments.production : def.departments[d] || 0;
  const lineIds = Object.keys(s.budget.lines || {}).map((k) => idx.resolve(k)).filter((r) => r && !deptCovered.has(r.dept)).map((r) => r.id);
  const amts = lineAmounts(sim, { N: N0 }, lineIds);
  for (const v of Object.values(amts)) covered += v;
  return Math.max(0, Math.min(1, covered / def.G3));
}

/** Evaluate one snapshot → { config, scores[], summary } */
function evaluate(s, sim, mcOpts) {
  const c = configure(s, sim);
  const run = runScenario(sim, c.opts, mcOpts);
  const d = run.det, B = run.bands;
  const rows = [];
  if (s.budget) {
    const ids = Object.keys(s.budget.lines || {});
    const amts = lineAmounts(sim, c.opts, ids);
    for (const k of ids) if (amts[k] != null) rows.push(score("budget", "line:" + k, s.budget.lines[k], amts[k], null, "none"));
    for (const [k, v] of Object.entries(s.budget.departments || {})) rows.push(score("budget", "dept:" + k, v, d.departments[k], k === "talent" ? talentBand(c.res, d) : null, k === "talent" ? "talent lognormal P10–P90" : "none"));
    if (isNum(s.budget.total_expenses)) rows.push(score("budget", "total_expenses", s.budget.total_expenses, d.total_opex, B.expenses, "MC expenses P10–P90"));
  }
  if (s.talent && isNum(s.talent.total)) rows.push(score("talent", "total", s.talent.total, d.departments.talent, talentBand(c.res, d), "talent lognormal P10–P90"));
  if (s.revenue) {
    if (isNum(s.revenue.gross)) rows.push(score("revenue", "gross", s.revenue.gross, d.K22 + d.ancTotal + (d.sponsors_booths_income || 0), B.revenue, "MC revenue P10–P90"));
    for (const [k, v] of Object.entries(s.revenue.by_stream || {})) {
      const m = STREAMS[k];
      if (!m) continue;
      if (m.kind === "K22") rows.push(score("revenue", "stream:tickets", v, d.K22, B.ticket_revenue, "MC ticket revenue P10–P90"));
      else {
        const a = (d.ancillaries || []).find((x) => x.id === m.id);
        if (a) rows.push(score("revenue", "stream:" + k, v, a.amount, null, "none"));
      }
    }
  }
  if (s.outcome && isNum(s.outcome.profit_loss)) rows.push(score("outcome", "profit_loss", s.outcome.profit_loss, d.K47, B.net, "MC net (K47) P10–P90"));
  const errs = rows.filter((r) => r.abs_err_pct != null).map((r) => r.abs_err_pct);
  const banded = rows.filter((r) => r.in_band != null);
  return {
    config: c.config,
    det: { G3: d.G3, total_opex: d.total_opex, K22: d.K22, K47: d.K47, K2: d.K2, talent: d.departments.talent },
    bands: B,
    scores: rows,
    summary: {
      n_scored: rows.length,
      mape: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null,
      n_banded: banded.length,
      coverage: banded.length ? banded.filter((r) => r.in_band).length / banded.length : null,
    },
  };
}

function talentBand(res, det) {
  const z = 1.2816, sg = res.mc.talent_sigma, t = det.departments.talent;
  return { p10: t * Math.exp(-z * sg), p50: t, p90: t * Math.exp(z * sg) };
}

/**
 * Promotion (opt-in, off by default): turn a budget-complete snapshot into a preset TEMPLATE file.
 * Nothing loads these files automatically; adopting one into presets_model.json is a reviewed PR.
 */
function toPresetTemplate(s, sim, minShare) {
  minShare = minShare == null ? 0.8 : minShare;
  const share = budgetShare(s, sim);
  if (share < minShare) return { ok: false, share, reason: "budget covers " + (share * 100).toFixed(1) + "% of Master Budget G3 dollars (< " + minShare * 100 + "%)" };
  const c = configure(s, sim);
  const N = c.N;
  const det = sim.E.compute(sim.model, c.opts);
  const patches = [];
  const why = "From snapshot " + s.id + " (" + s.event.name + " " + s.event.year + ", " + s.source.name + ", confidence " + s.budget.confidence + ")";
  for (const [k, v] of Object.entries(s.budget.departments || {})) {
    const simv = det.departments[k];
    if (simv > 0) patches.push({ op: "dept_mult", dept: k, value: +(v / simv).toFixed(6), basis: "SNAPSHOT", why: why + ": actual $" + Math.round(v) + " vs simulated $" + Math.round(simv) + " at N=" + N });
  }
  const idx = lineIndex(sim.model);
  for (const [k, v] of Object.entries(s.budget.lines || {})) {
    const r = idx.resolve(k);
    if (!r || (s.budget.departments || {})[r.dept] != null) continue;
    patches.push({ op: "line_per_head", line: r.id, value: +(v / N).toFixed(6), basis: "SNAPSHOT", why: why + ": $" + Math.round(v) + " / N " + N });
  }
  return {
    ok: true, share,
    template: {
      template_schema: "preset-template.v1",
      from_snapshot: s.id,
      example: !!s.example,
      label: "Snapshot: " + s.event.name + " " + s.event.year,
      short: "Snapshot " + s.id,
      base_event_type: c.config.preset_event_type,
      description: "Preset template generated from a budget-complete snapshot. NOT active: review, then copy into presets_model.json in a PR.",
      suggest: { N, show_days: c.config.show_days, camping: c.config.camping },
      budget_share: +share.toFixed(4),
      patches,
    },
  };
}

module.exports = { validate, configure, evaluate, lineIndex, lineAmounts, allLines, budgetShare, toPresetTemplate, sizeBand, EVENT_TYPES, DEPTS, STREAMS };
