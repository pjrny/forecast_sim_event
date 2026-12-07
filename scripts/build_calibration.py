#!/usr/bin/env python3
"""Build calibration artifacts from Event's calibration file.

  python3 scripts/build_calibration.py [/path/festivals_calibration.csv]

Writes:
  calibration_festivals.json  compact client payload (columnar; NO contact/ticket/url fields)
  docs/calibration_stats.json numbers quoted in docs/CALIBRATION.md and presets_model.json
Excludes status defunct/unconfirmed. attendance blank = unknown (never 0).
"""
import csv, json, sys, math
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = Path(sys.argv[1] if len(sys.argv) > 1 else "/workspace/shared/festival_calibration/festivals_calibration.csv")
FIELDS = ["id", "name", "city", "state", "lat", "lon", "start", "days", "type", "size_band", "genre", "cat", "attendance"]

def pct(vals, p):
    v = sorted(vals)
    if not v:
        return None
    k = (len(v) - 1) * p / 100.0
    f, c = math.floor(k), math.ceil(k)
    return v[f] if f == c else v[f] + (v[c] - v[f]) * (k - f)

def dist(vals):
    return {"n": len(vals), "p10": pct(vals, 10), "p50": pct(vals, 50), "p90": pct(vals, 90)}

rows, excluded = [], Counter()
with open(SRC, newline="", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
        if r["status"] != "active":
            excluded[r["status"]] += 1
            continue
        rows.append(r)

def f(x):
    return float(x) if x not in ("", None) else None

for r in rows:
    r["_t"] = [t for t in (r["type"] or "").split("|") if t]
    r["_att"] = f(r["attendance"])          # None = unknown (never 0)
    r["_days"] = int(r["days"])

# ---- compact client payload -------------------------------------------------
out_rows = []
for r in rows:
    lat, lon = f(r["lat"]), f(r["lon"])
    out_rows.append([
        int(r["id"]), r["name"], r["city"], r["state"],
        round(lat, 3) if lat is not None else None, round(lon, 3) if lon is not None else None,
        r["start_date"], r["_days"], "|".join(r["_t"]) or None, r["size_band"] or None,
        r["genre"] or None, r["category"] or None, int(r["_att"]) if r["_att"] is not None else None,
    ])
payload = {
    "v": 1,
    "source": "Event calibration file (patronjourney.com listings, 2026-12-04); active only",
    "dates_note": "start = weekday-slot roll-forward (typical weekend slot), NOT a confirmed date",
    "fields": FIELDS,
    "rows": out_rows,
}
(ROOT / "calibration_festivals.json").write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))

# ---- stats ------------------------------------------------------------------
TYPES = [("city", "city"), ("homegrown", "homegrown"), ("multiday", "multiday"), ("camping_destination", "camping_destination")]
def subset(tag, music=False):
    return [r for r in rows if (tag is None or tag in r["_t"]) and (not music or r["category"] == "Music")]

def mix(sub, key, top=None):
    c = Counter(r[key] for r in sub)
    tot = sum(c.values()) or 1
    return [(k, v, round(100.0 * v / tot, 1)) for k, v in c.most_common(top)]

stats = {"rows_active": len(rows), "excluded": dict(excluded), "types": {}}
for tag, name in [(None, "all")] + TYPES:
    st = {}
    for scope, music in (("all", False), ("music", True)):
        sub = subset(tag, music)
        st[scope] = {
            "listings": len(sub),
            "attendance": dist([r["_att"] for r in sub if r["_att"] is not None]),
            "days": dist([r["_days"] for r in sub]),
            "one_day_share": round(100.0 * sum(1 for r in sub if r["_days"] == 1) / max(len(sub), 1), 1),
            "season": mix(sub, "season"),
            "region": mix(sub, "region"),
            "genres": mix(sub, "genre", 8),
            "categories": mix(sub, "category", 5),
        }
    stats["types"][name] = st

# homegrown without the attendance rule (tag from community signal only) -> unbiased attendance
import re
COMM = re.compile(r"community|neighborhood|hometown|street fair|town fair|town festival|chamber|rotary|lions club|friends of|volunteer|parish festival|church (?:festival|fair|picnic)|high school", re.I)
hg_sig = [r for r in subset("homegrown") if r["category"] == "Civic" or COMM.search(r["name"])]
stats["homegrown_signal_only"] = {"listings": len(hg_sig), "attendance": dist([r["_att"] for r in hg_sig if r["_att"] is not None])}
stats["size_band_all"] = Counter(r["size_band"] for r in rows if r["size_band"])
stats["with_coords"] = sum(1 for r in rows if r["lat"])
stats["payload_bytes"] = (ROOT / "calibration_festivals.json").stat().st_size
(ROOT / "docs" / "calibration_stats.json").write_text(json.dumps(stats, indent=1, default=dict))
print("rows", len(rows), "excluded", dict(excluded), "payload bytes", stats["payload_bytes"])
