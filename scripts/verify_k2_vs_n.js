#!/usr/bin/env node
/**
 * v1.5 FIX 1: K2 break-even and C80 sales tax follow attendance N exactly like
 * the Master Budget (per-ticket cells =C/K1 recompute; hand-typed constants stay).
 * Targets: budget_model.json sheet_targets_vs_N (LibreOffice recalculation of the
 * workbook with K1 = N). Ancillaries fixed as in sheet (scaleAncillaries:false).
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const sandbox = { console };
sandbox.window = sandbox;
sandbox.global = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, "js/budget_engine.js"), "utf8"), sandbox);
const model = JSON.parse(fs.readFileSync(path.join(root, "budget_model.json"), "utf8"));
const E = sandbox.BudgetEngine;
const T = model.sheet_targets_vs_N.cells;

let fails = 0;
function chk(label, sheet, eng, tol) {
  const ok = Math.abs(eng - sheet) <= tol;
  if (!ok) fails++;
  console.log((ok ? "PASS" : "FAIL") + "  " + label.padEnd(26) + " sheet " + sheet.toFixed(4).padStart(16) + "  engine " + eng.toFixed(4).padStart(16) + "  Δ " + (eng - sheet).toFixed(4));
}

for (const key of Object.keys(T)) {
  const N = Number(key);
  const t = T[key];
  const r = E.compute(model, { N, scaleAncillaries: false, wizard: {}, rfid: { enabled: false }, safetyWeather: { enabled: false }, sponsorsBooths: { enabled: false } });
  const salesTax = model.departments.find((d) => d.id === "annual_ops").lines.find((l) => l.cell === "C80");
  const c80 = E.lineCost(salesTax, N, { revenue: r.K22, k2: r.K2, N0: r.N0 });
  console.log("— N=" + N);
  chk("K2 break-even ($)", t.K2, r.K2, 0.01);
  chk("C80 sales tax", t.C80, c80, 1);
  chk("C81 annual ops", t.C81, r.departments.annual_ops, 1);
  chk("C58 ticketing", t.C58, r.departments.ticketing, 1);
  chk("G3 total opex", t.G3, r.G3, 1);
  chk("K22 revenue", t.K22, r.K22, 1);
  chk("K24 pre-ancillary", t.K24, r.K24, 1);
  chk("K47 full profit", t.K47, r.K47, 1);
}
// K2 must fall as N rises
const k = [5000, 7888, 12000, 20000].map((n) => E.computeBreakEvenK2(model, n).K2);
const mono = k.every((v, i) => i === 0 || v < k[i - 1]);
if (!mono) fails++;
console.log((mono ? "PASS" : "FAIL") + "  K2 decreases with N: " + k.map((v) => v.toFixed(2)).join(" > "));
console.log(fails ? "FAILED (" + fails + ")" : "ALL K2-vs-N CHECKS PASSED");
process.exit(fails ? 1 : 0);
