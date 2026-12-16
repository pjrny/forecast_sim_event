"use strict";
// Fixes sales-tax coefficient so the sheet reproduces the simulator's C80 exactly: tax = coef * Summary K2-ref.
const fs = require("fs"), path = require("path");
const D = path.join("/workspace/forecast_sim_event/templates/by_type");
for (const f of fs.readdirSync(D).filter((x) => x.endsWith(".spec.json"))) {
  const s = JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
  const t = s.lines.find((l) => l.kind === "sales_tax");
  if (t) { t.a = t.sim_amount / s.sim.K2 / s.inputs.N; t.sim_k2 = s.sim.K2; }
  fs.writeFileSync(path.join(D, f), JSON.stringify(s, null, 1));
}
console.log("ok");
