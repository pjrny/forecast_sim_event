"use strict";
// Builds per-type budget templates (templates/by_type/*.json spec) from the Master Budget + preset patches.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const { loadSim } = require(path.join(root, "scripts/lib/sim_node.js"));
const sim = loadSim(root);
const m = sim.model, pm = sim.presetsModel, N0 = m.baseline.N0;
const outDir = path.join(root, "templates/by_type");
fs.mkdirSync(outDir, { recursive: true });

const SPECS = [
  { key: "multiday_camping", file: "multiday_camping", et: "multiday_camping", N: 7888, title: "Multi-day camping festival (Master Budget)" },
  { key: "city", file: "city", et: "city", N: 5000, title: "City event (inside a big city)" },
  { key: "homegrown", file: "homegrown", et: "homegrown", N: 2500, title: "Small / medium homegrown" },
  { key: "remote_city", file: "remote_city", et: "remote_city", N: 7888, title: "Build-a-city (remote camping festival)" },
  { key: "multiday_camping_50k_draft", file: "DRAFT_multiday_camping_50k_plus", et: "multiday_camping", N: 73000, title: "DRAFT — Multi-day camping, 50k+ (snapshot-scaled)", draft: "bonnaroo-2025" },
  { key: "city_50k_draft", file: "DRAFT_city_50k_plus", et: "city", N: 65000, title: "DRAFT — City event, 50k+ (snapshot-scaled)", draft: "lovers-friends-2024" },
];

function snapMults(id) {
  const t = JSON.parse(fs.readFileSync(path.join(outDir, id + ".template.json"), "utf8"));
  const mult = {};
  t.patches.forEach((p) => { if (p.op === "dept_mult") mult[p.dept] = p.value; });
  return { mult, share: t.budget_share, from: id };
}

