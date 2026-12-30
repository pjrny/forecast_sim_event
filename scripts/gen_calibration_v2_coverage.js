#!/usr/bin/env node
"use strict";
// Regenerate Calibration v2 coverage documentation from data/benchmarks/calibration_v2_eval.json.
// Usage: node scripts/gen_calibration_v2_coverage.js [--pr] <report.md> [more report/PR markdown files...]
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..");
const ev = JSON.parse(fs.readFileSync(path.join(root, "data/benchmarks/calibration_v2_eval.json"), "utf8"));
const o = ev.overall;
const pct = (v) => Number(v).toFixed(1) + "%";
const width = (v) => v == null ? "—" : Number(v).toFixed(2) + "×";
const ci = (v) => "[" + pct(v[0]) + "–" + pct(v[1]) + "]";
const count = (v, hits) => pct(v) + " (" + hits + ")";
const metrics = ["total_expenses", "talent", "revenue", "ticket_revenue"]
  .filter((k) => ev.coverage_by_metric[k])
  .concat(Object.keys(ev.coverage_by_metric).filter((k) => !["total_expenses", "talent", "revenue", "ticket_revenue"].includes(k)));

function table() {
  const rows = [
    "| Metric | n | Main Cov | Raw MC v2 Cov (Med `P90/P10`) | Log-CQR LOO Cov (95% Wilson CI) | Med `P90/P10` |",
    "|---|---:|---:|---:|---:|---:|",
    "| **Overall (clustered fields)** | " + o.v2_cqr_loo_hits.split("/")[1] + " | " +
      count(o.main_p10_p90_coverage_pct, o.main_p10_p90_hits) + " | " +
      count(o.v2_raw_p10_p90_coverage_pct, o.v2_raw_p10_p90_hits) + " · " + width(o.raw_median_p90_p10) + " | **" +
      count(o.v2_cqr_loo_coverage_pct, o.v2_cqr_loo_hits) + " " + ci(o.v2_cqr_overall_wilson_95_ci) + "** | **" +
      width(o.cqr_median_p90_p10) + "** |",
    "| **Per-festival (all fields in band)** | " + o.per_festival_fully_covered_hits.split("/")[1] + " | — | — | **" +
      count(o.per_festival_fully_covered_pct, o.per_festival_fully_covered_hits) + " " +
      ci(o.per_festival_fully_covered_wilson_95_ci) + "** | — |",
  ];
  for (const k of metrics) {
    const m = ev.coverage_by_metric[k];
    rows.push("| `" + k + "` | " + m.n + " | " + count(m.main_pct, m.main_hits) + " | " +
      count(m.v2_raw_pct, m.v2_raw_hits) + " · " + width(m.raw_median_p90_p10) + " | **" +
      count(m.v2_cqr_pct, m.v2_cqr_hits) + " " + ci(m.v2_cqr_wilson_95_ci) + "** | **" +
      width(m.cqr_median_p90_p10) + "** |");
  }
  return rows.join("\n");
}

function bullets() {
  const rows = [
    "- Overall clustered fields: **" + count(o.v2_cqr_loo_coverage_pct, o.v2_cqr_loo_hits) + " " +
      ci(o.v2_cqr_overall_wilson_95_ci) + "**, median `P90/P10 = " + width(o.cqr_median_p90_p10) +
      "` (raw MC v2: " + count(o.v2_raw_p10_p90_coverage_pct, o.v2_raw_p10_p90_hits) + ", " +
      width(o.raw_median_p90_p10) + "; main: " + pct(o.main_p10_p90_coverage_pct) + ")",
    "- Per-festival fully covered: **" + count(o.per_festival_fully_covered_pct, o.per_festival_fully_covered_hits) +
      " " + ci(o.per_festival_fully_covered_wilson_95_ci) + "**",
  ];
  for (const k of metrics) {
    const m = ev.coverage_by_metric[k];
    rows.push("- `" + k + "`: " + count(m.v2_cqr_pct, m.v2_cqr_hits) + " " + ci(m.v2_cqr_wilson_95_ci) +
      ", `P90/P10 = " + width(m.cqr_median_p90_p10) + "`");
  }
  return rows.join("\n");
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: node scripts/gen_calibration_v2_coverage.js <report or PR markdown file> [...]");
  process.exit(1);
}
for (const f of files) {
  let s = fs.readFileSync(f, "utf8");
  const t = /^\| Metric \| n \| Main Cov \|[^\n]*\n(?:\|[^\n]*(?:\n|$))+/m;
  const b = /^- Overall clustered fields: [^\n]*(?:\n- [^\n]*)*/m;
  if (t.test(s)) s = s.replace(t, () => table() + "\n");
  else if (b.test(s)) s = s.replace(b, () => bullets());
  else throw new Error("No coverage section found in " + f);
  fs.writeFileSync(f, s);
  console.log("Updated coverage in " + f);
}
