// PoC build: bundles the UNCHANGED browser engine files (copied from js/ and repo root)
// into one Worker module. Engine files are classic scripts that attach to window/global, so the banner
// aliases global -> globalThis (Workers have no "global" unless nodejs_compat is on).
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const ENGINE = ["rfid_addon.js", "safety_weather.js", "sponsors_booths.js", "budget_engine.js", "ticket_tiers.js", "monte_carlo.js", "presets.js"];
const DATA = ["budget_model.json", "presets_model.json", "rfid_model.json", "safety_weather_model.json", "rain_index.json"];
// Always build from the repo originals so the PoC can never drift from the browser engine.
import { copyFileSync } from "node:fs";
for (const f of ENGINE) copyFileSync("../../js/" + f, "src/" + f);
for (const f of DATA) copyFileSync("../../" + f, "src/" + f);
const h = createHash("sha256");
for (const f of [...ENGINE, ...DATA].sort()) h.update(f).update(readFileSync("src/" + f));
const engineHash = h.digest("hex").slice(0, 16);

mkdirSync("dist", { recursive: true });
execFileSync("esbuild", ["src/worker.js", "--bundle", "--format=esm", "--target=es2022", "--outfile=dist/worker.js",
  '--banner:js=globalThis.global = globalThis.global || globalThis;', `--define:__ENGINE_HASH__="${engineHash}"`], { stdio: "inherit" });
console.log("engine hash", engineHash);
