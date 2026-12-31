/**
 * HTTP helpers for the Simulations Worker PoC: JSON responses, typed client errors,
 * body size limit (Content-Length AND actual bytes read), canonical JSON + SHA-256.
 */
export const MAX_BODY_BYTES = 65536; // 64 KB

export class HttpError extends Error {
  constructor(status, code, details) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const json = (obj, status = 200, extra = {}) =>
  new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });

/** Read the request body as text, enforcing MAX_BODY_BYTES on both the header and the bytes actually read. */
export async function readBodyLimited(request, limit = MAX_BODY_BYTES) {
  const cl = request.headers.get("content-length");
  if (cl != null) {
    if (!/^\d+$/.test(cl)) throw new HttpError(400, "invalid_content_length");
    if (Number(cl) > limit) throw new HttpError(413, "payload_too_large", { limit_bytes: limit });
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      try { await reader.cancel(); } catch (_) { /* ignore */ }
      throw new HttpError(413, "payload_too_large", { limit_bytes: limit });
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch (_) {
    throw new HttpError(400, "invalid_utf8");
  }
}

/** Parse JSON; an empty body counts as {}. */
export function parseJsonBody(text) {
  if (!text || !text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, "invalid_json");
  }
}

/** Canonical JSON: object keys sorted recursively, no whitespace. Used for input_sha256. */
export function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

export async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", typeof s === "string" ? new TextEncoder().encode(s) : s);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
