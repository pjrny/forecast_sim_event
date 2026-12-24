#!/usr/bin/env python3
"""Build the Festival Benchmark Excel intake template (benchmark.v1) and the filled example workbooks.

  python3 scripts/build_benchmark_template.py              # blank template + filled examples
  python3 scripts/build_benchmark_template.py --blank-only # only intake/festival_benchmarks/festival_benchmark_template.xlsx

Enum values are checked against presets_model.json so the template can never offer an option the simulator lacks.
Filled examples are transcribed from the real researched snapshots in data/snapshots (Muse AI reports); every
value carries sourced / assumed / unknown exactly as the Muse report labels it (HARD = sourced, ESTIMATED = assumed).
No personal names, emails or phone numbers are written anywhere.
"""
import json
import os
import sys

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.datavalidation import DataValidation

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import benchmark_schema as B  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "intake", "festival_benchmarks")
HEAD = PatternFill("solid", fgColor="1F2A44")
TITLE_FONT = Font(bold=True, size=14, color="1F2A44")
HEAD_FONT = Font(bold=True, color="FFFFFF")
REQ_FILL = PatternFill("solid", fgColor="FFF4D6")
THIN = Side(style="thin", color="D0D5DD")
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
WRAP = Alignment(wrap_text=True, vertical="top")
HEADER_ROW = 4
SHEET_TITLES = {
    "decisions": ("Part 1 — What the festival decided that year", "One row per decision. value = what the festival actually did. Tag every row sourced / assumed / unknown and give the source."),
    "settings": ("Part 2 — What the simulator used", "Mirror Part 1 into the simulator's exact options. sourced = copied from a sourced Part 1 row; assumed = estimate or simulator default."),
    "actuals": ("Part 3 — Actual results", "Real reported (or researched) financials and outcomes. Leave value blank when unknown — never invent numbers."),
}


def check_presets():
    pm = json.load(open(os.path.join(ROOT, "presets_model.json")))
    et = sorted(pm["event_types"].keys())
    if et != sorted(B.PRESET_TYPES):
        raise SystemExit("presets_model.json event types %s != benchmark_schema.PRESET_TYPES %s — update benchmark_schema.py" % (et, B.PRESET_TYPES))
    ls = sorted(pm["lineup_statuses"].keys())
    if ls != ["full", "half", "zero"]:
        raise SystemExit("presets_model.json lineup statuses changed: %s" % ls)
    return pm


