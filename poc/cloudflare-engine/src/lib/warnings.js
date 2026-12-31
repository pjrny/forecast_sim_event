/** Report accepted inputs that do not affect the simulation result. Input itself is unchanged. */
const has = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

export function inputWarnings(input, effective, model) {
  const out = [];
  const seen = new Set();
  const warn = (path, reason = "no effect on the simulation result") => {
    if (seen.has(path)) return;
    seen.add(path);
    out.push(path + ": " + reason);
  };
  const o = input.options;
  const mc = input.mc !== false;
  const p = (k) => "$.options." + k;

  if (o.rfid) {
    const r = o.rfid;
    if (has(r, "cashlessMode")) warn(p("rfid.cashlessMode"), "display only; no effect on the simulation result");
    if (!r.enabled) {
      for (const k of Object.keys(r)) if (k !== "enabled") warn(p("rfid." + k), "ignored because the RFID add-on is disabled");
    } else {
      const q = r.qtyOverrides || {};
      if (has(r, "orders") && has(q, "mail_fulfill")) warn(p("rfid.orders"), "overridden by $.options.rfid.qtyOverrides.mail_fulfill");
      if (has(r, "travelers") && has(q, "labor_traveling")) warn(p("rfid.travelers"), "overridden by $.options.rfid.qtyOverrides.labor_traveling");
      if (has(r, "locals") && has(q, "labor_local")) warn(p("rfid.locals"), "overridden by $.options.rfid.qtyOverrides.labor_local");
    }
  }

  for (const key of ["safetyWeather", "safety_weather"]) {
    const s = o[key];
    if (!s) continue;
    const checklist = ["ahj_fire_permit_status", "lightning_stand_down_miles", "wind_hold_mph", "heat_index_cold_trigger", "nearest_hospital_minutes"];
    const location = ["state", "city", "month", "start_date", "venue_mode"];
    for (const k of checklist) {
      if (has(s, k)) warn(p(key + "." + k), "checklist only; no effect on the simulation result");
    }
    if (!s.enabled) {
      for (const k of Object.keys(s)) {
        if (k === "enabled" || checklist.includes(k)) continue;
        if (mc && location.includes(k)) continue;
        warn(p(key + "." + k), "ignored because the safety/weather add-on is disabled");
      }
    }
    for (const k of ["state", "city", "month", "start_date"]) {
      if (mc || !has(s, k)) continue;
      warn(p(key + "." + k), "only used by Monte Carlo, which is disabled");
    }
    if (mc) {
      if (has(s, "month") && s.month && s.start_date) warn(p(key + ".start_date"), "ignored because month is also supplied");
      const venueMode = s.venue_mode || (o.wizard && o.wizard.venue_mode) || "outdoor";
      if (venueMode === "indoor") {
        for (const k of ["state", "city", "month", "start_date"]) {
          if (has(s, k)) warn(p(key + "." + k), "indoor venue; location and month do not affect Monte Carlo");
        }
      }
    }
  }

  for (const key of ["sponsorsBooths", "sponsors_booths"]) {
    const s = o[key];
    if (!s) continue;
    if (!s.enabled) {
      for (const k of Object.keys(s)) if (k !== "enabled") warn(p(key + "." + k), "ignored because the sponsors/booths add-on is disabled");
      continue;
    }
    for (const [list, fields] of [
      ["sponsors", ["id", "name", "level", "type", "show_on_ticket", "source"]],
      ["booths", ["id", "category", "creates_sponsor", "source"]],
    ]) {
      (s[list] || []).forEach((row, i) => {
        for (const f of fields) {
          if (has(row, f)) warn(p(key + "." + list + "[" + i + "]." + f), "display metadata only; no effect on the simulation result");
        }
      });
    }
  }

  if (Array.isArray(o.ticketBuild)) {
    if (o.ticketBuild.length) {
      for (const k of ["ticket", "camp_fee", "p_camp", "service_fee_rate", "camper_processing", "noncamper_processing"]) {
        if (has(o, k)) warn(p(k), "ticketBuild determines ticket revenue; this field does not change it");
      }
    }
    o.ticketBuild.forEach((row, i) => {
      for (const f of ["id", "name", "max", "sales_start", "sales_end", "source"]) {
        if (has(row, f)) warn(p("ticketBuild[" + i + "]." + f), "ticket metadata is not used by this Worker; only price and qty determine ticket revenue");
      }
    });
  }

  const w = o.wizard || {};
  if (has(w, "venue_mode")) {
    const s = o.safetyWeather || o.safety_weather || {};
    if (!mc) warn(p("wizard.venue_mode"), "only used by Monte Carlo, which is disabled");
    else if (s.venue_mode) warn(p("wizard.venue_mode"), "overridden by the safety/weather venue_mode");
  }
  if (has(w, "marketingPct") && has(o, "marketingPct")) warn(p("marketingPct"), "overridden by $.options.wizard.marketingPct");
  if (has(w, "marketingHardCap") && has(o, "marketingHardCap")) {
    warn(p("marketingHardCap"), "ignored because $.options.wizard.marketingHardCap is supplied");
  }
  if (has(o, "marketingPct") && !has(w, "marketingPct") && (o.marketingPct < 5 || o.marketingPct > 40)) {
    warn(p("marketingPct"), "engine clamps this core input to [5, 40]");
  }
  if (!has(w, "marketingPct") && !has(o, "marketingPct")) {
    for (const [obj, path] of [[w, "wizard.marketingHardCap"], [o, "marketingHardCap"]]) {
      if (has(obj, "marketingHardCap")) warn(p(path), "ignored because no marketing percentage is supplied");
    }
  }

  if (has(o, "cc_fee_rate")) {
    const cc = model.departments.flatMap((d) => d.lines).filter((l) =>
      l.cell === "C54" || l.id === "ticket_company_credit_card_processing_fees" ||
      (typeof l.formula === "string" && l.formula.includes("K22")));
    if (cc.length && cc.every((l) => l.be_rate != null && Number.isFinite(Number(l.be_rate)))) {
      warn(p("cc_fee_rate"), "the Master Budget credit-card line uses its own workbook rate");
    }
  }

  if (!mc) {
    for (const k of ["mc_attn_spread", "mc_talent_sigma"]) {
      if (has(o, k)) warn(p(k), "only used by Monte Carlo, which is disabled");
    }
  }

  // A top-level preset replaces some engine options.
  if (input.preset) {
    for (const k of ["p_camp", "camp_fee", "mc_talent_sigma", "mc_attn_spread"]) {
      if (has(o, k) && effective[k] !== o[k]) warn(p(k), "overridden by the top-level $.preset");
    }
    if (has(w, "camping")) {
      const resolved = globalThis.Presets.resolve(input.preset, model);
      if (resolved && resolved.options && resolved.options.wizard_camping != null) {
        warn(p("wizard.camping"), "overridden by the top-level $.preset");
      }
    }
  }

  const patch = o.preset;
  if (patch) {
    const lines = new Map(model.departments.flatMap((d) => d.lines.map((l) => [l.id, l])));
    const fixedFee = (l) => l.cell === "C54" || l.id === "ticket_company_credit_card_processing_fees" ||
      (typeof l.formula === "string" && l.formula.includes("K22")) || l.type === "sales_tax" || l.type === "pct_of_revenue";
    for (const group of ["line_mult", "line_rate", "line_per_head"]) {
      for (const id of Object.keys(patch[group] || {})) {
        const l = lines.get(id);
        const path = p("preset." + group + "." + id);
        if (fixedFee(l)) warn(path, "presets do not change this fee or tax line");
        else if (group === "line_rate" && l.type !== "per_ticket" && l.type !== "hybrid" && l.be_mode === "per_N") {
          warn(path, "line_rate does not change this fixed line");
        }
        if ((group === "line_mult" || group === "line_rate") && has(patch.line_per_head, id)) {
          warn(path, "overridden by $.options.preset.line_per_head." + id);
        }
        if ((group === "line_mult" || group === "line_rate" || group === "line_per_head") &&
            l.cell === "C48" && has(patch, "talent_amount")) {
          warn(path, "overridden by $.options.preset.talent_amount");
        }
      }
    }
    for (const id of Object.keys(patch.ancillary_mult || {})) {
      if (has(o.ancillaryOverrides, id)) warn(p("preset.ancillary_mult." + id), "overridden by $.options.ancillaryOverrides." + id);
    }
  }
  return out;
}
