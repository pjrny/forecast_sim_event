import json, sys, os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
root = sys.argv[1] if len(sys.argv) > 1 else "/workspace/forecast_sim_event"
D = os.path.join(root, "templates/by_type")
files = sorted(f for f in os.listdir(D) if f.endswith(".spec.json"))
H = PatternFill("solid", fgColor="1F3A5F"); INP = PatternFill("solid", fgColor="FFF2CC"); DRAFT = PatternFill("solid", fgColor="F4CCCC")
BOLD = Font(bold=True)

def hdr(ws, row, vals):
    for i, v in enumerate(vals, 1):
        c = ws.cell(row=row, column=i, value=v); c.font = Font(bold=True, color="FFFFFF"); c.fill = H; c.alignment = Alignment(wrap_text=True, vertical="top")

for fn in files:
    s = json.load(open(os.path.join(D, fn)))
    wb = Workbook(); ws = wb.active; ws.title = "Read me"
    draft = s["draft"]
    lines_txt = [
        s["title"],
        "",
        "Blank budget template for one festival type, derived from the Master Budget (Tool Music + Camping Festival Master Budgeting Tool, N0 = 7,888) plus this type's preset patches in the Festival Forecaster (presets_model.json).",
        "Yellow cells on the Inputs tab are editable. Every other number is a live formula.",
        "Assumption source per line is in the 'Source' and 'Notes / assumption source' columns of the Budget tab.",
        "No personal or contact details are included.",
        "",
        "Known limitation - flat $199 ticket: every preset keeps the Master Budget GA ticket price of $199 at every size. Large festivals charge far more (Muse snapshots: Bonnaroo 2018 GA $299, Lovers & Friends 2024 GA $325, Bonnaroo 2025 GA $420). Edit the ticket price on Inputs for your event.",
    ]
    if draft:
        lines_txt = ["DRAFT - NOT APPLIED TO THE SIMULATOR - LOW CONFIDENCE", "Built from snapshot " + s["draft_snapshot"] + " department multipliers (Muse grade D, exploratory; all costs ESTIMATED; n = 1 snapshot). Do not use as a default."] + lines_txt
    for i, t in enumerate(lines_txt, 1):
        ws.cell(row=i, column=1, value=t)
    ws["A1"].font = Font(bold=True, size=14, color="990000" if draft else "1F3A5F")
    ws.column_dimensions["A"].width = 140
    for r in range(1, len(lines_txt) + 1): ws.cell(row=r, column=1).alignment = Alignment(wrap_text=True)
    if draft: ws["A1"].fill = DRAFT

    wi = wb.create_sheet("Inputs")
    I = s["inputs"]
    hdr(wi, 1, ["Input", "Value", "Cell / source", "Notes"])
    rows = [
        ("Attendance N", I["N"], "K1", "Representative size for this type" if not draft else "Snapshot attendance"),
        ("GA ticket price ($)", I["ticket"], "K7", "Master Budget default $199 for every type - see Read me"),
        ("Camping fee ($)", I["camp_fee"], "K6", ""),
        ("Camp mix (share camping)", I["p_camp"], "K8", ""),
        ("Service fee rate", I["service_fee_rate"], "K12/K17", ""),
        ("Camper processing ($)", I["camper_processing"], "K13", ""),
        ("Non-camper processing ($)", I["noncamper_processing"], "K18", ""),
        ("Baseline N0", I["N0"], "K1", "Master Budget baseline; scaled lines multiply by N / N0"),
        ("Show days", I["show_days"], "preset suggestion", "Informational"),
        ("Ticket company kickback ($)", I["kickback"], "K27", "Add-back"),
        ("Owner salaries add-back ($)", I["owner"], "K28", "Add-back"),
        ("Break-even ticket K2 at template N ($)", I["k2_sim"], "K2", "Simulator K2 at the template N; used only by Sales Taxes C80 = rate x N x K2 x 0.15. Re-generate if N changes."),
    ]
    for i, (a, b, c, d) in enumerate(rows, 2):
        wi.cell(row=i, column=1, value=a); c2 = wi.cell(row=i, column=2, value=b); wi.cell(row=i, column=3, value=c); wi.cell(row=i, column=4, value=d)
        if i in (2, 3, 4, 5): c2.fill = INP
    wi.column_dimensions["A"].width = 32; wi.column_dimensions["B"].width = 14; wi.column_dimensions["C"].width = 18; wi.column_dimensions["D"].width = 60
    R = {"N": "Inputs!$B$2", "T": "Inputs!$B$3", "CF": "Inputs!$B$4", "PC": "Inputs!$B$5", "SVC": "Inputs!$B$6", "CP": "Inputs!$B$7", "NP": "Inputs!$B$8", "N0": "Inputs!$B$9", "KB": "Inputs!$B$11", "OW": "Inputs!$B$12"}

    wb_ = wb.create_sheet("Budget")
    hdr(wb_, 1, ["Department", "Line id", "Cell", "Label", "Kind", "Rate / amount (a)", "Fixed addend (b)", "Preset dept x", "50k+ draft x", "Dept modifier x", "Amount ($)", "Source", "Notes / assumption source"])
    r = 2; dept_rows = {}
    for l in s["lines"]:
        wb_.cell(row=r, column=1, value=l["dept"]); wb_.cell(row=r, column=2, value=l["id"]); wb_.cell(row=r, column=3, value=l["cell"]); wb_.cell(row=r, column=4, value=l["label"])
        wb_.cell(row=r, column=5, value=l["kind"]); wb_.cell(row=r, column=6, value=l["a"]); wb_.cell(row=r, column=7, value=l["b"])
        wb_.cell(row=r, column=8, value=l["preset_dept_mult"]); wb_.cell(row=r, column=9, value=l["draft_mult"] if l["draft_mult"] else 1); wb_.cell(row=r, column=10, value=l["modifier"])
        k = l["kind"]
        if k == "fixed": f = "=F{r}*J{r}"
        elif k == "fixed_scaled": f = "=F{r}*" + R["N"] + "/" + R["N0"] + "*J{r}"
        elif k == "per_head": f = "=F{r}*" + R["N"] + "*J{r}"
        elif k == "hybrid": f = "=(F{r}*" + R["N"] + "+G{r})*J{r}"
        elif k == "cc_pct_revenue": f = "=F{r}*Summary!$B$3*J{r}"
        elif k == "sales_tax": f = "=F{r}*" + R["N"] + "*Inputs!$B$13*J{r}"
        wb_.cell(row=r, column=11, value=f.format(r=r)).number_format = '#,##0.00'
        wb_.cell(row=r, column=12, value=l["source"]); wb_.cell(row=r, column=13, value=l["notes"])
        dept_rows.setdefault(l["dept"], []).append(r)
        r += 1
    last = r - 1
    for col, w in zip("ABCDEFGHIJKLM", [15, 40, 7, 44, 15, 14, 12, 10, 10, 10, 15, 30, 90]): wb_.column_dimensions[col].width = w
    wb_.freeze_panes = "A2"

    wa = wb.create_sheet("Ancillary income")
    hdr(wa, 1, ["Ancillary", "Cell", "Master Budget amount ($)", "Preset x", "Amount ($)", "Source"])
    for i, a in enumerate(s["ancillaries"], 2):
        wa.cell(row=i, column=1, value=a["label"]); wa.cell(row=i, column=2, value=a["cell"]); wa.cell(row=i, column=3, value=a["base_amount"]); wa.cell(row=i, column=4, value=a["mult"])
        wa.cell(row=i, column=5, value="=C{i}*D{i}*" + R["N"] + "/" + R["N0"]).number_format = '#,##0.00'
        wa.cell(row=i, column=5).value = wa.cell(row=i, column=5).value.format(i=i)
        wa.cell(row=i, column=6, value=a["source"] + " - scaled with N like the simulator's scaleAncillaries")
    alast = 1 + len(s["ancillaries"])
    wa.cell(row=alast + 1, column=1, value="Ancillary income total").font = BOLD
    wa.cell(row=alast + 1, column=5, value="=SUM(E2:E%d)" % alast).number_format = '#,##0.00'
    for col, w in zip("ABCDEF", [34, 7, 18, 10, 15, 70]): wa.column_dimensions[col].width = w

    wsu = wb.create_sheet("Summary", 1)
    hdr(wsu, 1, ["Item", "Value", "Notes"])
    wsu.cell(row=2, column=1, value="Attendance N"); wsu.cell(row=2, column=2, value="=" + R["N"])
    wsu.cell(row=3, column=1, value="Ticket + camping revenue (K22)")
    wsu.cell(row=3, column=2, value="=%(N)s*%(PC)s*(%(T)s+%(CF)s+%(SVC)s*(%(T)s+%(CF)s)+%(CP)s)+%(N)s*(1-%(PC)s)*(%(T)s+%(SVC)s*%(T)s+%(NP)s)" % R)
    wsu.cell(row=3, column=3, value="K22 formula")
    dept_order = ["site", "production", "talent", "marketing", "pre_production", "misc", "ticketing", "staff", "annual_ops"]
    rr = 4; dept_cells = {}
    for d in dept_order:
        rows_d = dept_rows.get(d, [])
        wsu.cell(row=rr, column=1, value="Dept: " + d)
        wsu.cell(row=rr, column=2, value=("=" + "+".join("Budget!K%d" % x for x in rows_d)) if rows_d else 0)
        dept_cells[d] = rr; rr += 1
    g3row = rr
    wsu.cell(row=rr, column=1, value="Total opex (G3)").font = BOLD
    wsu.cell(row=rr, column=2, value="=" + "+".join("B%d" % dept_cells[d] for d in dept_order)); rr += 1
    k2row = rr
    wsu.cell(row=rr, column=1, value="Opex per attendee (break-even reference)")
    wsu.cell(row=rr, column=2, value="=B%d/%s" % (g3row, R["N"])); wsu.cell(row=rr, column=3, value=""); rr += 1
    k24 = rr
    wsu.cell(row=rr, column=1, value="Ticket profit (K24)"); wsu.cell(row=rr, column=2, value="=B3-B%d" % g3row); rr += 1
    wsu.cell(row=rr, column=1, value="Ancillary income"); wsu.cell(row=rr, column=2, value="='Ancillary income'!E%d" % (alast + 1)); rr += 1
    wsu.cell(row=rr, column=1, value="Add-backs (kickback + owner)"); wsu.cell(row=rr, column=2, value="=%s+%s" % (R["KB"], R["OW"])); rr += 1
    wsu.cell(row=rr, column=1, value="Full profit (K47)").font = BOLD; wsu.cell(row=rr, column=2, value="=B%d+B%d+B%d" % (k24, rr - 2, rr - 1)); rr += 1
    for x in range(2, rr): wsu.cell(row=x, column=2).number_format = '#,##0.00'
    wsu.cell(row=2, column=2).number_format = '#,##0'
    wsu.column_dimensions["A"].width = 40; wsu.column_dimensions["B"].width = 18; wsu.column_dimensions["C"].width = 90
    assert k2row == 14, k2row

    wb.save(os.path.join(D, fn.replace(".spec.json", ".xlsx")))
    print(fn, "rows", last, "g3row", g3row)
