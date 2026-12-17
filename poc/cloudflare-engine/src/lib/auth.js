/**
 * Bearer-token auth for /v1/*. Tokens live ONLY in Worker secrets (wrangler secret put SIM_TOKENS_JSON) or,
 * for local testing, in a gitignored .dev.vars. Format:
 *   SIM_TOKENS_JSON = {"<token>": {"bot": "<bot name>", "scopes": ["festival:read", ...]}, ...}
 * Comparison is constant-time: the presented token and every configured token are hashed to 32-byte SHA-256
 * digests and compared with a XOR accumulator; all entries are always checked (no early exit).
 */
import { HttpError } from "./http.js";

export const KNOWN_SCOPES = ["festival:read", "festival:write", "polecon:read", "polecon:write"];

async function digest(s) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

function ctEqual(a, b) {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a[i] | 0) ^ (b[i] | 0);
  return diff === 0;
}

let cache = { raw: null, entries: null };
async function loadEntries(env) {
  const raw = env && typeof env.SIM_TOKENS_JSON === "string" ? env.SIM_TOKENS_JSON : "";
  if (cache.raw === raw && cache.entries) return cache.entries;
  let map = {};
  try {
    map = raw ? JSON.parse(raw) : {};
  } catch (_) {
    map = {}; // misconfigured secret: nobody is authorized (fail closed)
  }
  const entries = [];
  for (const [tok, info] of Object.entries(map || {})) {
    if (typeof tok !== "string" || tok.length < 24) continue; // ignore weak/placeholder tokens
    const scopes = Array.isArray(info && info.scopes) ? info.scopes.filter((s) => KNOWN_SCOPES.includes(s)) : [];
    entries.push({ d: await digest(tok), bot: String((info && info.bot) || "unknown").slice(0, 64), scopes });
  }
  cache = { raw, entries };
  return entries;
}

/** Returns { bot, scopes } or throws 401. */
export async function authenticate(request, env) {
  const h = request.headers.get("authorization") || "";
  const m = /^Bearer ([A-Za-z0-9._~+\/=-]{1,512})$/.exec(h);
  if (!m) throw new HttpError(401, "unauthorized");
  const presented = await digest(m[1]);
  const entries = await loadEntries(env);
  let found = null;
  for (const e of entries) {
    const eq = ctEqual(presented, e.d);
    if (eq && !found) found = e;
  }
  if (!found) throw new HttpError(401, "unauthorized");
  return { bot: found.bot, scopes: found.scopes };
}

export function requireScope(principal, scope) {
  if (!principal.scopes.includes(scope)) throw new HttpError(403, "forbidden", { required_scope: scope });
}
