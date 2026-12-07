#!/usr/bin/env python3
"""Re-bake JSON models into js/baked_data.js (window.X = {...};). Leaves other lines untouched."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BAKED = ROOT / "js" / "baked_data.js"
MAP = {
    "BUDGET_MODEL": "budget_model.json",
    "RFID_MODEL": "rfid_model.json",
    "RAIN_INDEX": "rain_index.json",
    "SAFETY_WEATHER_MODEL": "safety_weather_model.json",
    "PRESETS_MODEL": "presets_model.json",
}

lines = BAKED.read_text().split("\n")
seen = set()
for i, line in enumerate(lines):
    for var, fname in MAP.items():
        if line.startswith(f"window.{var} = ") and (ROOT / fname).exists():
            data = json.loads((ROOT / fname).read_text())
            lines[i] = f"window.{var} = " + json.dumps(data, separators=(",", ":")) + ";"
            seen.add(var)
for var, fname in MAP.items():
    if var not in seen and (ROOT / fname).exists():
        # insert before window.FESTIVALS line (or at end)
        data = json.loads((ROOT / fname).read_text())
        new = f"window.{var} = " + json.dumps(data, separators=(",", ":")) + ";"
        idx = next((i for i, l in enumerate(lines) if l.startswith("window.FESTIVALS")), len(lines))
        lines.insert(idx, new)
BAKED.write_text("\n".join(lines))
print("baked:", ", ".join(sorted(seen | {v for v, f in MAP.items() if (ROOT / f).exists()})))
