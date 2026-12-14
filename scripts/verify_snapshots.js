#!/usr/bin/env node
/**
 * v1.7 snapshots verify:
 * 1) Every file in data/snapshots validates against snapshot.v1 and has no contact info; EXAMPLE files are marked.
 * 2) Validator rejects bad input (missing confidence, unknown line id, email/phone text).
 * 3) Eval scores only present fields (talent-only → 1 field; revenue/outcome-only → no budget rows); all finite.
 * 4) Promotion is opt-in: the default preset still reproduces the Master Budget at N=7888 exactly, presets_model.json
 *    is byte-identical before/after, and a template is only produced for a budget-complete snapshot.
 * 5) Benchmark baseline exists, covers 4 types × 4 sizes × 3 lineups, P10 ≤ P50 ≤ P90 everywhere.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadSim } = require("./lib/sim_node.js");
const S = require("./lib/snapshots.js");
const root = path.join(__dirname, "..");
let fails = 0;
const ok = (c, m) => { console.log((c ? "PASS " : "FAIL ") + m); if (!c) fails++; };
const sim = loadSim(root);
const dir = path.join(root, "data/snapshots");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
ok(files.length >= 3, files.length + " snapshot files present");
const snaps = {};
for (const f of files) {
  const raw = fs.readFileSync(path.join(dir, f), "utf8");
  const s = JSON.parse(raw);
  const v = S.validate(s, sim.model);
  ok(v.ok, f + " validates" + (v.ok ? "" : ": " + v.errors.join("; ")));
  ok(!/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(raw), f + " has no email address");
  if (s.example) ok(/EXAMPLE/.test(s.event.name) && /EXAMPLE/.test(s.source.name), f + " is clearly marked EXAMPLE / fictional");
  snaps[s.id] = s;
}
const base = snaps["example-camping-full-2025"];
const bad = (mut, m) => { const s = JSON.parse(JSON.stringify(base)); mut(s); ok(!S.validate(s, sim.model).ok, "rejects " + m); };
bad((s) => { delete s.budget.confidence; }, "block without confidence");
bad((s) => { s.budget.lines.not_a_line = 5; }, "unknown budget line id");
bad((s) => { s.notes = "call 713-555-0100"; }, "phone number text");
bad((s) => { s.notes = "mail someone at org.example"; s.notes = "x@y.org"; }, "email text");
bad((s) => { s.event_type = "rave"; }, "unknown event_type");
const okCell = JSON.parse(JSON.stringify(base)); okCell.budget.lines = { C63: 28000 }; delete okCell.budget.departments;
ok(S.validate(okCell, sim.model).ok, "accepts a Master Budget cell reference (C63) as a line key");

const mc = { draws: 400, seed: 3 };
const t = S.evaluate(snaps["example-city-talent-only-2024"], sim, mc);
ok(t.scores.length === 1 && t.scores[0].block === "talent", "talent-only snapshot scores exactly 1 field");
const rv = S.evaluate(snaps["example-homegrown-revenue-2025"], sim, mc);
ok(rv.scores.every((x) => x.block === "revenue" || x.block === "outcome"), "revenue/outcome-only snapshot has no budget rows");
const full = S.evaluate(base, sim, mc);
const allRows = [t, rv, full].flatMap((r) => r.scores);
ok(allRows.every((x) => Number.isFinite(x.actual) && Number.isFinite(x.sim_det)), "all " + allRows.length + " scored rows finite");
ok(allRows.filter((x) => x.in_band != null).every((x) => x.sim_p10 <= x.sim_p50 + 1e-6 && x.sim_p50 <= x.sim_p90 + 1e-6), "bands ordered P10 ≤ P50 ≤ P90");
ok(full.config.N === 6500 && full.config.rfid && full.config.camping && full.config.ticket === 189, "config uses known inputs (N, RFID, camping, GA price)");

const pmPath = path.join(root, "presets_model.json");
const before = fs.readFileSync(pmPath, "utf8");
const tp = S.toPresetTemplate(base, sim);
ok(tp.ok && tp.share >= 0.99 && tp.template.patches.length >= 9, "budget-complete EXAMPLE promotes to a template (share " + (tp.share * 100).toFixed(0) + "%, " + (tp.template ? tp.template.patches.length : 0) + " patches)");
ok(tp.template.patches.every((p) => p.basis === "SNAPSHOT" && p.why), "template patches labelled SNAPSHOT with a reason");
ok(!S.toPresetTemplate(snaps["example-city-talent-only-2024"], sim).ok, "talent-only snapshot is NOT promotable");
ok(fs.readFileSync(pmPath, "utf8") === before, "presets_model.json unchanged by promotion");
ok(!fs.existsSync(path.join(root, "data/snapshot_presets")) || fs.readdirSync(path.join(root, "data/snapshot_presets")).every((f) => !f.startsWith("example-")), "no EXAMPLE template committed under data/snapshot_presets");
const sim2 = loadSim(root);
const def = sim2.P.resolve({}, sim2.model);
const r0 = sim2.E.compute(sim2.model, sim2.P.applyToOptions({ N: 7888, scaleAncillaries: false, wizard: {} }, def));
const T = sim2.model.sheet_targets_at_N0;
for (const k of ["G3", "K2", "K22", "K24", "K47"]) ok(Math.abs(r0[k] - T[k]) <= (k === "K2" ? 0.01 : 1), "default sim " + k + " " + r0[k].toFixed(2) + " ≡ sheet " + T[k].toFixed(2));
const rep = sim2.E.reconcileAtN0(sim2.model);
ok(rep.pass, "reconcileAtN0 PASS at N=" + rep.N);

for (const et of Object.keys(sim2.presetsModel.event_types)) {
  const res = sim2.P.resolve({ event_type: et, lineup_status: "zero" }, sim2.model);
  const o = sim2.P.applyToOptions({ N: res.suggest.N || 7888, wizard: {}, scaleAncillaries: true }, res);
  const al = S.allLines(sim2, o);
  const sum = al.lines.reduce((a, l) => a + l.amount, 0);
  ok(Math.abs(sum - al.det.G3) < 0.5, "per-line amounts sum to G3 for " + et + " (" + Math.round(sum) + ")");
}
const bp = path.join(root, "benchmarks/baseline.json");
ok(fs.existsSync(bp), "benchmarks/baseline.json exists");
if (fs.existsSync(bp)) {
  const b = JSON.parse(fs.readFileSync(bp, "utf8"));
  ok(b.cells.length === 48, "baseline has 48 cells (4 types × 4 sizes × 3 lineups)");
  ok(b.cells.every((c) => ["revenue", "expenses", "net", "break_even_per_head"].every((m) => c[m].p10 <= c[m].p50 && c[m].p50 <= c[m].p90)), "baseline bands ordered in every cell");
}
console.log(fails ? "\nFAILED (" + fails + ")" : "\nALL SNAPSHOT CHECKS PASSED");
process.exit(fails ? 1 : 0);
