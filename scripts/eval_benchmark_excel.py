#!/usr/bin/env python3
"""Benchmark replication loop — evaluate every festival workbook in the GitHub drop folder.

  python3 scripts/eval_benchmark_excel.py                     # all intake/festival_benchmarks/incoming/*.xlsx
  python3 scripts/eval_benchmark_excel.py --emit-snapshots    # also add NEW festivals to data/snapshots (daily batch)
  python3 scripts/eval_benchmark_excel.py --draws 2000 --seed 42 --dir <folder> --out <folder> --json-only

Steps per workbook (benchmark.v1, see intake/festival_benchmarks/README_MUSE.md):
 1. parse the 3 data tabs, validate keys / enums / source_status / file name / no contact details;
 2. count sourced vs assumed vs unknown;
 3. mirror 2_Simulator_Settings into the REAL engine via Node (scripts/benchmark_eval.js → js/budget_engine.js +
    js/monte_carlo.js, fixed seed) — Python never computes a simulator number itself;
 4. compare with 3_Actual_Results: $ delta, % delta, MAPE, inside/outside P10–P90;
 5. write results/<file>.json + .md, results/summary.{csv,md,json}; optional snapshot.v1 JSON.
Exit code 1 if any workbook is invalid.
"""
import csv
import json
import os
import re
import subprocess
import sys

from openpyxl import load_workbook

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import benchmark_schema as B  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b")
FNAME = re.compile(r"^(\d{4})_([a-z0-9][a-z0-9-]*)_benchmark\.xlsx$")
PRESET_TO_SNAPSHOT = {"multiday_camping": "multi-day", "city": "city", "homegrown": "homegrown", "remote_city": "camping"}
DEPT_KEYS = ["talent", "production", "site", "marketing", "staff", "ticketing", "pre_production", "misc", "annual_ops"]


def arg(name, default=None):
    if "--" + name in sys.argv:
        i = sys.argv.index("--" + name)
        if i + 1 < len(sys.argv) and not sys.argv[i + 1].startswith("--"):
            return sys.argv[i + 1]
        return True
    return default


def to_num(v):
    if v is None or v == "":
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", "").replace("$", "")
    try:
        return float(s)
    except ValueError:
        return "NaN:" + str(v)


