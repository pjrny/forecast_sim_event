#!/usr/bin/env node
/**
 * Snapshot evaluation: how close is the simulator to real events?
 *
 *   node scripts/snapshot_eval.js                      # real snapshots in data/snapshots (EXAMPLE files skipped)
 *   node scripts/snapshot_eval.js --include-examples   # also score the fictional EXAMPLE fixtures (tests / demo)
 *   node scripts/snapshot_eval.js --draws 2000 --seed 42 --dir data/snapshots --out reports/snapshot_eval
 *   node scripts/snapshot_eval.js --promote <snapshot-id> [--min-share 0.8] [--template-dir data/snapshot_presets]
 *
 * For each snapshot: configure the simulator from its KNOWN INPUTS (event type preset, attendance, show days,
 * camping, RFID, GA/camping prices; lineup = 0% booked), run deterministic + fixed-seed Monte Carlo, and score
 * ONLY the fields the snapshot has: error % per line/department/total and whether the actual lands in P10–P90.
 * Writes <out>.json and <out>.md with per-snapshot and per-segment (event type × size band) accuracy.
 * --promote writes a preset TEMPLATE (inactive) for a budget-complete snapshot; it never edits presets_model.json.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { loadSim, sizeBand } = require("./lib/sim_node.js");
const S = require("./lib/snapshots.js");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith("--") ? true : v;
}
const root = path.join(__dirname, "..");
const dir = path.resolve(root, arg("dir", "data/snapshots"));
const out = path.resolve(root, arg("out", "reports/snapshot_eval"));
const draws = Number(arg("draws", 2000));
const seed = Number(arg("seed", 42));
const includeExamples = !!arg("include-examples", false);
const promote = arg("promote", null);
const BT = String.fromCharCode(96);

const sim = loadSim(root);
let sha = "unknown";
try { sha = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(); } catch (e) {}

const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : [];
const snaps = [];
let invalid = 0;
for (const f of files) {
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch (e) { console.error("INVALID JSON " + f + ": " + e.message); invalid++; continue; }
  const v = S.validate(s, sim.model);
  if (!v.ok) { console.error("INVALID " + f + ":\n  - " + v.errors.join("\n  - ")); invalid++; continue; }
  v.warnings.forEach((w) => console.warn("warn " + f + ": " + w));
  snaps.push({ file: f, s });
}

if (promote) {
  const hit = snaps.find((x) => x.s.id === promote);
  if (!hit) { console.error("No valid snapshot with id " + promote); process.exit(2); }
  const r = S.toPresetTemplate(hit.s, sim, Number(arg("min-share", 0.8)));
  if (!r.ok) { console.error("Not promoted: " + r.reason); process.exit(3); }
  const tdir = path.resolve(root, arg("template-dir", "data/snapshot_presets"));
  fs.mkdirSync(tdir, { recursive: true });
  const p = path.join(tdir, hit.s.id + ".template.json");
  fs.writeFileSync(p, JSON.stringify(r.template, null, 2) + "\n");
  console.log("Wrote inactive preset template " + path.relative(root, p) + " (budget share " + (r.share * 100).toFixed(1) + "%, " + r.template.patches.length + " patches). presets_model.json NOT changed.");
  process.exit(0);
}

const used = snaps.filter((x) => includeExamples || !x.s.example);
const skipped = snaps.length - used.length;
const results = used.map(({ file, s }) => {
  const r = S.evaluate(s, sim, { draws, seed });
  return {
    id: s.id, file, example: !!s.example, event: s.event.name, year: s.event.year, event_type: s.event_type,
    size_band: sizeBand(r.config.N), source: s.source.name, muse_report_date: s.source.muse_report_date || null,
    confidence: { budget: s.budget && s.budget.confidence, talent: s.talent && s.talent.confidence, revenue: s.revenue && s.revenue.confidence, outcome: s.outcome && s.outcome.confidence },
    budget_share: S.budgetShare(s, sim), config: r.config, det: r.det, scores: r.scores, summary: r.summary,
  };
});

function agg(rows) {
  const sc = rows.flatMap((r) => r.scores);
  const e = sc.filter((x) => x.abs_err_pct != null).map((x) => x.abs_err_pct).sort((a, b) => a - b);
  const b = sc.filter((x) => x.in_band != null);
  return {
    n_snapshots: rows.length, n_scored: sc.length,
    mape: e.length ? e.reduce((a, x) => a + x, 0) / e.length : null,
    median_ape: e.length ? e[Math.floor((e.length - 1) / 2)] : null,
    n_banded: b.length, coverage_p10_p90: b.length ? b.filter((x) => x.in_band).length / b.length : null,
  };
}
const segMap = {};
for (const r of results) (segMap[r.event_type + " × " + r.size_band] = segMap[r.event_type + " × " + r.size_band] || []).push(r);
const segments = Object.keys(segMap).sort().map((k) => Object.assign({ segment: k, event_type: segMap[k][0].event_type, size_band: segMap[k][0].size_band, examples_only: segMap[k].every((r) => r.example) }, agg(segMap[k])));
const report = {
  generated: new Date().toISOString(), sim_commit: sha, draws, seed, include_examples: includeExamples,
  snapshots_found: snaps.length, snapshots_invalid: invalid, snapshots_scored: results.length, examples_skipped: skipped,
  overall_real: agg(results.filter((r) => !r.example)), overall_all: agg(results), segments, snapshots: results,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out + ".json", JSON.stringify(report, null, 2) + "\n");

const $ = (v) => (v == null || !Number.isFinite(v) ? "—" : (v < 0 ? "−$" : "$") + Math.round(Math.abs(v)).toLocaleString("en-US"));
const p = (v) => (v == null ? "—" : (v >= 0 ? "+" : "") + v.toFixed(1) + "%");
const pc = (v) => (v == null ? "—" : (v * 100).toFixed(0) + "%");
let md = "# Snapshot evaluation\n\nSim commit " + sha + " · MC " + draws + " draws, seed " + seed + " · " + results.length + " snapshot(s) scored" + (skipped ? " · " + skipped + " EXAMPLE file(s) skipped (use --include-examples)" : "") + (invalid ? " · **" + invalid + " invalid**" : "") + "\n\n";
md += "Inputs used: event-type preset, attendance, show days, camping, RFID, GA/camping price; lineup 0% booked. Budget/talent/revenue/outcome are only compared, never fed in.\n\n";
const oR = report.overall_real;
md += "**Real snapshots:** " + oR.n_snapshots + " · fields scored " + oR.n_scored + " · MAPE " + (oR.mape == null ? "—" : oR.mape.toFixed(1) + "%") + " · P10–P90 coverage " + pc(oR.coverage_p10_p90) + " (target ≈ 80%)\n\n";
md += "## Segments (event type × size band)\n\n| Segment | Snapshots | Fields | MAPE | Median APE | In P10–P90 | Note |\n|---|---|---|---|---|---|---|\n";
for (const s of segments) md += "| " + s.segment + " | " + s.n_snapshots + " | " + s.n_scored + " | " + (s.mape == null ? "—" : s.mape.toFixed(1) + "%") + " | " + (s.median_ape == null ? "—" : s.median_ape.toFixed(1) + "%") + " | " + pc(s.coverage_p10_p90) + " (" + s.n_banded + ") | " + (s.examples_only ? "EXAMPLE only" : "") + " |\n";
for (const r of results) {
  md += "\n## " + r.event + " (" + r.year + ")" + (r.example ? " — EXAMPLE / fictional" : "") + "\n\n";
  md += BT + r.id + BT + " · " + r.event_type + " · N " + r.config.N.toLocaleString("en-US") + " (" + r.size_band + ") · " + r.config.show_days + " day(s) · camping " + (r.config.camping ? "yes" : "no") + " · RFID " + (r.config.rfid ? "yes" : "no") + " · GA $" + r.config.ticket + " · budget share " + (r.budget_share * 100).toFixed(0) + "% · MAPE " + (r.summary.mape == null ? "—" : r.summary.mape.toFixed(1) + "%") + " · coverage " + pc(r.summary.coverage) + "\n\n";
  md += "| Block | Field | Actual | Sim (det) | Error | Sim P10 | Sim P90 | In band |\n|---|---|---|---|---|---|---|---|\n";
  for (const x of r.scores) md += "| " + x.block + " | " + x.field + " | " + $(x.actual) + " | " + $(x.sim_det) + " | " + p(x.err_pct) + " | " + $(x.sim_p10) + " | " + $(x.sim_p90) + " | " + (x.in_band == null ? "n/a" : x.in_band ? "yes" : "**no**") + " |\n";
}
fs.writeFileSync(out + ".md", md);
console.log(md.split("\n## ").slice(0, 2).join("\n## "));
console.log("Wrote " + path.relative(root, out) + ".json and .md");
process.exit(invalid ? 1 : 0);
