#!/usr/bin/env node
/** End-to-end verification of strict add-on validation in the local Simulations Worker. */
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { pathToFileURL } = require("url");
const { loadSim } = require("./lib/sim_node.js");

const root = path.resolve(__dirname, "..");
const poc = path.join(root, "poc", "cloudflare-engine");

(async () => {
  execFileSync(process.execPath, ["build.mjs"], { cwd: poc, stdio: "pipe" });
  const worker = (await import(pathToFileURL(path.join(poc, "dist", "worker.js")).href)).default;
  const token = crypto.randomBytes(32).toString("hex");
  const env = {
    SIM_TOKENS_JSON: JSON.stringify({
      [token]: { bot: "validation-test", scopes: ["festival:read", "festival:write"] },
    }),
  };

  async function post(body, raw) {
    const response = await worker.fetch(new Request("http://localhost/v1/festival/simulate", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: raw !== undefined ? raw : JSON.stringify(body),
    }), env);
    return { status: response.status, body: await response.json() };
  }

  let accepted = 0;
  let rejected = 0;
  async function accept(options, preset) {
    const body = { options: Object.assign({ N: 7888 }, options), mc: false };
    if (preset) body.preset = preset;
    const r = await post(body);
    assert.strictEqual(r.status, 200, "expected valid input: " + JSON.stringify(body) + " → " + JSON.stringify(r.body));
    assert.deepStrictEqual(r.body.input.options, JSON.parse(JSON.stringify(body.options)), "valid input must not be rewritten");
    accepted++;
    return r.body;
  }
  async function reject(options, field, message) {
    const r = await post({ options: Object.assign({ N: 7888 }, options), mc: false });
    assert.strictEqual(r.status, 400, "expected rejection: " + JSON.stringify(options) + " → " + JSON.stringify(r.body));
    assert.strictEqual(r.body.error, "validation_failed");
    assert(Array.isArray(r.body.details), "error details missing");
    const p = "$.options." + field;
    assert(r.body.details.some((x) => x.startsWith(p + ":") && (!message || message.test(x))),
      "expected error for " + p + " " + (message || "") + ", got " + JSON.stringify(r.body.details));
    rejected++;
  }

  const base = await accept({ scaleAncillaries: false });
  assert.strictEqual(base.deterministic.G3.toFixed(2), "1210666.57");
  assert.strictEqual(base.deterministic.K2.toFixed(4), "168.0930");
  assert.strictEqual(base.deterministic.K22.toFixed(2), "1971593.77");
  assert.strictEqual(base.deterministic.K47.toFixed(2), "959827.20");

  const blocks = ["rfid", "safetyWeather", "safety_weather", "sponsorsBooths", "sponsors_booths",
    "wizard", "ancillaryOverrides", "preset", "ticketBuild"];
  for (const b of blocks) {
    await accept({ [b]: {} });
    for (const bad of [null, [], "abc", 1, true].filter((v) => !(b === "ticketBuild" && Array.isArray(v)))) {
      await reject({ [b]: bad }, b, /expected object/);
    }
    if (b !== "ticketBuild") await reject({ [b]: { totally_unknown_key: 5 } }, b + ".totally_unknown_key", /unknown field/);
  }

  const off = await accept({
    scaleAncillaries: false,
    rfid: { enabled: false, travelers: 3 },
    safetyWeather: { enabled: false, show_days: 2 },
    sponsorsBooths: { enabled: false, site_cost: 100 },
  });
  assert.deepStrictEqual(off.deterministic, base.deterministic, "disabled add-ons must change nothing");

  // [builder, field path] for every numeric input group.
  const numeric = [
    [(x) => ({ rfid: { enabled: true, show_days: x } }), "rfid.show_days", 1, 365],
    [(x) => ({ rfid: { enabled: true, active_days: 365, travelers: x } }), "rfid.travelers", 0, 1000000],
    [(x) => ({ rfid: { enabled: true, locals: x } }), "rfid.locals", 0, 1000000],
    [(x) => ({ rfid: { enabled: true, orders: x } }), "rfid.orders", 0, 1000000],
    [(x) => ({ rfid: { enabled: true, qtyOverrides: { scanner: x } } }), "rfid.qtyOverrides.scanner", 0, 1000000],
    [(x) => ({ ancillaryOverrides: { net_merch: x } }), "ancillaryOverrides.net_merch", 0, 1e9],
    [(x) => ({ wizard: { marketingPct: x } }), "wizard.marketingPct", 5, 40],
    [(x) => ({ preset: { dept_mult: { site: x } } }), "preset.dept_mult.site", 0, 100],
    [(x) => ({ preset: { line_mult: { venue: x } } }), "preset.line_mult.venue", 0, 100],
    [(x) => ({ preset: { line_rate: { venue: x } } }), "preset.line_rate.venue", 0, 100000],
    [(x) => ({ preset: { line_per_head: { venue: x } } }), "preset.line_per_head.venue", 0, 100000],
    [(x) => ({ preset: { ancillary_mult: { net_merch: x } } }), "preset.ancillary_mult.net_merch", 0, 100],
    [(x) => ({ preset: { talent_amount: x } }), "preset.talent_amount", 0, 1e9],
    [(x) => ({ preset: { talent_known: x } }), "preset.talent_known", 0, 1e9],
    [(x) => ({ preset: { adders: [{ dept: "site", id: "extra", label: "Extra", per_head: x }] } }), "preset.adders[0].per_head", 0, 100000],
    [(x) => ({ ticketBuild: [{ price: x, qty: 7888 }] }), "ticketBuild[0].price", 0, 100000],
    [(x) => ({ ticketBuild: [{ price: 100, qty: x }] }), "ticketBuild[0].qty", 0, 1000000],
    [(x) => ({ ticketBuild: [{ price: 100, qty: 0, max: x }] }), "ticketBuild[0].max", 0, 1000000],
  ];
  for (const k of ["safetyWeather", "safety_weather"]) {
    for (const [f, lo, hi] of [
      ["peak_occupancy", 0, 1000000], ["show_days", 0, 365], ["load_in_days", 0, 365],
      ["weather_service_budget", 0, 1e9], ["cancellation_reserve_pct", 0, 100],
      ["lightning_stand_down_miles", 0, 10000], ["wind_hold_mph", 0, 1000],
      ["nearest_hospital_minutes", 0, 100000], ["month", 1, 12],
    ]) numeric.push([(x) => ({ [k]: { enabled: true, [f]: x } }), k + "." + f, lo, hi]);
    numeric.push([(x) => ({ [k]: { enabled: true, qtyOverrides: { radios_command_post: x } } }), k + ".qtyOverrides.radios_command_post", 0, 1000000]);
  }
  for (const k of ["sponsorsBooths", "sponsors_booths"]) {
    numeric.push(
      [(x) => ({ [k]: { enabled: true, site_cost: x } }), k + ".site_cost", 0, 1e9],
      [(x) => ({ [k]: { enabled: true, sponsors: [{ count: x, fee: 100 }] } }), k + ".sponsors[0].count", 0, 1000000],
      [(x) => ({ [k]: { enabled: true, sponsors: [{ count: 1, fee: x }] } }), k + ".sponsors[0].fee", 0, 1e9],
      [(x) => ({ [k]: { enabled: true, booths: [{ count: x, price: 100 }] } }), k + ".booths[0].count", 0, 1000000],
      [(x) => ({ [k]: { enabled: true, booths: [{ count: 1, price: x }] } }), k + ".booths[0].price", 0, 100000]
    );
  }
  for (const [make, field, lo, hi] of numeric) {
    await accept(make(lo));
    await accept(make(hi));
    await reject(make(-1), field, /out of range/);
    await reject(make(hi + 1), field, /out of range/);
    for (const bad of ["1", "", true, []]) await reject(make(bad), field, /expected number/);
    const nullable = /\.(peak_occupancy|max)$/.test(field);
    if (!nullable) await reject(make(null), field, /expected number/);
  }

  // RFID adoption is not an engine input; reject it rather than silently ignoring it.
  for (const enabled of [true, false]) {
    for (const adoption of [-5, -0.01, 1.01, 2]) {
      await reject({ rfid: { enabled, adoption } }, "rfid.adoption", /out of range \[0, 1\]/);
    }
    for (const adoption of ["0.5", "", null, true, [], {}]) {
      await reject({ rfid: { enabled, adoption } }, "rfid.adoption", /expected number/);
    }
    for (const adoption of [0, 0.5, 1]) {
      await reject({ rfid: { enabled, adoption } }, "rfid.adoption", /unknown field/);
    }
  }
  await reject({ rfid: { enabled: false, travelers: -2 } }, "rfid.travelers", /out of range/);
  await reject({ rfid: { show_days: 0 } }, "rfid.show_days", /out of range/);
  await reject({ rfid: { active_days: -1 } }, "rfid.active_days", /out of range/);
  await reject({ rfid: { show_days: 3, active_days: 2 } }, "rfid.active_days", /greater than or equal/);
  await reject({ safetyWeather: { rain_prob: "x" } }, "safetyWeather.rain_prob", /expected number/);
  await reject({ safetyWeather: { rain_prob: 1.5 } }, "safetyWeather.rain_prob", /out of range \[0, 1\]/);

  for (const k of ["rfid", "safetyWeather", "safety_weather", "sponsorsBooths", "sponsors_booths"]) {
    await reject({ [k]: { enabled: "yes" } }, k + ".enabled", /expected boolean/);
    await reject({ [k]: { enabled: 1 } }, k + ".enabled", /expected boolean/);
  }
  await reject({ safetyWeather: {} , safety_weather: {} }, "safety_weather", /cannot be combined/);
  await reject({ sponsorsBooths: {}, sponsors_booths: {} }, "sponsors_booths", /cannot be combined/);

  await reject({ rfid: { qtyOverrides: { typo: 1 } } }, "rfid.qtyOverrides.typo", /unknown field/);
  await reject({ rfid: { qtyOverrides: [] } }, "rfid.qtyOverrides", /expected object/);
  await reject({ rfid: { cashlessMode: "bad" } }, "rfid.cashlessMode", /must be one of/);
  await reject({ safetyWeather: { venue_mode: "moon" } }, "safetyWeather.venue_mode", /must be one of/);
  await reject({ safetyWeather: { camping: "bad" } }, "safetyWeather.camping", /must be one of/);
  await reject({ safetyWeather: { state: 5 } }, "safetyWeather.state", /expected string/);
  await reject({ safetyWeather: { month: 1.5 } }, "safetyWeather.month", /expected integer/);
  await reject({ safetyWeather: { start_date: "2027-02-30" } }, "safetyWeather.start_date", /expected date/);
  await reject({ safetyWeather: { start_date: 5 } }, "safetyWeather.start_date", /expected date/);
  await reject({ sponsorsBooths: { booths: [1, 2, 3] } }, "sponsorsBooths.booths[0]", /expected object/);
  await reject({ sponsorsBooths: { sponsors: [null] } }, "sponsorsBooths.sponsors[0]", /expected object/);
  await reject({ sponsorsBooths: { sponsors: "abc" } }, "sponsorsBooths.sponsors", /expected array/);
  await reject({ sponsorsBooths: { sponsors: [{ show_on_ticket: "false" }] } }, "sponsorsBooths.sponsors[0].show_on_ticket", /expected boolean/);
  await reject({ sponsorsBooths: { booths: [{ count: 1, price: 1, realization_share: 1.2 }] } }, "sponsorsBooths.booths[0].realization_share", /out of range \[0, 1\]/);
  await reject({ ticketBuild: { tiers: "abc" } }, "ticketBuild", /expected array/);
  await reject({ ticketBuild: [{ price: 100 }] }, "ticketBuild[0].qty", /required field/);
  await reject({ ticketBuild: [null] }, "ticketBuild[0]", /expected object/);
  await reject({ wizard: { days: {} } }, "wizard.days", /unknown field/);
  await reject({ wizard: { musicFocus: 1 } }, "wizard.musicFocus", /must be one of/);
  await reject({ wizard: { marketingHardCap: -1 } }, "wizard.marketingHardCap", /out of range/);
  await reject({ ancillaryOverrides: { food: 1 } }, "ancillaryOverrides.food", /unknown field/);
  await reject({ preset: { cost_multiplier: 1000000 } }, "preset.cost_multiplier", /unknown field/);
  await reject({ preset: { adders: [{ dept: "unknown", id: "x", per_head: 1 }] } }, "preset.adders[0].dept", /must be one of/);

  for (const [raw, field, message] of [
    ['{"options":{"rfid":{"travelers":1e999}}}', "rfid.travelers", /finite/],
    ['{"options":{"rfid":{"__proto__":{"enabled":true}}}}', "rfid.__proto__", /forbidden key/],
    ['{"options":{"sponsor":1},"mc":false}', null, null],
  ]) {
    const r = await post(null, raw);
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.error, "validation_failed");
    if (field) assert(r.body.details.some((x) => x.startsWith("$.options." + field + ":") && message.test(x)), JSON.stringify(r.body));
    rejected++;
  }

  // Browser-shaped inputs and every generated preset remain valid.
  const valid = await accept({
    rfid: { enabled: true, cashlessMode: "closed", show_days: 2, active_days: 4, travelers: 1, locals: 2, orders: 10, qtyOverrides: { scanner: 0 } },
    safetyWeather: {
      enabled: true, venue_mode: "hybrid", peak_occupancy: null, show_days: 2, load_in_days: 1,
      camping: true, nearest_hospital_minutes: 25, ahj_fire_permit_status: "unknown",
      lightning_stand_down_miles: 8, wind_hold_mph: 35, heat_index_cold_trigger: "",
      weather_service_budget: 2500, cancellation_reserve_pct: 5, qtyOverrides: {},
      state: "TX", city: "Houston", month: 6, start_date: "",
    },
    sponsorsBooths: {
      enabled: true, site_cost: 100,
      sponsors: [{ name: "Sponsor A", level: "Standard", count: 2, fee: 1000 }],
      booths: [{ category: "Craft", count: 10, price: 250, creates_sponsor: false }],
    },
    wizard: { musicFocus: "yes", experienceFocus: false, camping: "on", lastMinuteProduction: false, marketingPct: 16, marketingHardCap: null },
  });
  assert.notStrictEqual(valid.deterministic.K47, base.deterministic.K47);

  const tickets = await accept({
    ticketBuild: [{ name: "General admission", price: 100, qty: 7888, max: null, sales_start: "", sales_end: "2027-06-01", source: "sheet" }],
  });
  assert.strictEqual(tickets.deterministic.K22, 788800);

  const sim = loadSim(root);
  for (const event_type of Object.keys(sim.presetsModel.event_types)) {
    for (const lineup_status of Object.keys(sim.presetsModel.lineup_statuses)) {
      const res = sim.P.resolve({ event_type, lineup_status }, sim.model);
      if (res.patch) await accept({ preset: res.patch });
      await accept({}, { event_type, lineup_status });
    }
  }

  const mcValid = await post({ options: { N: 7888, safetyWeather: { enabled: true, state: "TX", month: 6 } }, mc: { draws: 20 } });
  assert.strictEqual(mcValid.status, 200, JSON.stringify(mcValid.body));

  // Whole-number counts; ticket quantities remain fractional to reproduce the Master Budget.
  const integerCases = [
    [(x) => ({ rfid: { enabled: true, orders: x } }), "rfid.orders"],
    [(x) => ({ rfid: { enabled: true, travelers: x } }), "rfid.travelers"],
    [(x) => ({ rfid: { enabled: true, locals: x } }), "rfid.locals"],
    [(x) => ({ rfid: { enabled: true, qtyOverrides: { scanner: x } } }), "rfid.qtyOverrides.scanner"],
    [(x) => ({ safetyWeather: { enabled: true, peak_occupancy: x } }), "safetyWeather.peak_occupancy"],
    [(x) => ({ safety_weather: { enabled: true, qtyOverrides: { radios_command_post: x } } }), "safety_weather.qtyOverrides.radios_command_post"],
    [(x) => ({ sponsorsBooths: { enabled: true, sponsors: [{ count: x, fee: 10 }] } }), "sponsorsBooths.sponsors[0].count"],
    [(x) => ({ sponsors_booths: { enabled: true, booths: [{ count: x, price: 10 }] } }), "sponsors_booths.booths[0].count"],
  ];
  for (const [make, field] of integerCases) {
    await accept(make(2));
    await reject(make(1.5), field, /expected integer/);
  }
  const fractionalTickets = await accept({
    ticketBuild: [
      { price: 100, qty: 7099.2, max: 7100, sales_start: "2027-05-01", sales_end: "2027-05-02" },
      { price: 100, qty: 788.8, max: 788.8 },
    ],
  });
  assert(Math.abs(fractionalTickets.deterministic.K22 - 788800) < 1e-6);
  await reject({ ticketBuild: [{ price: 100, qty: 11, max: 10 }] }, "ticketBuild[0].qty", /must not exceed max/);
  await reject({ ticketBuild: [{ price: 100, qty: 1, max: 0 }] }, "ticketBuild[0].qty", /must not exceed max/);
  for (const end of ["2027-05-01", "2027-04-30"]) {
    await reject({ ticketBuild: [{ price: 100, qty: 1, sales_start: "2027-05-01", sales_end: end }] },
      "ticketBuild[0].sales_end", /must be after sales_start/);
  }
  await reject({ wizard: { marketingPct: 4.99 } }, "wizard.marketingPct", /out of range \[5, 40\]/);
  await reject({ wizard: { marketingPct: 40.01 } }, "wizard.marketingPct", /out of range \[5, 40\]/);

  for (const patch of [{}, { dept_mult: { site: 1.2 } }]) {
    const conflict = await post({ options: { N: 7888, preset: patch }, preset: { event_type: "city" }, mc: false });
    assert.strictEqual(conflict.status, 400);
    assert.strictEqual(conflict.body.error, "validation_failed");
    assert(conflict.body.details.some((x) => x.startsWith("$.options.preset:") && x.includes("$.preset")));
    rejected++;
  }

  assert.deepStrictEqual(base.warnings, []);
  const plainMc = await post({ options: { N: 7888 }, mc: { draws: 5 } });
  assert.deepStrictEqual(plainMc.body.warnings, []);
  const noEffect = await accept({
    rfid: { enabled: true, cashlessMode: "closed", orders: 10, qtyOverrides: { mail_fulfill: 20 } },
    safetyWeather: { enabled: true, wind_hold_mph: 35, month: 6 },
    sponsorsBooths: { enabled: true, booths: [{ count: 1, price: 10, creates_sponsor: true }] },
    ticketBuild: [{ price: 100, qty: 7888, max: 8000 }],
    ticket: 199,
    cc_fee_rate: 0.05,
    marketingPct: 50,
    mc_attn_spread: 1,
  });
  for (const field of ["rfid.cashlessMode", "rfid.orders", "safetyWeather.wind_hold_mph", "safetyWeather.month",
    "sponsorsBooths.booths[0].creates_sponsor", "ticketBuild[0].max", "ticket", "cc_fee_rate", "marketingPct", "mc_attn_spread"]) {
    assert(noEffect.warnings.some((x) => x.startsWith("$.options." + field + ":")),
      "missing warning for " + field + ": " + JSON.stringify(noEffect.warnings));
  }
  const presetWarn = await accept({ mc_talent_sigma: 0.7 }, { event_type: "city" });
  assert(presetWarn.warnings.some((x) => x.startsWith("$.options.mc_talent_sigma:")));

  // Placeholder and dummy credentials must fail closed on both authenticated routes.
  const template = fs.readFileSync(path.join(poc, ".dev.vars.example"), "utf8");
  const templateLine = template.split(/\r?\n/).find((l) => l.startsWith("SIM_TOKENS_JSON="));
  const templateMap = JSON.parse(templateLine.slice("SIM_TOKENS_JSON=".length).trim().replace(/^'|'$/g, ""));
  const weakTokens = [
    ...Object.keys(templateMap),
    "REPLACE_WITH_" + crypto.randomBytes(24).toString("hex"),
    "replace_with_" + crypto.randomBytes(24).toString("hex"),
    ..."a0X".split("").map((c) => c.repeat(32)),
    "ab".repeat(16),
    "changeme".repeat(4),
    "test_".padEnd(32, "z"),
    "012345678901234567890123456789",
    "abcdefghijklmnopqrstuvwxyz",
  ];
  async function authStatus(route, presented, configured) {
    const response = await worker.fetch(new Request("http://localhost" + route, {
      method: "POST",
      headers: { authorization: "Bearer " + presented, "content-type": "application/json" },
      body: JSON.stringify(route.endsWith("/simulate") ? { mc: false } : {}),
    }), { SIM_TOKENS_JSON: JSON.stringify(configured) });
    await response.json();
    return response.status;
  }
  const grant = { bot: "validation-test", scopes: ["festival:read", "festival:write"] };
  for (const weak of weakTokens) {
    for (const route of ["/v1/festival/reconcile", "/v1/festival/simulate"]) {
      assert.strictEqual(await authStatus(route, weak, { [weak]: grant, [token]: grant }), 401,
        "placeholder or dummy token must be rejected");
    }
  }
  for (const route of ["/v1/festival/reconcile", "/v1/festival/simulate"]) {
    assert.strictEqual(await authStatus(route, token, { [weakTokens[0]]: grant, [token]: grant }), 200);
    assert.strictEqual(await authStatus(route, token, templateMap), 401);
  }
  console.log("PASS: " + weakTokens.length + " placeholder/dummy tokens rejected; random token accepted.");

  const doc = fs.readFileSync(path.join(root, "docs", "CLOUDFLARE_ENGINE.md"), "utf8");
  const section = doc.split("**Token holders")[1];
  assert(section, "token holder section missing");
  const holders = section.split("\n## ")[0].split("\n")
    .filter((l) => l.startsWith("| ") && !l.startsWith("| Bot |"))
    .map((l) => l.split("|")[1].trim());
  assert.deepStrictEqual(holders, ["Festival Forecaster Builder", "Political-Economic Simulator"]);

  console.log("PASS: Worker add-on validation — " + accepted + " valid requests accepted, " + rejected +
    " invalid requests rejected; Master Budget and disabled add-ons unchanged; token holders correct.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