def norm_enum(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return "on" if v else "off"
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    return str(v).strip()


def read_tab(wb, kind, errors):
    title, headers, fields, statuses = B.SHEETS[kind]
    if title not in wb.sheetnames:
        errors.append("missing tab " + title)
        return {}
    ws = wb[title]
    hdr_row = None
    for r in range(1, 15):
        if str(ws.cell(row=r, column=1).value or "").strip() == headers[0]:
            hdr_row = r
            break
    if hdr_row is None:
        errors.append(title + ": header row with '" + headers[0] + "' not found")
        return {}
    got = [str(ws.cell(row=hdr_row, column=c).value or "").strip() for c in range(1, 6)]
    if got != headers[:5]:
        errors.append(title + ": headers must be " + ", ".join(headers[:5]) + " (got " + ", ".join(got) + ")")
    spec = {f[0]: f for f in fields}
    out = {}
    for r in range(hdr_row + 1, ws.max_row + 1):
        key = ws.cell(row=r, column=1).value
        if key is None or str(key).strip() == "":
            continue
        key = str(key).strip()
        val = ws.cell(row=r, column=3).value
        st = ws.cell(row=r, column=4).value
        note = ws.cell(row=r, column=5).value
        st = str(st).strip().lower() if st not in (None, "") else None
        if key not in spec:
            errors.append(title + ": unknown key '" + key + "' (row " + str(r) + ")")
            continue
        _, label, ktype, fmt, req = spec[key]
        if isinstance(val, str) and val.strip() == "":
            val = None
        if ktype in ("num", "int"):
            n = to_num(val)
            if isinstance(n, str):
                errors.append(title + "." + key + ": '" + str(val) + "' is not a number")
                n = None
            if n is not None and ktype == "int":
                if not float(n).is_integer():
                    errors.append(title + "." + key + " must be an integer")
                n = int(n)
            val = n
        elif ktype.startswith("enum:"):
            val = norm_enum(val)
            allowed = B.ENUMS[ktype.split(":")[1]]
            if val is not None and val not in allowed:
                errors.append(title + "." + key + ": '" + val + "' not in " + "|".join(allowed))
        elif val is not None:
            val = str(val).strip()
        if val is not None and st is None:
            errors.append(title + "." + key + ": value given but source_status is empty")
        if st is not None and st not in statuses:
            errors.append(title + "." + key + ": source_status '" + st + "' not in " + "|".join(statuses))
        if st == "unknown" and val not in (None, "unknown"):
            errors.append(title + "." + key + ": status unknown but a value is filled (blank it or mark assumed)")
        out[key] = {"value": val, "status": st, "note": note, "label": label}
    for key, f in spec.items():
        if f[4] and (key not in out or out[key]["value"] is None) and not (kind == "decisions" and out.get(key, {}).get("status") == "unknown"):
            errors.append(title + "." + key + " is required")
    return out


def counts(tab):
    c = {"sourced": 0, "assumed": 0, "unknown": 0, "filled": 0}
    for row in tab.values():
        if row["status"] in c:
            c[row["status"]] += 1
        if row["value"] is not None:
            c["filled"] += 1
    rated = c["sourced"] + c["assumed"]
    c["pct_sourced"] = round(100.0 * c["sourced"] / rated, 1) if rated else None
    c["pct_assumed"] = round(100.0 * c["assumed"] / rated, 1) if rated else None
    return c


def parse(path):
    name = os.path.basename(path)
    errors, warnings = [], []
    m = FNAME.match(name)
    if not m:
        errors.append("file name must be YYYY_<slug>_benchmark.xlsx")
    wb = load_workbook(path, data_only=True)
    if "Instructions" not in wb.sheetnames or str(wb["Instructions"]["B4"].value or "") != B.TEMPLATE_VERSION:
        errors.append("Instructions!B4 must be template_version " + B.TEMPLATE_VERSION)
    tabs = {k: read_tab(wb, k, errors) for k in ("decisions", "settings", "actuals")}
    for ws in wb.worksheets:
        for row in ws.iter_rows(values_only=True):
            for v in row:
                if isinstance(v, str) and not re.match(r"^https?://", v.strip()):
                    if EMAIL.search(v):
                        errors.append(ws.title + ": email-like text is not allowed")
                    if PHONE.search(v):
                        errors.append(ws.title + ": phone-like text is not allowed")
    D, S_, A = tabs["decisions"], tabs["settings"], tabs["actuals"]
    dv = lambda k: (D.get(k) or {}).get("value")  # noqa: E731
    sv = lambda k: (S_.get(k) or {}).get("value")  # noqa: E731
    if m and dv("year") is not None and int(m.group(1)) != dv("year"):
        errors.append("file name year %s != decisions.year %s" % (m.group(1), dv("year")))
    if m and dv("slug") and m.group(2) != dv("slug"):
        errors.append("file name slug %s != decisions.slug %s" % (m.group(2), dv("slug")))
    if dv("festival_type") and sv("preset_type") and dv("festival_type") != sv("preset_type"):
        warnings.append("preset_type differs from festival_type (allowed, but explain in mapping_note)")
    settings = {k: r["value"] for k, r in S_.items() if r["value"] is not None}
    if "lineup_status" in settings:
        settings["lineup_status"] = int(settings["lineup_status"])
    actuals = {k: r["value"] for k, r in A.items() if r["value"] is not None}
    leak = []
    kt = settings.get("known_talent_fees")
    if kt and settings.get("lineup_status", 0) in (50, 100) and actuals.get("talent_cost") is not None and abs(kt - actuals["talent_cost"]) < 0.5:
        leak.append("talent_cost")
        warnings.append("known_talent_fees equals actual talent_cost → talent excluded from MAPE (leak)")
    slug = (dv("slug") or (m.group(2) if m else "unknown"))
    year = dv("year") or (int(m.group(1)) if m else 0)
    return {
        "file": name, "id": "%s-%s" % (slug, year), "errors": errors, "warnings": warnings, "tabs": tabs,
        "counts": {k: counts(v) for k, v in tabs.items()}, "settings": settings, "actuals": actuals, "leak_keys": leak,
        "snapshot": to_snapshot(name, slug, year, D, S_, A) if not errors else None,
    }


def to_snapshot(name, slug, year, D, S_, A):
    dv = lambda k: (D.get(k) or {}).get("value")  # noqa: E731
    ds = lambda k: (D.get(k) or {}).get("status")  # noqa: E731
    av = lambda k: (A.get(k) or {}).get("value")  # noqa: E731
    conf = av("muse_confidence") or "low"
    snap = {
        "schema": "snapshot.v1", "id": "%s-%s" % (slug, year),
        "event": {k2: v for k2, v in {"name": dv("festival_name"), "year": year, "edition": dv("edition_note"), "city": dv("city"), "state": dv("state_region"), "country": dv("country")}.items() if v is not None},
        "source": {"name": "Benchmark intake " + name + ": " + (dv("source_report") or ""), "url": "", "retrieved": dv("muse_report_date") or None},
        "event_type": PRESET_TO_SNAPSHOT[dv("festival_type")],
    }
    if dv("muse_report_date"):
        snap["source"]["muse_report_date"] = dv("muse_report_date")
    if snap["source"]["retrieved"] is None:
        del snap["source"]["retrieved"]
    if dv("attendance"):
        snap["attendance"] = {"value": dv("attendance"), "basis": "reported" if ds("attendance") == "sourced" else "estimated", "confidence": "medium" if ds("attendance") == "sourced" else "low"}
    if dv("show_days"):
        snap["show_days"] = int(dv("show_days"))
    for k in ("camping", "rfid"):
        if dv(k) in ("yes", "no"):
            snap[k] = dv(k) == "yes"
    if dv("headliner_tier"):
        snap["talent_tier"] = dv("headliner_tier")
    tp = {"ga": dv("ticket_ga_price"), "vip": dv("ticket_vip_price"), "day_pass": dv("ticket_day_pass_price"), "ga_plus": dv("ticket_ga_plus_price"), "blended_effective": dv("ticket_blended_effective")}
    if dv("camping") == "yes" and dv("camping_fee") is not None:
        tp["camping"] = dv("camping_fee")
    tp = {k: v for k, v in tp.items() if v is not None}
    if tp:
        tp["currency"] = "USD"
        snap["ticket_prices"] = tp
    depts = {d: av(d + "_cost") for d in DEPT_KEYS if av(d + "_cost") is not None}
    if depts or av("total_expenses") is not None:
        snap["budget"] = {"confidence": conf}
        if depts:
            snap["budget"]["departments"] = depts
        if av("total_expenses") is not None:
            snap["budget"]["total_expenses"] = av("total_expenses")
    streams = {"tickets": av("ticket_revenue"), "sponsorship": av("sponsorship_revenue"), "merch": av("merch_revenue"), "vendor_fees": av("vendor_fee_revenue"), "parking": av("parking_revenue")}
    streams = {k: v for k, v in streams.items() if v is not None}
    if av("total_revenue") is not None or streams:
        snap["revenue"] = {"confidence": conf}
        if av("total_revenue") is not None:
            snap["revenue"]["gross"] = av("total_revenue")
        if streams:
            snap["revenue"]["by_stream"] = streams
    if av("net_profit_loss") is not None and dv("outcome_status") == "held":
        snap["outcome"] = {"confidence": conf, "profit_loss": av("net_profit_loss"), "basis": "reported" if (A.get("net_profit_loss") or {}).get("status") == "sourced" else "estimated"}
    snap["completeness"] = {"level": "partial", "note": "Generated from benchmark workbook " + name}
    return snap


def money(v):
    if v is None:
        return "—"
    if abs(v) < 1000 and abs(v) != int(abs(v)):
        return ("−$" if v < 0 else "$") + format(abs(v), ",.2f")
    return ("−$" if v < 0 else "$") + format(int(round(abs(v))), ",")


def pctf(v):
    return "—" if v is None else ("+" if v >= 0 else "") + "%.1f%%" % v


def main():
    d = os.path.join(ROOT, arg("dir", "intake/festival_benchmarks/incoming"))
    out = os.path.join(ROOT, arg("out", "intake/festival_benchmarks/results"))
    draws, seed = int(arg("draws", 2000)), int(arg("seed", 42))
    files = sorted(f for f in os.listdir(d) if f.endswith(".xlsx") and not f.startswith("~$") and "template" not in f.lower())
    parsed = [parse(os.path.join(d, f)) for f in files]
    good = [p for p in parsed if not p["errors"]]
    payload = [{"id": p["id"], "file": p["file"], "settings": p["settings"], "actuals": p["actuals"], "leak_keys": p["leak_keys"], "snapshot": p["snapshot"]} for p in good]
    node = subprocess.run(["node", os.path.join(ROOT, "scripts", "benchmark_eval.js"), "--draws", str(draws), "--seed", str(seed)],
                          input=json.dumps(payload), capture_output=True, text=True, cwd=ROOT)
    if node.returncode != 0:
        sys.stderr.write(node.stderr)
        raise SystemExit("node benchmark_eval.js failed")
    res = json.loads(node.stdout)
    by_file = {r["file"]: r for r in res["results"]}
    os.makedirs(out, exist_ok=True)
    summary = []
    for p in parsed:
        r = by_file.get(p["file"])
        if r and not r.get("ok"):
            p["errors"] += r.get("errors", [])
        if r and r.get("snapshot_validation") and not r["snapshot_validation"]["ok"]:
            p["errors"] += ["snapshot.v1: " + e for e in r["snapshot_validation"]["errors"]]
        if p["errors"]:
            print("INVALID " + p["file"] + ":\n  - " + "\n  - ".join(p["errors"]))
            summary.append({"file": p["file"], "id": p["id"], "valid": False, "errors": p["errors"]})
            continue
        rows = {x["metric_key"]: x for x in r["rows"]}
        dl = lambda k: rows[k]["delta"] if k in rows and "delta" in rows[k] else None  # noqa: E731
        cs, ci = p["counts"]["settings"], p["counts"]["decisions"]
        dec = p["tabs"]["decisions"]
        row = {
            "file": p["file"], "id": p["id"], "valid": True, "festival": dec["festival_name"]["value"], "year": dec["year"]["value"],
            "type": r["config"]["preset_type"], "N": r["config"]["N"], "size_band": r["config"]["size_band"], "outcome_status": dec["outcome_status"]["value"],
            "mape_pct": r["summary"]["mape"], "n_scored": r["summary"]["n_scored"], "pct_in_p10_p90": None if r["summary"]["coverage"] is None else 100.0 * r["summary"]["coverage"],
            "n_banded": r["summary"]["n_banded"], "revenue_delta": dl("total_revenue"), "expense_delta": dl("total_expenses"), "net_delta": dl("net_profit_loss"),
            "settings_sourced": cs["sourced"], "settings_assumed": cs["assumed"], "pct_inputs_sourced": cs["pct_sourced"], "pct_inputs_assumed": cs["pct_assumed"],
            "decisions_sourced": ci["sourced"], "decisions_assumed": ci["assumed"], "decisions_unknown": ci["unknown"],
            "actuals_sourced": p["counts"]["actuals"]["sourced"], "actuals_assumed": p["counts"]["actuals"]["assumed"],
            "sim_net_det": r["det"]["K47"], "sim_net_p10": r["bands"]["net"]["p10"], "sim_net_p50": r["bands"]["net"]["p50"], "sim_net_p90": r["bands"]["net"]["p90"],
            "warnings": p["warnings"] + r["config"].get("warnings", []),
        }
        summary.append(row)
        stem = p["file"][:-5]
        detail = {"file": p["file"], "id": p["id"], "template_version": B.TEMPLATE_VERSION, "sim_commit": res["sim_commit"], "draws": draws, "seed": seed,
                  "counts": p["counts"], "decisions": dec, "settings": p["tabs"]["settings"], "actuals": p["tabs"]["actuals"],
                  "config": r["config"], "det": r["det"], "mc": r["mc"], "bands": r["bands"], "rows": r["rows"], "summary": r["summary"],
                  "parity_with_snapshot_eval": r.get("parity"), "snapshot": p["snapshot"], "warnings": row["warnings"]}
        if not arg("json-only"):
            with open(os.path.join(out, stem + ".json"), "w") as fh:
                json.dump(detail, fh, indent=2, default=str)
                fh.write("\n")
            md = ["# Benchmark replication — %s %s" % (row["festival"], row["year"]), "",
                  "File %s · preset %s · N %s (%s) · lineup %s · MC %d draws seed %d · sim %s" % (p["file"], row["type"], format(row["N"], ","), row["size_band"], r["config"]["lineup_status"], draws, seed, res["sim_commit"]), "",
                  "MAPE %s over %d metrics · inside P10–P90 %s of %d banded · Part 2 inputs %d sourced / %d assumed · Part 3 actuals %d sourced / %d assumed" % (
                      "—" if row["mape_pct"] is None else "%.1f%%" % row["mape_pct"], row["n_scored"], "—" if row["pct_in_p10_p90"] is None else "%.0f%%" % row["pct_in_p10_p90"], row["n_banded"],
                      cs["sourced"], cs["assumed"], row["actuals_sourced"], row["actuals_assumed"]), "",
                  "| Metric | Actual | Status | Sim (det) | Sim P10 | Sim P50 | Sim P90 | $ delta | % delta | In band |", "|---|---|---|---|---|---|---|---|---|---|"]
            for x in r["rows"]:
                if "delta" not in x:
                    continue
                st = p["tabs"]["actuals"][x["metric_key"]]["status"]
                md.append("| %s | %s | %s | %s | %s | %s | %s | %s | %s | %s |" % (x["label"], money(x["actual"]), st, money(x["sim_det"]), money(x["sim_p10"]), money(x["sim_p50"]), money(x["sim_p90"]), money(x["delta"]), pctf(x["delta_pct"]), "n/a" if x["in_band"] is None else ("yes" if x["in_band"] else "**no**")))
            if row["warnings"]:
                md += ["", "Warnings: " + "; ".join(row["warnings"])]
            with open(os.path.join(out, stem + ".md"), "w") as fh:
                fh.write("\n".join(md) + "\n")
    valid = [s for s in summary if s["valid"]]
    if not arg("json-only"):
        cols = ["file", "id", "festival", "year", "type", "N", "size_band", "outcome_status", "mape_pct", "n_scored", "pct_in_p10_p90", "n_banded", "revenue_delta", "expense_delta", "net_delta",
                "settings_sourced", "settings_assumed", "pct_inputs_sourced", "pct_inputs_assumed", "decisions_sourced", "decisions_assumed", "decisions_unknown", "actuals_sourced", "actuals_assumed"]
        with open(os.path.join(out, "summary.csv"), "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(cols)
            for s in valid:
                w.writerow([("%.4f" % s[c]) if isinstance(s[c], float) else s[c] for c in cols])
        with open(os.path.join(out, "summary.json"), "w") as fh:
            json.dump({"template_version": B.TEMPLATE_VERSION, "sim_commit": res["sim_commit"], "draws": draws, "seed": seed, "workbooks": summary}, fh, indent=2, default=str)
            fh.write("\n")
        md = ["# Festival benchmark replication — summary", "", "Sim %s · MC %d draws, seed %d · %d workbook(s), %d valid" % (res["sim_commit"], draws, seed, len(summary), len(valid)), "",
              "| Festival | Year | Type | N | MAPE | In P10–P90 | Revenue Δ | Expense Δ | Net Δ | Inputs sourced / assumed |", "|---|---|---|---|---|---|---|---|---|---|"]
        for s in valid:
            md.append("| %s | %s | %s | %s | %s | %s | %s | %s | %s | %d / %d |" % (s["festival"], s["year"], s["type"], format(s["N"], ","), "—" if s["mape_pct"] is None else "%.1f%%" % s["mape_pct"],
                      "—" if s["pct_in_p10_p90"] is None else "%.0f%% (%d)" % (s["pct_in_p10_p90"], s["n_banded"]), money(s["revenue_delta"]), money(s["expense_delta"]), money(s["net_delta"]), s["settings_sourced"], s["settings_assumed"]))
        md += ["", "Δ = simulator deterministic − actual. Actuals for cancelled events are Muse if-held base cases (assumed)."]
        with open(os.path.join(out, "summary.md"), "w") as fh:
            fh.write("\n".join(md) + "\n")
    if arg("emit-snapshots"):
        sdir = os.path.join(ROOT, "data", "snapshots")
        for p in parsed:
            if p["errors"] or not p["snapshot"]:
                continue
            sp = os.path.join(sdir, p["snapshot"]["id"] + ".json")
            if os.path.exists(sp):
                print("snapshot %s already in the daily batch (%s) — not overwritten" % (p["snapshot"]["id"], os.path.relpath(sp, ROOT)))
            else:
                with open(sp, "w") as fh:
                    json.dump(p["snapshot"], fh, indent=2)
                    fh.write("\n")
                print("NEW snapshot → " + os.path.relpath(sp, ROOT) + " (joins the daily batch)")
    for s in valid:
        print("%s: MAPE %s, in-band %s, rev Δ %s, exp Δ %s, net Δ %s, inputs %d sourced / %d assumed" % (s["file"], "—" if s["mape_pct"] is None else "%.1f%%" % s["mape_pct"],
              "—" if s["pct_in_p10_p90"] is None else "%.0f%%" % s["pct_in_p10_p90"], money(s["revenue_delta"]), money(s["expense_delta"]), money(s["net_delta"]), s["settings_sourced"], s["settings_assumed"]))
    if arg("json-only"):
        print(json.dumps(summary, default=str))
    sys.exit(1 if len(valid) != len(summary) else 0)


if __name__ == "__main__":
    main()
