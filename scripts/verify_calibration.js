#!/usr/bin/env node
/**
 * v1.6 calibration verify:
 * 1) Default preset (multi-day camping + 0% booked) still reconciles to the Master Budget at N=7888.
 * 2) Calibrated preset defaults are in the assumption ledger with source "Event calibration file (n=...)"; default preset has none.
 * 3) calibration_festivals.json: compact, active-only, no contact/ticket/url fields, attendance never 0.
 * 4) Competitor search (calibration + festivals.json, deduped by name+city): Houston TX in spring returns results; no NaN.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.join(__dirname, "..");
const sandbox = { console };
sandbox.window = sandbox;
sandbox.global = sandbox;
vm.createContext(sandbox);
const presetsModel = JSON.parse(fs.readFileSync(path.join(root, "presets_model.json"), "utf8"));
sandbox.PRESETS_MODEL = presetsModel;
for (const f of ["js/budget_engine.js", "js/monte_carlo.js", "js/presets.js", "js/competitor_score.js", "js/competitors.js"]) {
  vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
}
const model = JSON.parse(fs.readFileSync(path.join(root, "budget_model.json"), "utf8"));
const E = sandbox.BudgetEngine, MC = sandbox.MonteCarlo, P = sandbox.Presets, CS = sandbox.CompetitorScore, C = sandbox.Competitors;
const T = model.sheet_targets_at_N0;
let fails = 0;
const ok = (c, msg) => { console.log((c ? "PASS " : "FAIL ") + msg); if (!c) fails++; };

// 1) default preset reconcile
ok(model.baseline.N0 === 7888, "Master Budget N0 unchanged = 7888");
ok(E.reconcileAtN0(model).pass === true, "BudgetEngine.reconcileAtN0 PASS at N=7888");
const def = P.resolve({}, model);
ok(def.is_default && def.patch === null && def.suggest.N == null, "default preset = multi-day camping + 0% booked, empty patch, no N override");
const r0 = E.compute(model, P.applyToOptions({ N: 7888, scaleAncillaries: false, wizard: {}, rfid: { enabled: false }, safetyWeather: { enabled: false }, sponsorsBooths: { enabled: false } }, def));
for (const k of ["G3", "K2", "K22", "K24", "K30", "K47"]) ok(Math.abs(r0[k] - T[k]) <= (k === "K2" ? 0.01 : 1), "default preset " + k + " " + r0[k].toFixed(2) + " ≡ sheet " + T[k].toFixed(2));
ok(!def.ledger.some((r) => /Event calibration file/.test(String(r.source))), "default preset ledger has no calibration-changed rows");

// 2) calibrated defaults in the ledger
const city = P.resolve({ event_type: "city" }, model), hg = P.resolve({ event_type: "homegrown" }, model);
const rowsOf = (res) => res.ledger.filter((r) => /^Event calibration file \(n=\d+/.test(String(r.source)));
ok(city.suggest.N === 5000 && rowsOf(city).length === 1, "city default N 7,888 → 5,000 in ledger: " + (rowsOf(city)[0] || {}).source);
ok(hg.suggest.show_days === 2 && rowsOf(hg).length === 1, "homegrown default days 1 → 2 in ledger: " + (rowsOf(hg)[0] || {}).source);
const camp = P.resolve({ event_type: "remote_city" }, model);
ok(camp.suggest.show_days === 3 && camp.suggest.N == null && rowsOf(camp).length === 0, "camping preset unchanged (n with attendance = 10 < 30)");
for (const [id, et] of Object.entries(presetsModel.event_types)) {
  for (const c of et.calibration || []) {
    ok(/^Event calibration file \(n=\d+/.test(c.source) && (!c.applied || (et.suggest[c.key] === c.new)), id + " calibration " + c.key + (c.applied ? " applied" : " kept") + " (" + c.source.slice(0, 40) + "…)");
    if (c.applied) ok(c.n >= 30, id + " " + c.key + " applied only with n>=30 (n=" + c.n + ")");
  }
  const res = P.resolve({ event_type: id }, model);
  const N = res.suggest.N || 7888;
  const r = E.compute(model, P.applyToOptions({ N, wizard: {}, scaleAncillaries: true }, res));
  const mc = MC.run(model, P.applyToOptions({ N, wizard: {}, scaleAncillaries: true }, res), { draws: 300, seed: 5 });
  ok([r.G3, r.K22, r.K24, r.K47, mc.P10, mc.P50, mc.P90].every(Number.isFinite), id + " runs at N=" + N + " — no NaN");
}

// 3) payload hygiene
const rawPath = path.join(root, "calibration_festivals.json");
const bytes = fs.statSync(rawPath).size;
const payload = JSON.parse(fs.readFileSync(rawPath, "utf8"));
console.log("INFO payload " + (bytes / 1024).toFixed(0) + " KB, " + payload.rows.length + " rows");
ok(bytes < 2 * 1024 * 1024, "payload < 2 MB");
ok(!payload.fields.some((f) => /ticket|price|contact|email|phone|url|capacity/i.test(f)), "no ticket/contact/url fields: " + payload.fields.join(","));
const ia = payload.fields.indexOf("attendance");
ok(!payload.rows.some((r) => r[ia] === 0), "attendance never 0 (blank = unknown)");
ok(payload.rows.length === 10057, "10,057 active rows (10,064 minus 4 defunct, 3 unconfirmed)");
ok(!JSON.stringify(payload).match(/@[a-z0-9-]+\./i), "no email-like strings in payload");

// 4) competitor search
const cal = CS.buildCalibration(payload);
const festivals = JSON.parse(fs.readFileSync(path.join(root, "festivals.json"), "utf8"));
const houston = CS.placeFor(cal, "Houston", "TX");
ok(!!houston && houston.lat > 29 && houston.lat < 30.5, "Houston TX centroid derived from calibration rows");
const input = { category: "Music", type: "Music", subcategory: "Electronic", state: "TX", city: "Houston", start: "2027-04-17", end: "2027-04-18", attendance: 5000, N: 5000, nowYear: 2026 };
const out = C.match(input, festivals, cal);
console.log("INFO " + out.message);
out.matches.forEach((m) => console.log("INFO  score " + m.score + " " + m.festival.name + " · " + m.festival.city + ", " + m.festival.state + " [" + m.source + (m.distance_mi != null ? ", " + m.distance_mi + " mi" : "") + "] " + (m.slotLabel || "")));
ok(out.matches.length >= 5, "Houston TX spring search returns results (" + out.matches.length + ")");
ok(out.matches.some((m) => m.source === "calibration" && m.distance_mi != null && m.distance_mi <= 150), "includes calibration listings within 150 mi");
const wide = CS.topNMerged(input, festivals, cal, 40).top;
const slotRows = wide.filter((m) => m.slot);
ok(slotRows.length > 0 && slotRows.every((m) => /typical weekend slot/.test(m.slotLabel) && m.source === "calibration"), "date clashes labelled 'typical weekend slot — not a confirmed date' (" + slotRows.length + " of top 40)");
ok(!out.matches.some((m) => m.source === "directory" && m.slotLabel), "directory rows never carry the weekend-slot label");
ok(out.matches.every((m) => Number.isFinite(m.score) && (m.distance_mi == null || Number.isFinite(m.distance_mi))), "no NaN in scores/distances");
ok(out.deduped > 1000, "festivals.json rows deduped against calibration by name+city (" + out.deduped + " removed)");
const keys = new Set();
const dupes = out.matches.filter((m) => { const k = (m.festival.name + "|" + m.festival.city).toLowerCase(); const d = keys.has(k); keys.add(k); return d; });
ok(!dupes.length, "no duplicate name+city in results");
// without calibration (fallback) still works
const out2 = C.match(input, festivals, null);
ok(out2.matches.length > 0, "fallback (festivals.json only) still returns results");
// other input shapes never NaN
for (const inp of [{ state: "CA", city: "Nowhere", start: "2027-07-01", attendance: 20000 }, { category: "Food", state: "NY", city: "New York", start: "2027-09-10", end: "2027-09-12" }, { city: "Austin", state: "TX" }]) {
  const o = C.match(Object.assign({ nowYear: 2026 }, inp), festivals, cal);
  ok(o.matches.every((m) => Number.isFinite(m.score)), "no NaN for " + JSON.stringify(inp));
}

// 5) festivals.json — no contact / email / phone fields (client-shipped directory)
const festPath = path.join(root, "festivals.json");
const festBytes = fs.statSync(festPath).size;
const festivalsRaw = fs.readFileSync(festPath, "utf8");
const festList = JSON.parse(festivalsRaw);
console.log("INFO festivals.json " + (festBytes / 1024).toFixed(0) + " KB, " + festList.length + " rows");
ok(Array.isArray(festList) && festList.length === 26780, "festivals.json still has 26,780 listings");
const festKeys = new Set();
festList.forEach((r) => Object.keys(r).forEach((k) => festKeys.add(k)));
ok(![...festKeys].some((k) => /contact|email|phone|url/i.test(k)), "festivals.json keys have no contact/email/phone/url: " + [...festKeys].sort().join(","));
ok(!festivalsRaw.match(/[A-Z0-9._%+\-]+@[A-Z0-9.\-]+\.[A-Z]{2,}/i), "festivals.json has no email-like strings");

console.log(fails ? "\nFAILED (" + fails + ")" : "\nALL CALIBRATION CHECKS PASSED");
process.exit(fails ? 1 : 0);
