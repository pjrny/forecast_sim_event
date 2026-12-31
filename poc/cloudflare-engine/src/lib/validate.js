/**
 * Strict request validation for the Simulations Worker PoC (zero dependencies).
 * - unknown fields are rejected at every declared level
 * - numbers must be finite (JSON like 1e999 parses to Infinity and is rejected); integers where declared
 * - ranges are enforced; violations -> 400 {error:"validation_failed", details:[...]}
 * Add-on blocks (rfid, safetyWeather, sponsorsBooths, ticketBuild, wizard, ancillaryOverrides, preset patch) have
 * strict per-field schemas in ./addons.js, in addition to plain-JSON depth/size caps.
 */
import { HttpError } from "./http.js";
import { checkAddon } from "./addons.js";

export const MAX_DRAWS = 20000;
export const DEFAULT_DRAWS = 2000;
export const DEFAULT_SEED = 42;

const num = (min, max, integer = false) => ({ kind: "number", min, max, integer });
const OPTION_FIELDS = {
  N: num(1, 1000000, true),
  ticket: num(0, 100000),
  camp_fee: num(0, 100000),
  p_camp: num(0, 1),
  service_fee_rate: num(0, 1),
  cc_fee_rate: num(0, 1),
  camper_processing: num(0, 10000),
  noncamper_processing: num(0, 10000),
  marketingPct: num(0, 100),
  marketingHardCap: num(0, 1e9),
  owner_salary_addback: num(0, 1e9),
  ticket_kickback: num(0, 1e9),
  mc_attn_spread: num(0.01, 10),
  mc_talent_sigma: num(0, 5),
  scaleAncillaries: { kind: "boolean" },
  wizard: { kind: "free" },
  ancillaryOverrides: { kind: "free" },
  preset: { kind: "free" },
  rfid: { kind: "free" },
  safetyWeather: { kind: "free" },
  safety_weather: { kind: "free" },
  sponsorsBooths: { kind: "free" },
  sponsors_booths: { kind: "free" },
  ticketBuild: { kind: "free" },
};

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function checkNumber(v, spec, path, errs) {
  if (typeof v !== "number") return errs.push(path + ": expected number");
  if (!Number.isFinite(v)) return errs.push(path + ": must be finite (no NaN/Infinity)");
  if (spec.integer && !Number.isInteger(v)) return errs.push(path + ": expected integer");
  if (v < spec.min || v > spec.max) errs.push(path + ": out of range [" + spec.min + ", " + spec.max + "]");
}

/** Generic plain-JSON check for engine add-on blocks. */
function checkFree(v, path, errs, depth = 0) {
  if (depth > 6) return errs.push(path + ": nested too deep");
  if (v === null || typeof v === "boolean") return;
  if (typeof v === "number") { if (!Number.isFinite(v)) errs.push(path + ": must be finite (no NaN/Infinity)"); return; }
  if (typeof v === "string") { if (v.length > 200) errs.push(path + ": string longer than 200"); return; }
  if (Array.isArray(v)) {
    if (v.length > 500) return errs.push(path + ": more than 500 items");
    v.forEach((x, i) => checkFree(x, path + "[" + i + "]", errs, depth + 1));
    return;
  }
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length > 200) return errs.push(path + ": more than 200 keys");
    for (const k of keys) {
      if (k === "__proto__" || k === "constructor" || k === "prototype") { errs.push(path + "." + k + ": forbidden key"); continue; }
      checkFree(v[k], path + "." + k, errs, depth + 1);
    }
    return;
  }
  errs.push(path + ": unsupported type");
}

function unknownKeys(obj, allowed, path, errs) {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) errs.push(path + "." + k + ": unknown field");
}

function fail(errs) {
  if (errs.length) throw new HttpError(400, "validation_failed", errs.slice(0, 50));
}

