#!/usr/bin/env node
/**
 * Monte Carlo benchmark harness — fixed-seed baselines for every event type × size × lineup state.
 *
 *   node scripts/benchmark_mc.js                         # run grid on the working tree, write benchmarks/baseline.json
 *   node scripts/benchmark_mc.js --compare origin/main   # run grid on <ref> (git worktree) AND working tree, print diff
 *   node scripts/benchmark_mc.js --against-baseline      # compare working tree with the saved benchmarks/baseline.json
 *   options: --draws 2000 --seed 20261214 --threshold 1 (percent) --fail-on-flag --no-write
 *            --report reports/benchmark_diff (writes .json + .md when comparing)
 *
 * Grid: 4 event types (multiday_camping, city, homegrown, remote_city) × N in {1000, 5000, 15000, 40000}
 *       × lineup {zero, half, full} = 48 cells. Lineup states use the preset σ / attendance spread with no
 *       artist fees entered (talent = budget C48), so the grid isolates the simulator's own behaviour.
 * Metrics per cell: P10/P50/P90 of revenue, expenses, net, break-even per head (expenses / attendance, per draw),
 *       P(profit), and deterministic G3 / K22 / K47 / K2.
 * A shift is flagged when |Δ| > threshold% of max(|ref|, 5% of ref expenses P50) — avoids false alarms near zero net.
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");
const { loadSim, runScenario } = require("./lib/sim_node.js");

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v == null || v.startsWith("--") ? true : v;
}
const root = path.join(__dirname, "..");
const draws = Number(arg("draws", 2000));
const seed = Number(arg("seed", 20261214));
const threshold = Number(arg("threshold", 1));
const compareRef = arg("compare", null);
const againstBaseline = !!arg("against-baseline", false);
const baselinePath = path.resolve(root, arg("baseline", "benchmarks/baseline.json"));
const reportBase = path.resolve(root, arg("report", "reports/benchmark_diff"));
const TYPES = ["multiday_camping", "city", "homegrown", "remote_city"];
const SIZES = [1000, 5000, 15000, 40000];
const LINEUPS = ["zero", "half", "full"];
const METRICS = ["revenue", "expenses", "net", "break_even_per_head"];

function git(cmd, cwd) { return execSync("git " + cmd, { cwd: cwd || root, stdio: ["ignore", "pipe", "pipe"] }).toString().trim(); }

function runGrid(simRoot, label) {
  const sim = loadSim(simRoot);
  const cells = [];
  for (const et of TYPES) for (const N of SIZES) for (const ls of LINEUPS) {
    let opts, note = "";
    if (sim.P && sim.presetsModel && sim.presetsModel.event_types[et]) {
      const res = sim.P.resolve({ event_type: et, lineup_status: ls }, sim.model);
      opts = sim.P.applyToOptions({ N, wizard: {}, scaleAncillaries: true }, res);
    } else {
      opts = { N, wizard: {}, scaleAncillaries: true };
      note = "no presets in this ref — Master Budget defaults";
    }
    const r = runScenario(sim, opts, { draws, seed });
    const cell = { key: et + "|" + N + "|" + ls, event_type: et, N, lineup: ls, note,
      det: { G3: r.det.G3, K22: r.det.K22, K47: r.det.K47, K2: r.det.K2 }, pProfit: r.mc.pProfit };
    for (const m of METRICS) cell[m] = r.bands[m];
    cells.push(cell);
  }
  let commit = "unknown", dirty = false;
  try { commit = git("rev-parse --short HEAD", simRoot); dirty = git("status --porcelain -- js budget_model.json presets_model.json rfid_model.json safety_weather_model.json", simRoot).length > 0; } catch (e) {}
  const h = require("crypto").createHash("sha256");
  for (const f of sim.loaded.concat(["budget_model.json", "presets_model.json", "rfid_model.json", "safety_weather_model.json"])) {
    const fp = path.join(simRoot, f);
    if (fs.existsSync(fp)) h.update(f + "\0" + fs.readFileSync(fp));
  }
  return { label, commit, dirty, sim_files_sha256: h.digest("hex").slice(0, 16), draws, seed, generated: new Date().toISOString(), grid: { types: TYPES, sizes: SIZES, lineups: LINEUPS }, cells };
}

function diff(ref, cur) {
  const rows = [];
  const byKey = Object.fromEntries(ref.cells.map((c) => [c.key, c]));
  for (const c of cur.cells) {
    const r = byKey[c.key];
    if (!r) { rows.push({ key: c.key, metric: "(cell)", ref: null, cur: null, delta: null, pct: null, flag: true, why: "missing in ref" }); continue; }
    const floor = 0.05 * Math.abs(r.expenses.p50);
    const add = (metric, a, b) => {
      const d = b - a, den = Math.max(Math.abs(a), floor, 1e-9);
      const pct = (d / den) * 100;
      rows.push({ key: c.key, metric, ref: a, cur: b, delta: d, pct, flag: Math.abs(pct) > threshold });
    };
    for (const m of METRICS) for (const q of ["p10", "p50", "p90"]) {
      if (m === "break_even_per_head") {
        const a = r[m][q], b = c[m][q];
        rows.push({ key: c.key, metric: m + "." + q, ref: a, cur: b, delta: b - a, pct: ((b - a) / Math.abs(a)) * 100, flag: Math.abs(((b - a) / Math.abs(a)) * 100) > threshold });
      } else add(m + "." + q, r[m][q], c[m][q]);
    }
    rows.push({ key: c.key, metric: "pProfit", ref: r.pProfit, cur: c.pProfit, delta: c.pProfit - r.pProfit, pct: (c.pProfit - r.pProfit) * 100, flag: Math.abs(c.pProfit - r.pProfit) * 100 > threshold * 5, unit: "pp" });
  }
  return rows;
}

const money = (v) => (v == null || !Number.isFinite(v) ? "—" : (v < 0 ? "−$" : "$") + Math.round(Math.abs(v)).toLocaleString("en-US"));
function fmtVal(metric, v) { return metric === "pProfit" ? (v * 100).toFixed(1) + "%" : metric.startsWith("break_even") ? "$" + v.toFixed(2) : money(v); }

function printSummary(b) {
  console.log("\nBaseline " + b.label + " @ " + b.commit + (b.dirty ? " (+uncommitted sim changes)" : "") + " · sim files " + b.sim_files_sha256 + " — " + b.cells.length + " cells, " + b.draws + " draws, seed " + b.seed);
  console.log("event_type        N       lineup  revenue P50    expenses P50   net P10        net P50        net P90        BE/head P50  P(profit)");
  for (const c of b.cells) {
    console.log(c.event_type.padEnd(17), String(c.N).padEnd(7), c.lineup.padEnd(7), money(c.revenue.p50).padStart(12), money(c.expenses.p50).padStart(13), money(c.net.p10).padStart(13), money(c.net.p50).padStart(13), money(c.net.p90).padStart(13), ("$" + c.break_even_per_head.p50.toFixed(2)).padStart(11), ((c.pProfit * 100).toFixed(1) + "%").padStart(9));
  }
}

function report(ref, cur, rows) {
  const flagged = rows.filter((r) => r.flag);
  const cellsFlagged = new Set(flagged.map((r) => r.key));
  let md = "# Monte Carlo benchmark diff\n\nRef **" + ref.label + "** @ " + ref.commit + " vs current **" + cur.label + "** @ " + cur.commit + (cur.dirty ? " (+uncommitted)" : "") + " · " + cur.draws + " draws, seed " + cur.seed + " · threshold " + threshold + "%\n\n";
  md += "**" + flagged.length + " metric shift(s) flagged in " + cellsFlagged.size + " of " + cur.cells.length + " cells.**\n\n";
  if (flagged.length) {
    md += "| Cell (type · N · lineup) | Metric | Ref | Current | Δ | Δ% |\n|---|---|---|---|---|---|\n";
    for (const r of flagged) md += "| " + r.key.split("|").join(" · ") + " | " + r.metric + " | " + (r.ref == null ? "—" : fmtVal(r.metric, r.ref)) + " | " + (r.cur == null ? "—" : fmtVal(r.metric, r.cur)) + " | " + (r.delta == null ? "—" : r.metric === "pProfit" ? (r.delta * 100).toFixed(1) + " pp" : r.metric.startsWith("break_even") ? r.delta.toFixed(2) : money(r.delta)) + " | " + (r.pct == null ? r.why : (r.pct >= 0 ? "+" : "") + r.pct.toFixed(2) + (r.unit === "pp" ? " pp" : "%")) + " |\n";
  } else md += "No shifts above threshold — the change is neutral for every event type × size × lineup cell.\n";
  return { md, flagged };
}

let cur;
if (compareRef || againstBaseline) {
  let ref;
  if (againstBaseline) {
    ref = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
    ref.label = "baseline.json";
  } else {
    const wt = fs.mkdtempSync(path.join(os.tmpdir(), "ff-bench-"));
    try {
      git("worktree add --detach " + JSON.stringify(wt) + " " + JSON.stringify(compareRef));
      ref = runGrid(wt, String(compareRef));
    } finally {
      try { git("worktree remove --force " + JSON.stringify(wt)); } catch (e) { fs.rmSync(wt, { recursive: true, force: true }); try { git("worktree prune"); } catch (e2) {} }
    }
  }
  cur = runGrid(root, "working tree");
  const rows = diff(ref, cur);
  const { md, flagged } = report(ref, cur, rows);
  fs.mkdirSync(path.dirname(reportBase), { recursive: true });
  fs.writeFileSync(reportBase + ".json", JSON.stringify({ ref: { label: ref.label, commit: ref.commit }, cur: { label: cur.label, commit: cur.commit, dirty: cur.dirty }, threshold, rows }, null, 2) + "\n");
  fs.writeFileSync(reportBase + ".md", md);
  console.log(md);
  console.log("Wrote " + path.relative(root, reportBase) + ".json and .md");
  if (arg("write", false) === true) { fs.writeFileSync(baselinePath, JSON.stringify(cur, null, 2) + "\n"); console.log("Updated " + path.relative(root, baselinePath)); }
  process.exit(flagged.length && arg("fail-on-flag", false) ? 1 : 0);
} else {
  cur = runGrid(root, "working tree");
  printSummary(cur);
  if (!arg("no-write", false)) {
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, JSON.stringify(cur, null, 2) + "\n");
    console.log("\nWrote " + path.relative(root, baselinePath));
  }
}
