/** Strict schemas for engine add-on inputs. Valid inputs are passed through unchanged. */
const n = (min, max, integer = false, nullable = false) => ({ kind: "number", min, max, integer, nullable });
const str = (nullable = false) => ({ kind: "string", nullable });
const bool = { kind: "boolean" };
const en = (...values) => ({ kind: "enum", values });
const obj = (fields, required = []) => ({ kind: "object", fields, required });
const arr = (items) => ({ kind: "array", items });
const map = (keys, value) => ({
  kind: "object",
  fields: Object.fromEntries((keys || []).map((k) => [k, value])),
  required: [],
});
const date = { kind: "date" };
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const money = n(0, 1e9);
const count = n(0, 1000000, true);
const price = n(0, 100000);
const days = n(0, 365);
const fraction = n(0, 1);
const multiplier = n(0, 100);
const focus = en(true, false, "yes", "no");
const camping = en(true, false, "yes", "no", "on", "off");
const venue = en("outdoor", "indoor", "hybrid");

export function addonSchemas(ids) {
  ids = ids || {};
  const depts = ids.depts || [];
  const lines = ids.lines || [];

  const weather = obj({
    enabled: bool,
    peak_occupancy: n(0, 1000000, true, true),
    show_days: days,
    load_in_days: days,
    camping,
    venue_mode: venue,
    weather_service_budget: money,
    cancellation_reserve_pct: n(0, 100),
    // The cancellation reserve quantity is a multiplier, so it may be fractional.
    qtyOverrides: { kind: "object", required: [], fields: Object.fromEntries((ids.weather || []).map((id) =>
      [id, id === "cancellation_reserve" ? n(0, 1000000) : count])) },
    ahj_fire_permit_status: en("unknown", "in_progress", "approved"),
    lightning_stand_down_miles: n(0, 10000),
    wind_hold_mph: n(0, 1000),
    heat_index_cold_trigger: str(),
    nearest_hospital_minutes: n(0, 100000),
    state: str(),
    city: str(),
    month: n(1, 12, true),
    start_date: date,
  });

  const sponsors = obj({
    enabled: bool,
    site_cost: money,
    sponsors: arr(obj({
      id: str(), name: str(), level: str(), type: str(),
      count, fee: money, show_on_ticket: bool, source: str(),
    })),
    booths: arr(obj({
      id: str(), category: str(), count, price, creates_sponsor: bool, source: str(),
    })),
  });

  return {
    rfid: obj({
      enabled: bool,
      cashlessMode: en("none", "closed", "open", "hybrid"),
      qtyOverrides: map(ids.rfid, count),
      show_days: n(1, 365),
      active_days: n(1, 365),
      travelers: count,
      locals: count,
      orders: count,
    }),
    safetyWeather: weather,
    safety_weather: weather,
    sponsorsBooths: sponsors,
    sponsors_booths: sponsors,
    ancillaryOverrides: map(ids.ancillaries, money),
    wizard: obj({
      musicFocus: focus,
      experienceFocus: focus,
      camping,
      lastMinuteProduction: focus,
      marketingPct: n(5, 40),
      marketingHardCap: n(0, 1e9, false, true),
      venue_mode: venue,
    }),
    preset: obj({
      dept_mult: map(depts, multiplier),
      line_mult: map(lines, multiplier),
      line_rate: map(lines, price),
      line_per_head: map(lines, price),
      ancillary_mult: map(ids.ancillaries, multiplier),
      talent_amount: money,
      talent_known: money,
      adders: arr(obj({ dept: en(...depts), id: str(), label: str(), per_head: price }, ["dept", "id", "per_head"])),
    }),
    ticketBuild: {
      kind: "ticketBuild",
      items: arr(obj({
        id: str(),
        name: str(),
        price,
        // Expected ticket counts from the Master Budget can be fractional (N × camping share).
        qty: n(0, 1000000),
        max: n(0, 1000000, false, true),
        sales_start: date,
        sales_end: date,
        source: str(),
      }, ["price", "qty"])),
    },
  };
}

function checkNumber(v, spec, path, errs) {
  if (typeof v !== "number") return errs.push(path + ": expected number");
  if (!Number.isFinite(v)) return errs.push(path + ": must be finite (no NaN/Infinity)");
  if (spec.integer && !Number.isInteger(v)) errs.push(path + ": expected integer");
  if (v < spec.min || v > spec.max) errs.push(path + ": out of range [" + spec.min + ", " + spec.max + "]");
}

// The engine has no RFID adoption or rain probability input. Reject these, and explain fraction errors explicitly.
const fractionName = (k) => /adoption|probabilit|(^|_)prob($|_)|fraction|(^|_)share($|_)/i.test(k);

function check(v, spec, path, errs) {
  if (v === null && spec.nullable) return;
  switch (spec.kind) {
    case "number":
      return checkNumber(v, spec, path, errs);
    case "boolean":
      if (typeof v !== "boolean") errs.push(path + ": expected boolean");
      return;
    case "string":
      if (typeof v !== "string") errs.push(path + ": expected string");
      else if (v.length > 200) errs.push(path + ": string longer than 200");
      return;
    case "enum":
      if (!spec.values.includes(v)) {
        errs.push(path + ": must be one of " + spec.values.map((x) => JSON.stringify(x)).join("|"));
      }
      return;
    case "date": {
      if (v === "") return;
      const parsed = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(v + "T00:00:00Z") : null;
      if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== v) {
        errs.push(path + ": expected date YYYY-MM-DD");
      }
      return;
    }
    case "array":
      if (!Array.isArray(v)) return errs.push(path + ": expected array");
      if (v.length > 500) return errs.push(path + ": more than 500 items");
      v.forEach((x, i) => check(x, spec.items, path + "[" + i + "]", errs));
      return;
    case "ticketBuild":
      // {} remains an equivalent empty value; the engine consumes rows as an array.
      if (isObj(v) && Object.keys(v).length === 0) return;
      if (!Array.isArray(v)) return errs.push(path + ": expected array of ticket rows {price, qty}");
      return check(v, spec.items, path, errs);
    case "object":
      if (!isObj(v)) return errs.push(path + ": expected object");
      for (const k of Object.keys(v)) {
        const p = path + "." + k;
        if (k === "__proto__" || k === "constructor" || k === "prototype") {
          errs.push(p + ": forbidden key");
        } else if (!Object.prototype.hasOwnProperty.call(spec.fields, k)) {
          if (fractionName(k)) checkNumber(v[k], fraction, p, errs);
          errs.push(p + ": unknown field");
        } else {
          check(v[k], spec.fields[k], p, errs);
        }
      }
      for (const k of spec.required) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) errs.push(path + "." + k + ": required field");
      }
      return;
    default:
      errs.push(path + ": unsupported type");
  }
}

export function checkAddon(name, value, path, errs, enums) {
  const schemas = addonSchemas(enums && enums.addon_ids);
  const before = errs.length;
  check(value, schemas[name], path, errs);
  if (name === "ticketBuild" && Array.isArray(value) && errs.length === before) {
    value.forEach((row, i) => {
      const p = path + "[" + i + "]";
      if (row.max != null && row.qty > row.max) errs.push(p + ".qty: must not exceed max (" + row.max + ")");
      if (row.sales_start && row.sales_end && row.sales_end <= row.sales_start) {
        errs.push(p + ".sales_end: must be after sales_start");
      }
    });
  }
  if (
    name === "rfid" && isObj(value) &&
    typeof value.show_days === "number" && typeof value.active_days === "number" &&
    value.active_days < value.show_days
  ) {
    errs.push(path + ".active_days: must be greater than or equal to show_days");
  }
}