/** POST /v1/festival/reconcile — body must be empty or {}. */
export function validateReconcile(body) {
  const errs = [];
  if (!isObj(body)) errs.push("$: expected object");
  else unknownKeys(body, [], "$", errs);
  fail(errs);
  return {};
}

/**
 * POST /v1/festival/simulate
 * { options?: {...}, preset?: {event_type, lineup_status?}, mc?: false | {draws?, seed?, preset?} }
 * Returns the NORMALIZED input (defaults filled) that is hashed into input_sha256.
 */
export function validateSimulate(body, enums) {
  const errs = [];
  if (!isObj(body)) { errs.push("$: expected object"); fail(errs); }
  unknownKeys(body, ["options", "preset", "mc"], "$", errs);

  const options = {};
  if (body.options !== undefined) {
    if (!isObj(body.options)) errs.push("$.options: expected object");
    else {
      unknownKeys(body.options, Object.keys(OPTION_FIELDS), "$.options", errs);
      for (const [k, v] of Object.entries(body.options)) {
        const spec = OPTION_FIELDS[k];
        if (!spec) continue;
        const p = "$.options." + k;
        if (spec.kind === "number") checkNumber(v, spec, p, errs);
        else if (spec.kind === "boolean") { if (typeof v !== "boolean") errs.push(p + ": expected boolean"); }
        else if (spec.kind === "free") {
          if (!isObj(v) && !(k === "ticketBuild" && Array.isArray(v))) errs.push(p + ": expected object");
          else {
            const before = errs.length;
            checkFree(v, p, errs);
            if (errs.length === before) checkAddon(k, v, p, errs, enums);
          }
        }
        options[k] = v;
      }
    }
  }

  for (const [a, b] of [["safetyWeather", "safety_weather"], ["sponsorsBooths", "sponsors_booths"]]) {
    if (Object.prototype.hasOwnProperty.call(options, a) && Object.prototype.hasOwnProperty.call(options, b)) {
      errs.push("$.options." + b + ": cannot be combined with $.options." + a);
    }
  }

  let preset = null;
  if (body.preset !== undefined && Object.prototype.hasOwnProperty.call(options, "preset")) {
    errs.push("$.options.preset: cannot be combined with $.preset; supply only one");
  }
  if (body.preset !== undefined) {
    const p = body.preset;
    if (!isObj(p)) errs.push("$.preset: expected object");
    else {
      unknownKeys(p, ["event_type", "lineup_status"], "$.preset", errs);
      if (!enums.event_types.includes(p.event_type)) errs.push("$.preset.event_type: must be one of " + enums.event_types.join("|"));
      const ls = p.lineup_status === undefined ? "zero" : p.lineup_status;
      if (!enums.lineup_statuses.includes(ls)) errs.push("$.preset.lineup_status: must be one of " + enums.lineup_statuses.join("|"));
      preset = { event_type: p.event_type, lineup_status: ls };
    }
  }

  let mc = { draws: DEFAULT_DRAWS, seed: DEFAULT_SEED, preset: "base" };
  if (body.mc === false) mc = false;
  else if (body.mc !== undefined) {
    if (!isObj(body.mc)) errs.push("$.mc: expected object or false");
    else {
      unknownKeys(body.mc, ["draws", "seed", "preset"], "$.mc", errs);
      if (body.mc.draws !== undefined) { checkNumber(body.mc.draws, num(1, MAX_DRAWS, true), "$.mc.draws", errs); mc.draws = body.mc.draws; }
      if (body.mc.seed !== undefined) { checkNumber(body.mc.seed, num(0, 4294967295, true), "$.mc.seed", errs); mc.seed = body.mc.seed; }
      if (body.mc.preset !== undefined) {
        if (!enums.mc_presets.includes(body.mc.preset)) errs.push("$.mc.preset: must be one of " + enums.mc_presets.join("|"));
        mc.preset = body.mc.preset;
      }
    }
  }
  fail(errs);
  return { options, preset, mc };
}