def instructions(ws, pm, filled_name=None):
    ws.title = "Instructions"
    rows = [
        ("Festival Benchmark Intake — " + B.TEMPLATE_VERSION, None),
        ("Patron Journey · Festival Forecaster benchmark replication loop", None),
        ("", None),
        ("template_version", B.TEMPLATE_VERSION),
        ("workbook", filled_name or "BLANK TEMPLATE — copy, fill, rename"),
        ("", None),
        ("WHAT THIS IS", None),
        ("1. Part 1 (1_Festival_Decisions): everything the festival actually decided that year.", None),
        ("2. Part 2 (2_Simulator_Settings): the same decisions mirrored into the simulator's options.", None),
        ("3. Part 3 (3_Actual_Results): the real budget / results. The evaluator compares the simulator to these; the delta is the metric we close over time.", None),
        ("", None),
        ("RULES", None),
        ("• Fill the value / value_used / actual_value column only. Do not rename tabs, keys or headers. Do not add rows above the header row.", None),
        ("• Every filled row needs source_status. sourced = published / reported fact (give URL or report name). assumed = your estimate, a derived number, or a simulator default. unknown = not found (leave value blank).", None),
        ("• Never invent numbers. A blank + unknown is better than a guess. If you estimate, mark it assumed and explain how in the note.", None),
        ("• Money in USD, plain numbers (no $ or commas). Fractions as 0-1 (0.9 = 90%).", None),
        ("• No personal names, emails or phone numbers anywhere (company and festival names are fine).", None),
        ("• Part 2 must not copy a Part 3 result into an input. Example: with lineup 100 and known_talent_fees = the actual talent cost, talent is excluded from the score as a leak.", None),
        ("• Cancelled events: Part 3 may hold the if-held base case; mark it assumed and say so in the note.", None),
        ("", None),
        ("FILE NAME + DROP FOLDER", None),
        ("YYYY_<slug>_benchmark.xlsx  (e.g. 2024_lovers-friends_benchmark.xlsx) → GitHub repo pjrny/forecast_sim_event, folder intake/festival_benchmarks/incoming/", None),
        ("Every workbook there joins the daily template test batch: python3 scripts/eval_benchmark_excel.py", None),
        ("", None),
        ("ALLOWED VALUES (mirror presets_model.json)", None),
    ]
    for k in B.PRESET_TYPES:
        rows.append(("festival_type / preset_type = " + k, pm["event_types"][k]["label"] + " — " + pm["event_types"][k].get("description", "")))
    for v, k in (("0", "zero"), ("50", "half"), ("100", "full")):
        rows.append(("lineup_status = " + v, pm["lineup_statuses"][k]["label"]))
    rows += [
        ("camping / rfid (Part 2)", "on | off"),
        ("safety_weather / sponsors_booths (Part 2)", "off (on is not supported in benchmark.v1)"),
        ("camping / rfid / sold_out (Part 1)", "yes | no | unknown"),
        ("venue_type", " | ".join(B.VENUE_TYPES)),
        ("headliner_tier", " | ".join(B.TALENT_TIERS)),
        ("outcome_status", " | ".join(B.OUTCOME)),
        ("source_status (Parts 1 and 3)", "sourced | assumed | unknown"),
        ("source_status (Part 2)", "sourced | assumed"),
        ("muse_grade / muse_confidence", "A–F / high | medium | low"),
    ]
    for i, (a, b) in enumerate(rows, start=1):
        ws.cell(row=i, column=1, value=a).alignment = WRAP
        if b is not None:
            ws.cell(row=i, column=2, value=b).alignment = WRAP
        if a in ("WHAT THIS IS", "RULES", "FILE NAME + DROP FOLDER", "ALLOWED VALUES (mirror presets_model.json)"):
            ws.cell(row=i, column=1).font = Font(bold=True, color="1F2A44")
    ws["A1"].font = TITLE_FONT
    ws["A4"].font = Font(bold=True)
    ws.column_dimensions["A"].width = 62
    ws.column_dimensions["B"].width = 90


def data_sheet(wb, kind, filled=None):
    title, headers, fields, statuses = B.SHEETS[kind]
    ws = wb.create_sheet(title)
    ws["A1"] = SHEET_TITLES[kind][0]
    ws["A1"].font = TITLE_FONT
    ws["A2"] = SHEET_TITLES[kind][1]
    ws["A2"].alignment = Alignment(wrap_text=False)
    for c, h in enumerate(headers, start=1):
        cell = ws.cell(row=HEADER_ROW, column=c, value=h)
        cell.fill, cell.font, cell.border = HEAD, HEAD_FONT, BOX
    dv_status = DataValidation(type="list", formula1='"' + ",".join(statuses) + '"', allow_blank=True)
    ws.add_data_validation(dv_status)
    enum_dv = {}
    for i, (key, label, kind_, fmt, req) in enumerate(fields):
        r = HEADER_ROW + 1 + i
        val, st, note = (filled or {}).get(key, (None, None, None))
        vals = [key, label + (" *" if req else ""), val, st, note, fmt]
        for c, v in enumerate(vals, start=1):
            cell = ws.cell(row=r, column=c, value=v)
            cell.border, cell.alignment = BOX, WRAP
        if req:
            ws.cell(row=r, column=3).fill = REQ_FILL
        if kind_ == "num" and isinstance(val, (int, float)) and abs(val) >= 1000:
            ws.cell(row=r, column=3).number_format = "#,##0.##"
        dv_status.add(ws.cell(row=r, column=4))
        if kind_.startswith("enum:"):
            en = kind_.split(":")[1]
            if en not in enum_dv:
                enum_dv[en] = DataValidation(type="list", formula1='"' + ",".join(B.ENUMS[en]) + '"', allow_blank=True)
                ws.add_data_validation(enum_dv[en])
            enum_dv[en].add(ws.cell(row=r, column=3))
    last = HEADER_ROW + len(fields)
    rng = "D%d:D%d" % (HEADER_ROW + 1, last)
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"sourced"'], fill=PatternFill("solid", fgColor="D1FADF")))
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"assumed"'], fill=PatternFill("solid", fgColor="FEF0C7")))
    ws.conditional_formatting.add(rng, CellIsRule(operator="equal", formula=['"unknown"'], fill=PatternFill("solid", fgColor="EAECF0")))
    for col, w in zip("ABCDEF", (26, 40, 22, 14, 70, 42)):
        ws.column_dimensions[col].width = w
    ws.freeze_panes = "C%d" % (HEADER_ROW + 1)
    return ws


