#!/usr/bin/env node
/**
 * Node side of the Excel benchmark intake. Reads a JSON array of parsed workbooks on stdin
 * (from scripts/eval_benchmark_excel.py), runs each through the real engine, prints JSON results on stdout.
 *   python3 scripts/eval_benchmark_excel.py   ← normal entry point
 *   echo '[{...}]' | node scripts/benchmark_eval.js --draws 2000 --seed 42
 * Each item may carry .snapshot (snapshot.v1 built from the workbook); it is validated with scripts/lib/snapshots.js.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const { loadSim } = require("./lib/sim_node.js");
const BM = require("./lib/benchmark.js");
const S = require("./lib/snapshots.js");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith("--") ? true : v;
}
const root = path.join(__dirname, "..");
const draws = Number(arg("draws", 2000));
const seed = Number(arg("seed", 42));
let sha = "unknown";
try { sha = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(); } catch (e) {}
// Cross-check: when data/snapshots/<id>.json already exists, score it with snapshot_eval's own logic and compare the
// simulator numbers for the shared fields. Same settings must give the same engine output (max |diff| should be 0).
const FIELD = { total_expenses: "total_expenses", gross: "total_revenue", "stream:tickets": "ticket_revenue", profit_loss: "net_profit_loss", total: "talent_cost" };
function parity(sim, it, r) {
  const p = path.join(root, "data/snapshots", it.id + ".json");
  if (!fs.existsSync(p)) return null;
  const s = JSON.parse(fs.readFileSync(p, "utf8"));
  const e = S.evaluate(s, sim, { draws, seed });
  const mine = Object.fromEntries(r.rows.filter((x) => x.sim_det != null).map((x) => [x.metric_key, x]));
  const cmp = [];
  for (const sc of e.scores) {
    const f = sc.field.startsWith("dept:") ? sc.field.slice(5) + "_cost" : FIELD[sc.field];
    if (!f || !mine[f]) continue;
    cmp.push({ field: f, snapshot_eval_det: sc.sim_det, benchmark_det: mine[f].sim_det, diff: Math.abs(sc.sim_det - mine[f].sim_det), p10_diff: sc.sim_p10 == null ? null : Math.abs(sc.sim_p10 - mine[f].sim_p10), p90_diff: sc.sim_p90 == null ? null : Math.abs(sc.sim_p90 - mine[f].sim_p90) });
  }
  return { snapshot_file: "data/snapshots/" + it.id + ".json", fields: cmp.length, max_abs_diff: cmp.reduce((m, x) => Math.max(m, x.diff, x.p10_diff || 0, x.p90_diff || 0), 0), compared: cmp };
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const sim = loadSim(root);
  const items = JSON.parse(input || "[]");
  const out = items.map((it) => {
    const r = BM.evaluateBenchmark(sim, it, { draws, seed });
    const v = it.snapshot ? S.validate(it.snapshot, sim.model) : null;
    return Object.assign({ id: it.id, file: it.file }, r, { snapshot_validation: v, parity: r.ok ? parity(sim, it, r) : null });
  });
  process.stdout.write(JSON.stringify({ sim_commit: sha, draws, seed, results: out }));
});