function build(spec) {
  const res = sim.P.resolve({ event_type: spec.et, lineup_status: "zero" }, m);
  let patch = res.patch ? JSON.parse(JSON.stringify(res.patch)) : null;
  const opts0 = sim.P.applyToOptions({ N: spec.N, wizard: {}, scaleAncillaries: true }, res);
  const draftInfo = spec.draft ? snapMults(spec.draft) : null;
  if (draftInfo) {
    patch = patch || { dept_mult: {}, line_mult: {}, line_rate: {}, line_per_head: {}, adders: [], ancillary_mult: {} };
    for (const [d, v] of Object.entries(draftInfo.mult)) patch.dept_mult[d] = (patch.dept_mult[d] || 1) * v;
  }
  const opts = Object.assign({}, opts0, { preset: patch });
  const det = sim.E.compute(m, opts);
  const eff = sim.E.applyPreset(m, patch);
  const et = pm.event_types[spec.et];
  const patches = et.patches || [];
  const baseIds = new Set(m.departments.flatMap((d) => d.lines.map((l) => l.id)));
  const deptTot = {};
  const lines = [];
  for (const d of eff.departments) {
    const dm = patch && patch.dept_mult && patch.dept_mult[d.id] != null ? patch.dept_mult[d.id] : 1;
    const presetDeptMult = (et.patches || []).filter((p) => p.op === "dept_mult" && p.dept === d.id).reduce((a, p) => a * p.value, 1);
    let raw = 0;
    const dl = [];
    for (const l of d.lines || []) {
      const why = patches.filter((p) => p.line === l.id || p.id === l.id || (p.op === "dept_mult" && p.dept === d.id)).map((p) => et.short + " preset: " + p.op + " " + (p.value != null ? p.value : p.per_head != null ? "$" + p.per_head + "/head" : "") + " — " + p.why + " [" + p.basis + "]");
      let kind, a = null, b = null, src;
      const isCC = l.cell === "C54" || l.id === "ticket_company_credit_card_processing_fees";
      if (isCC) { kind = "cc_pct_revenue"; a = l.be_rate != null ? l.be_rate : m.defaults.cc_fee_rate; }
      else if (l.type === "fixed") { if (l.scale_with_N) { kind = "fixed_scaled"; a = l.amount; } else { kind = "fixed"; a = l.amount; } }
      else if (l.type === "per_ticket") { kind = "per_head"; a = l.rate; }
      else if (l.type === "hybrid") { kind = "hybrid"; a = l.hybrid.per_ticket_rate; b = l.hybrid.fixed_addend; }
      else if (l.type === "sales_tax") { kind = "sales_tax"; a = l.rate != null ? l.rate : 0.1; b = 0.15; }
      else throw new Error("type " + l.type);
      const ctx = { revenue: det.K22, k2: det.K2, ccFeeRate: m.defaults.cc_fee_rate, N0 };
      const amt = sim.E.lineCost(l, det.N, ctx);
      raw += amt;
      if (!baseIds.has(l.id)) src = "Preset adder (not in Master Budget) — ASSUMPTION";
      else src = "Master Budget " + (l.cell || "");
      const draftMult = draftInfo && draftInfo.mult[d.id] != null ? draftInfo.mult[d.id] : null;
      if (draftMult) why.push("DRAFT 50k+: " + d.id + " × " + draftMult.toFixed(3) + " from snapshot " + draftInfo.from + " (Muse grade D, ESTIMATED, low confidence)");
      dl.push({ dept: d.id, id: l.id, cell: l.cell || "", label: l.label || "", kind, a, b, preset_dept_mult: presetDeptMult, draft_mult: draftMult, source: src, notes: why.join(" | "), sim_amount: amt });
    }
    const target = det.departments[d.id];
    const f = raw > 0 ? target / raw : 1; // wizard camping modifier etc., spread pro rata
    for (const x of dl) { x.modifier = f; if (Math.abs(f - 1) > 1e-9) x.notes = (x.notes ? x.notes + " | " : "") + "Camping/wizard modifier ×" + f.toFixed(4) + " on the department"; lines.push(x); }
    deptTot[d.id] = target;
  }
  const anc = (det.ancillaries || []).map((x) => {
    const base = m.ancillaries.find((y) => y.id === x.id) || {};
    const am = patch && patch.ancillary_mult && patch.ancillary_mult[x.id] != null ? patch.ancillary_mult[x.id] : 1;
    return { id: x.id, label: x.label, cell: base.cell || "", amount: x.amount, base_amount: base.amount, mult: am, source: "Master Budget " + (base.cell || "") + (am !== 1 ? " × preset " + am : "") };
  });
  const inputs = {
    N: spec.N, N0, ticket: det.ticket, camp_fee: det.camp_fee, p_camp: det.p_camp,
    service_fee_rate: m.defaults.service_fee_rate, camper_processing: m.defaults.camper_processing, noncamper_processing: m.defaults.noncamper_processing,
    cc_fee_rate: m.defaults.cc_fee_rate, show_days: spec.draft ? (spec.et === "city" ? 1 : 4) : (et.suggest && et.suggest.show_days) || 3,
    kickback: det.kickback, owner: det.owner, k2_sim: det.K2,
  };
  return {
    key: spec.key, file: spec.file, title: spec.title, event_type: spec.et, draft: !!spec.draft, draft_snapshot: spec.draft || null, draft_share: draftInfo ? draftInfo.share : null,
    draft_mults: draftInfo ? draftInfo.mult : null,
    inputs, lines, ancillaries: anc, addbacks: m.addbacks.map((x) => ({ id: x.id, label: x.label, cell: x.cell, amount: x.amount })),
    sim: { G3: det.G3, K22: det.K22, K24: det.K24, K30: det.K30, K47: det.K47, K2: det.K2, ancTotal: det.ancTotal },
    preset_ledger: res.ledger.map((r) => ({ label: r.label, detail: r.detail, basis: r.basis })),
  };
}
const all = {};
for (const s of SPECS) { const b = build(s); all[s.key] = b; fs.writeFileSync(path.join(outDir, s.file + ".spec.json"), JSON.stringify(b, null, 1)); console.log(s.key, "N", s.N, "lines", b.lines.length, "G3", b.sim.G3.toFixed(2), "K22", b.sim.K22.toFixed(2), "K47", b.sim.K47.toFixed(2), "ticket", b.inputs.ticket); }