def build(path, pm, filled=None, name=None):
    wb = Workbook()
    instructions(wb.active, pm, name)
    for kind in ("decisions", "settings", "actuals"):
        data_sheet(wb, kind, (filled or {}).get(kind))
    wb.properties.title = "Festival Benchmark Intake " + B.TEMPLATE_VERSION
    wb.properties.creator = "Patron Journey Festival Forecaster"
    wb.save(path)


S, A, U = "sourced", "assumed", "unknown"
NOTE_METHOD = "Methodology: talent is PREDICTED by the simulator (not fed in) so the talent delta is a real test"
EXAMPLES = {
    "2018_bonnaroo_benchmark.xlsx": {
        "decisions": {
            "festival_name": ("Bonnaroo Music & Arts Festival", S, "Muse report 2026-12-14_bonnaroo_2018"),
            "slug": ("bonnaroo", S, "matches data/snapshots/bonnaroo-2018.json"),
            "year": (2018, S, "June 7-10, 2018"),
            "edition_note": ("17th annual", S, "Muse report"),
            "festival_type": ("multiday_camping", S, "4-day camping festival (HARD in Muse report)"),
            "city": ("Manchester", S, "Muse report"), "state_region": ("TN", S, "Muse report"), "country": ("US", S, "Muse report"),
            "venue_type": ("greenfield_farm", S, "Great Stage Park (The Farm)"),
            "site_size_acres": (700, S, "Great Stage Park, 700 acres (Muse Bonnaroo 2025 report, same site)"),
            "show_days": (4, S, "HARD: dates"),
            "attendance": (76000, A, "Triangular 65k/76k/80k; 76k reported/projected, NOT official (ESTIMATED)"),
            "capacity": (80000, A, "80k used as capacity bound in Muse triangular (not an official figure)"),
            "sold_out": (None, U, "presale tier sold out; overall not stated"),
            "ticket_ga_price": (299, S, "HARD: GA on sale $299/$299.50"),
            "ticket_ga_early_price": (234.5, S, "HARD: presale $234.50 (sold out)"),
            "ticket_ga_plus_price": (324.5, S, "HARD: Tier-3 GA $324.50 + fees (later GA tier, not GA+)"),
            "ticket_vip_price": (749.75, S, "HARD: VIP $1,499.50 per pair"),
            "ticket_day_pass_price": (190, S, "HARD: single-day $190 + fees"),
            "ticket_blended_effective": (299, A, "Muse effective ticket ~$299 (ESTIMATED)"),
            "camping": ("yes", S, "HARD: GA camping included"),
            "camping_fee": (0, S, "HARD: camping included in GA (car camping pass ~$60 separate)"),
            "camping_share": (None, U, "not stated"),
            "lineup_status_at_onsale": (None, U, "not stated"),
            "headliner_tier": ("major-headliner", S, "HARD: headliners (names in snapshot JSON)"),
            "headliner_count": (3, S, "HARD"), "act_count": (150, S, "150+ acts"),
            "talent_budget": (None, U, "no talent breakdown in report"),
            "rfid": ("unknown", U, "not stated"),
            "outcome_status": ("held", S, "event held"),
            "source_report": ("Muse AI daily festival-history run (test run 1): Bonnaroo 2018", S, "Drive folder 2026-12-14_bonnaroo_2018"),
            "muse_report_date": ("2026-12-14", S, ""),
        },
        "settings": {
            "preset_type": ("multiday_camping", S, "Part 1 festival_type"),
            "lineup_status": ("0", A, NOTE_METHOD),
            "N": (76000, A, "Part 1 attendance (ESTIMATED)"),
            "show_days": (4, S, "Part 1 show_days"),
            "camping": ("on", S, "Part 1 camping = yes"),
            "ticket_price": (299, S, "Part 1 GA price → K7"),
            "camp_fee": (0, S, "Part 1 camping fee (included) → K6"),
            "p_camp": (None, A, "blank = Master Budget K8 default 0.9 (camping share unknown)"),
            "rfid": ("off", A, "RFID not stated → off"),
            "safety_weather": ("off", A, "add-on off"), "sponsors_booths": ("off", A, "add-on off"),
        },
        "actuals": {
            "total_revenue": (27659630, A, "Muse base case gross (ESTIMATED)"),
            "ticket_revenue": (22719630, A, "Muse base case tickets (ESTIMATED)"),
            "ancillary_revenue": (4940000, A, "Muse ancillary $65/head (ESTIMATED)"),
            "total_expenses": (32795187, A, "Muse base case total cost at 76k; no department breakdown (ESTIMATED)"),
            "net_profit_loss": (-5135557, A, "Muse base case net (ESTIMATED; Muse MC mean -$6.0M)"),
            "break_even_ticket_price": (381.34, A, "Muse MC mean break-even ticket (ESTIMATED)"),
            "muse_grade": ("D", S, "Muse grade D exploratory (HARD share 30%)"),
            "muse_confidence": ("low", S, "all financial blocks low confidence"),
        },
    },
    "2025_bonnaroo_benchmark.xlsx": {
        "decisions": {
            "festival_name": ("Bonnaroo Music & Arts Festival", S, "Muse report 2026-12-15_bonnaroo_2025"),
            "slug": ("bonnaroo", S, "matches data/snapshots/bonnaroo-2025.json"),
            "year": (2025, S, "scheduled June 12-15, 2025"),
            "edition_note": ("scheduled 4 days, held 1 day (Thu); remainder cancelled (weather)", S, "Muse report"),
            "festival_type": ("multiday_camping", S, "4-day camping festival"),
            "city": ("Manchester", S, "Muse report"), "state_region": ("TN", S, "Muse report"), "country": ("US", S, "Muse report"),
            "venue_type": ("greenfield_farm", S, "Great Stage Park (The Farm)"),
            "site_size_acres": (700, S, "Muse report"),
            "show_days": (4, S, "scheduled show days"),
            "attendance": (73000, A, "Triangular 65k/73k/80k (ESTIMATED; Pollstar 70-80k/day expected)"),
            "capacity": (80000, S, "capacity 80,000 (Muse report)"),
            "sold_out": ("unknown", U, "campgrounds sold out; passes not stated"),
            "ticket_ga_price": (420, S, "HARD: GA 4-day $420 + fees"),
            "ticket_ga_plus_price": (695, S, "HARD"), "ticket_vip_price": (999, S, "HARD"), "ticket_platinum_price": (3995, S, "HARD"),
            "ticket_day_pass_price": (200, A, "single-day ~$200 (ESTIMATED)"),
            "ticket_blended_effective": (506, A, "85% GA / 10% GA+ / 4% VIP / 1% Platinum (ESTIMATED)"),
            "camping": ("yes", S, "camping included"),
            "camping_fee": (0, S, "camp fee $0 (included)"),
            "camping_share": (0.9, A, "camping share 90% (ESTIMATED)"),
            "lineup_status_at_onsale": (None, U, "not stated"),
            "headliner_tier": ("major-headliner", S, "headliners HARD (names in snapshot JSON)"),
            "headliner_count": (4, S, "HARD"),
            "talent_budget": (13500000, A, "Muse if-held talent estimate (ESTIMATED) — not fed into Part 2"),
            "rfid": ("unknown", U, "RFID not stated"),
            "safety_weather_plan": ("Lightning evacuation Fri; remaining days cancelled on precipitation forecast; 100% refunds", S, "Muse report; lesson: model antecedent rainfall"),
            "outcome_status": ("partially_held", S, "held Thu only; rest cancelled (weather)"),
            "source_report": ("Muse AI daily festival-history run: Bonnaroo 2025", S, "Drive folder 2026-12-15_bonnaroo_2025"),
            "muse_report_date": ("2026-12-15", S, ""),
        },
        "settings": {
            "preset_type": ("multiday_camping", S, "Part 1 festival_type"),
            "lineup_status": ("0", A, NOTE_METHOD),
            "N": (73000, A, "Part 1 attendance (ESTIMATED)"),
            "show_days": (4, S, "Part 1 show_days (scheduled)"),
            "camping": ("on", S, "Part 1 camping = yes"),
            "ticket_price": (420, S, "Part 1 GA price → K7"),
            "camp_fee": (0, S, "included → K6 = 0"),
            "p_camp": (None, A, "blank = K8 default 0.9 (Muse estimate also 0.9)"),
            "rfid": ("off", A, "RFID not stated → off"),
            "safety_weather": ("off", A, "add-on off"), "sponsors_booths": ("off", A, "add-on off"),
        },
        "actuals": {
            "total_revenue": (42048000, A, "IF-HELD base case: 73k x $506 + $70/head ancillary (ESTIMATED; event mostly cancelled)"),
            "ticket_revenue": (36938000, A, "IF-HELD base case (ESTIMATED)"),
            "ancillary_revenue": (5110000, A, "IF-HELD $70/head (ESTIMATED)"),
            "total_expenses": (35260000, A, "IF-HELD planning budget (ESTIMATED)"),
            "talent_cost": (13500000, A, "IF-HELD (ESTIMATED)"),
            "production_cost": (5800000, A, "IF-HELD (ESTIMATED)"),
            "site_cost": (4000000, A, "IF-HELD (ESTIMATED)"),
            "marketing_cost": (2100000, A, "IF-HELD (ESTIMATED)"),
            "staff_cost": (3000000, A, "IF-HELD (ESTIMATED)"),
            "ticketing_cost": (1500000, A, "IF-HELD (ESTIMATED)"),
            "pre_production_cost": (1200000, A, "IF-HELD (ESTIMATED)"),
            "misc_cost": (1100000, A, "IF-HELD (ESTIMATED)"),
            "net_profit_loss": (6788000, A, "IF-HELD base case net stated by Muse (= revenue − expenses). Actual cancelled net est. −$25.5M is NOT used"),
            "break_even_attendance": (61292, A, "Muse if-held MC mean break-even attendance"),
            "break_even_ticket_price": (414.25, A, "Muse if-held base case break-even ticket (MC mean $417.05)"),
            "muse_grade": ("D", S, "Muse grade D exploratory (HARD share 22%)"),
            "muse_confidence": ("low", S, ""),
        },
    },
    "2024_lovers-friends_benchmark.xlsx": {
        "decisions": {
            "festival_name": ("Lovers & Friends Festival", S, "Muse report 2026-12-14_lovers_friends_2024"),
            "slug": ("lovers-friends", S, "matches data/snapshots/lovers-friends-2024.json"),
            "year": (2024, S, "May 4, 2024"),
            "edition_note": ("3rd annual (2nd held edition); cancelled", S, "Muse report"),
            "festival_type": ("city", S, "single-day urban festival"),
            "city": ("Las Vegas", S, "Muse report"), "state_region": ("NV", S, "Muse report"), "country": ("US", S, "Muse report"),
            "venue_type": ("festival_grounds", S, "Las Vegas Festival Grounds"),
            "site_size_acres": (37, S, "Muse report"),
            "show_days": (1, S, "single day"),
            "attendance": (65000, A, "Triangular 60k/65k/70k (ESTIMATED)"),
            "capacity": (85000, S, "85,000 max capacity (Muse report)"),
            "sold_out": ("yes", S, "sold out reported"),
            "ticket_ga_price": (325, S, "HARD: GA general $325"),
            "ticket_ga_early_price": (235, S, "HARD"), "ticket_ga_plus_price": (595, S, "HARD"), "ticket_vip_price": (695, S, "HARD"),
            "ticket_blended_effective": (355, A, "85% GA ~$310 + 10% GA+ + 5% VIP (ESTIMATED)"),
            "camping": ("no", S, "urban, no camping"),
            "lineup_status_at_onsale": (None, U, "not stated"),
            "headliner_tier": ("major-headliner", S, "headliners HARD (names in snapshot JSON)"),
            "headliner_count": (3, S, "HARD"),
            "talent_budget": (10500000, A, "Muse if-held talent estimate (ESTIMATED) — not fed into Part 2"),
            "rfid": ("unknown", U, "not stated"),
            "safety_weather_plan": ("Cancelled evening before on high-wind warning; full refund within 30 days", S, "Muse report"),
            "outcome_status": ("cancelled", S, "cancelled May 3, 2024 (wind)"),
            "source_report": ("Muse AI daily festival-history run: Lovers & Friends 2024", S, "Drive folder 2026-12-14_lovers_friends_2024"),
            "muse_report_date": ("2026-12-14", S, ""),
        },
        "settings": {
            "preset_type": ("city", S, "Part 1 festival_type"),
            "lineup_status": ("0", A, NOTE_METHOD),
            "N": (65000, A, "Part 1 attendance (ESTIMATED)"),
            "show_days": (1, S, "Part 1 show_days"),
            "camping": ("off", S, "Part 1 camping = no"),
            "ticket_price": (325, S, "Part 1 GA price → K7"),
            "rfid": ("off", A, "RFID not stated → off"),
            "safety_weather": ("off", A, "add-on off"), "sponsors_booths": ("off", A, "add-on off"),
        },
        "actuals": {
            "total_revenue": (26000000, A, "IF-HELD base case: 65k x $355 + $45/head (ESTIMATED; event cancelled)"),
            "ticket_revenue": (23075000, A, "IF-HELD (ESTIMATED)"),
            "ancillary_revenue": (2925000, A, "IF-HELD $45/head (ESTIMATED)"),
            "total_expenses": (21500000, A, "IF-HELD 'cost ~$21.5M point' (ESTIMATED)"),
            "talent_cost": (10500000, A, "IF-HELD (ESTIMATED)"),
            "production_cost": (3500000, A, "IF-HELD ex-talent (ESTIMATED)"),
            "site_cost": (2200000, A, "IF-HELD (ESTIMATED)"),
            "marketing_cost": (1800000, A, "IF-HELD (ESTIMATED)"),
            "staff_cost": (1200000, A, "IF-HELD (ESTIMATED)"),
            "misc_cost": (1000000, A, "IF-HELD 'other / pre-prod / misc / annual' bundle (ESTIMATED)"),
            "net_profit_loss": (4500000, A, "DERIVED: if-held gross $26.0M − cost $21.5M (Muse MC mean net $3.43M)"),
            "break_even_ticket_price": (302.49, A, "Muse if-held MC mean break-even ticket (ESTIMATED)"),
            "muse_grade": ("D", S, "Muse grade D exploratory"),
            "muse_confidence": ("low", S, ""),
        },
    },
}


def main():
    pm = check_presets()
    inc = os.path.join(OUT_DIR, "incoming")
    os.makedirs(inc, exist_ok=True)
    blank = os.path.join(OUT_DIR, "festival_benchmark_template.xlsx")
    build(blank, pm)
    print("wrote " + os.path.relpath(blank, ROOT))
    if "--blank-only" in sys.argv:
        return
    for name, filled in EXAMPLES.items():
        p = os.path.join(inc, name)
        build(p, pm, filled, name)
        print("wrote " + os.path.relpath(p, ROOT))


if __name__ == "__main__":
    main()
