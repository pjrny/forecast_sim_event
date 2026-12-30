#!/usr/bin/env node
"use strict";
// Drives the actual js/app.js readForm(), recalculate() and runMonteCarlo() functions
// against a minimal DOM built from index.html. Tests set UI controls only.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function extractFunction(src, name) {
  const start = src.indexOf("  function " + name + "(");
  if (start < 0) throw new Error("UI function not found: " + name);
  const end = src.indexOf("\n  }\n", start);
  if (end < 0) throw new Error("UI function end not found: " + name);
  return src.slice(start, end + 4);
}

function extractConst(src, name) {
  const start = src.indexOf("  const " + name + " =");
  if (start < 0) throw new Error("UI const not found: " + name);
  return src.slice(start, src.indexOf("\n", start));
}

function loadUi(sim) {
  const root = sim.root;
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const app = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const m = html.match(new RegExp("<(?:input|select|textarea|p|details)[^>]*\\bid=\"" + id + "\"[^>]*>"));
      const tag = m ? m[0] : "";
      const v = tag.match(/\bvalue="([^"]*)"/);
      const t = tag.match(/\btype="([^"]*)"/);
      let value = v ? v[1] : "";
      if (tag.startsWith("<select")) {
        const body = html.slice(html.indexOf(tag), html.indexOf("</select>", html.indexOf(tag)));
        const opt = body.match(/<option value="([^"]*)"[^>]*\bselected/) || body.match(/<option value="([^"]*)"/);
        value = opt ? opt[1] : "";
      }
      elements.set(id, {
        id, value, type: t ? t[1] : "", checked: /\bchecked\b/.test(tag),
        textContent: "", innerHTML: "", hidden: false, style: {},
        addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} },
      });
    }
    return elements.get(id);
  }

  const sandbox = {
    console,
    window: {},
    model: sim.model,
    baselineMode: false,
    tierRows: [],
    sponsorRows: [],
    boothRows: [],
    lastBudget: null,
    lastMC: null,
    BudgetEngine: sim.E,
    Presets: sim.P,
    CalibrationV2: require(path.join(root, "js/calibration_v2.js")),
    rosGate: { isConfirmed() { return true; } },
  };
  // Keep Monte Carlo identity compatible with the engine's own context.
  sandbox.escapeHtml = (v) => String(v);
  sandbox.fmtMoney = (v) => String(Math.round(v));
  sandbox.fmtMoney2 = sandbox.fmtMoney;
  sandbox.fmtNum = sandbox.fmtMoney;
  sandbox.TicketTiers = { defaultTiersFromSheet() { return []; } };
  sandbox.MonteCarlo = {
    run(model, options, opts) {
      const run = sandbox._mcOptions || opts;
      sandbox.capturedMC = options;
      return sim.MC.run(model, options, run);
    },
  };
  sandbox.document = { querySelector(sel) { return sel.startsWith("#") ? element(sel.slice(1)) : null; } };
  for (const name of ["syncSheetTiersIfNeeded", "renderPresetHint", "renderRfidPanel", "renderSafetyWeatherPanel",
    "renderTiersPanel", "renderSponsorsPanel", "renderPnL", "renderAssumptionLedger", "renderCompetitors",
    "updateCreateButtons", "flash", "goAxStep", "startJourneyPresentation"]) sandbox[name] = function () {};
  sandbox.setTimeout = (fn) => fn();

  const names = ["readForm", "readPresetChoice", "readRfidInt", "eventShowDays", "readRfidQtyOverrides",
    "readSafetyWeatherQtyOverrides", "readSafetyWeatherForm", "applyCalibrationV2", "recalculate", "runMonteCarlo",
    "renderPnL", "renderMcNumbers", "renderCalibrationV2Notice", "resetToSheet", "applyDefaultsToForm",
    "currentMcSignature", "setMcCalibrationLabels", "clearMcResults", "invalidateMcIfChanged"];
  const body = names.map((n) => extractFunction(app, n)).join("\n");
  vm.createContext(sandbox);
  vm.runInContext("const $ = (sel) => document.querySelector(sel);\n" + extractConst(app, "CALV2_BADGE") + "\n" + extractConst(app, "mcUiState") + "\n" + body +
    "\nthis.api = { recalculate, runMonteCarlo, resetToSheet, result() { return { det: lastBudget, mc: lastMC, capturedMC: capturedMCValue() }; } };\n" +
    "function capturedMCValue(){ return null; }", sandbox, { filename: "js/app.js (UI harness)" });

  // Model the nested Monte Carlo KPI labels in index.html.
  const mcLabels = {};
  for (const id of ["mcP10", "mcP50", "mcP90", "mcPProfit"]) {
    const attrs = {};
    const label = {
      textContent: id === "mcPProfit" ? "P(profit>0) / P(tickets≥opex)" : id,
      getAttribute(k) { return attrs[k] || null; },
      setAttribute(k, v) { attrs[k] = v; },
    };
    const kpi = { querySelector(sel) { return sel === ".label" ? label : null; } };
    const el = element(id);
    el.parentElement = id === "mcPProfit" ? { querySelector() { return null; } } : kpi;
    el.closest = (sel) => sel === ".kpi" ? kpi : null;
    mcLabels[id] = label;
  }

  const d = sim.model.defaults;
  function set(id, value) {
    const el = element(id);
    if (typeof value === "boolean") el.checked = value;
    else el.value = value == null ? "" : String(value);
  }
  const initial = {
    marketingPct: 16, attendance: 7888, ticketPrice: d.ticket, campFee: d.camp_fee,
    pCamp: Math.round(d.p_camp * 100), showDays: 3, mcPreset: "base",
  };
  for (const [k, v] of Object.entries(initial)) set(k, v);

  return {
    set,
    element,
    reset() { sandbox.api.resetToSheet(); },
    mcLabels,
    run(state, mcOpts) {
      for (const [k, v] of Object.entries(state || {})) set(k, v);
      const captured = [];
      // Record the options the deterministic UI path passes to the engine.
      const original = sandbox.BudgetEngine;
      sandbox.BudgetEngine = Object.assign({}, original, {
        compute(model, options) { captured.push(options); return original.compute(model, options); },
      });
      try { sandbox.api.recalculate(); } finally { sandbox.BudgetEngine = original; }
      const det = sandbox.api.result().det;
      let mc = null;
      if (mcOpts !== false) {
        sandbox._mcOptions = Object.assign({ draws: 200, seed: 42 }, mcOpts || {});
        sandbox.api.runMonteCarlo();
        mc = sandbox.api.result().mc;
      }
      return {
        det, mc, options: captured[0], mcOptions: mcOpts === false ? null : sandbox.capturedMC,
        status: element("calibrationV2Status").textContent,
        pnlWarning: element("calibrationV2PnlWarning"),
        mcWarning: element("calibrationV2McWarning"),
        pnlHtml: element("pnlTable").innerHTML,
        kpiK47: element("kpiK47").textContent,
        mcP50: element("mcP50").textContent,
        displayedMc: sandbox.api.result().mc,
        mcPProfit: element("mcPProfit").textContent,
      };
    },
  };
}

// Translate a resolved preset into the form values a user would have after choosing that preset.
function presetUiState(sim, presetId, N) {
  const resolved = sim.P.resolve({ event_type: presetId, lineup_status: "zero" }, sim.model);
  const d = sim.model.defaults;
  const o = resolved.options || {};
  return {
    presetEventType: presetId,
    calibrationV2Enabled: true,
    calibrationV2Type: "",
    attendance: N,
    showDays: 3,
    campFee: o.camp_fee != null ? o.camp_fee : d.camp_fee,
    pCamp: (o.p_camp != null ? o.p_camp : d.p_camp) * 100,
    campingOn: !!(o.wizard_camping != null ? o.wizard_camping : presetId === "multiday_camping"),
  };
}

module.exports = { loadUi, presetUiState };
